import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { stripUndefinedJson } from "./rpc-sanitize.ts";
import type {
  ArtifactRecord,
  ContextItem,
  MemoryEntry,
  ProjectRecord,
  ProjectSnapshot,
  ProjectSummary,
  ThreadRecord,
} from "./types.ts";

interface StoreFile {
  version: 1;
  projects: Record<string, ProjectRecord>;
  threads: Record<string, ThreadRecord>;
}

interface FileStamp {
  readonly mtimeNs: bigint;
  readonly ctimeNs: bigint;
  readonly birthtimeNs: bigint;
  readonly ino: bigint;
  readonly size: bigint;
}

interface IndexedState {
  readonly state: StoreFile;
  readonly sortedProjects: readonly ProjectRecord[];
  readonly sortedThreads: readonly ThreadRecord[];
  readonly sessionToThreadID: ReadonlyMap<string, string>;
  readonly sessionToCoordinatorProjectID: ReadonlyMap<string, string>;
  readonly threadsByProjectID: ReadonlyMap<string, readonly ThreadRecord[]>;
}

const DEFAULT_STATE_PATH = path.join(os.homedir(), ".config", "opencode", "opencode-projects-state.json");
const writeChainsByPath = new Map<string, Promise<void>>();
const writeEpochByPath = new Map<string, number>();

function normalizeStoreKey(filePath: string): string {
  const resolved = path.resolve(filePath);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function emptyState(): StoreFile {
  return { version: 1, projects: {}, threads: {} };
}

function sameFileStamp(a: FileStamp | undefined, b: FileStamp | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  return (
    a.mtimeNs === b.mtimeNs &&
    a.ctimeNs === b.ctimeNs &&
    a.birthtimeNs === b.birthtimeNs &&
    a.ino === b.ino &&
    a.size === b.size
  );
}

function compareId(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function buildIndexedState(state: StoreFile): IndexedState {
  const sessionToThreadID = new Map<string, string>();
  const sessionToCoordinatorProjectID = new Map<string, string>();
  const threadsByProjectID = new Map<string, ThreadRecord[]>();

  const sortedProjects = Object.values(state.projects).sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    if (b.updatedAt !== a.updatedAt) return b.updatedAt - a.updatedAt;
    return compareId(a.id, b.id);
  });

  for (const project of sortedProjects) {
    if (
      project.coordinatorSessionID &&
      !sessionToCoordinatorProjectID.has(project.coordinatorSessionID)
    ) {
      sessionToCoordinatorProjectID.set(project.coordinatorSessionID, project.id);
    }
  }

  const sortedThreads = Object.values(state.threads).sort((a, b) => {
    if (b.updatedAt !== a.updatedAt) return b.updatedAt - a.updatedAt;
    return compareId(a.id, b.id);
  });

  for (const thread of sortedThreads) {
    if (thread.sessionID && !sessionToThreadID.has(thread.sessionID)) {
      sessionToThreadID.set(thread.sessionID, thread.id);
    }
    const list = threadsByProjectID.get(thread.projectID);
    if (list) {
      list.push(thread);
    } else {
      threadsByProjectID.set(thread.projectID, [thread]);
    }
  }

  return {
    state,
    sortedProjects,
    sortedThreads,
    sessionToThreadID,
    sessionToCoordinatorProjectID,
    threadsByProjectID,
  };
}

function isRecordOf<T>(value: unknown): value is Record<string, T> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isEnoentError(error: unknown): boolean {
  return typeof error === "object" && error !== null && Reflect.get(error, "code") === "ENOENT";
}

function isRetryableFsLockError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const code = Reflect.get(error, "code");
  return code === "EPERM" || code === "EACCES" || code === "EBUSY";
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function statWithRetry(filePath: string): Promise<FileStamp> {
  let attempt = 0;
  while (true) {
    try {
      const stat = await fs.stat(filePath, { bigint: true });
      return {
        mtimeNs: stat.mtimeNs,
        ctimeNs: stat.ctimeNs,
        birthtimeNs: stat.birthtimeNs,
        ino: stat.ino,
        size: stat.size,
      };
    } catch (error) {
      if (isRetryableFsLockError(error) && attempt < 6) {
        attempt += 1;
        await delay(attempt * 15);
        continue;
      }
      throw error;
    }
  }
}

async function readFileWithRetry(filePath: string): Promise<string> {
  let attempt = 0;
  while (true) {
    try {
      return await fs.readFile(filePath, "utf8");
    } catch (error) {
      if (isRetryableFsLockError(error) && attempt < 6) {
        attempt += 1;
        await delay(attempt * 15);
        continue;
      }
      throw error;
    }
  }
}

async function renameWithRetry(src: string, dest: string): Promise<void> {
  let attempt = 0;
  while (true) {
    try {
      await fs.rename(src, dest);
      return;
    } catch (error) {
      if (isRetryableFsLockError(error) && attempt < 6) {
        attempt += 1;
        await delay(attempt * 15);
        continue;
      }
      await fs.rm(src, { force: true }).catch(() => undefined);
      throw error;
    }
  }
}

export class ProjectStore {
  readonly #filePath: string;
  readonly #chainKey: string;
  #cache: IndexedState | undefined = undefined;
  #cachedStamp: FileStamp | "enoent" | undefined = undefined;
  #cachedEpoch = -1;
  readonly #pendingSoftThreads = new Map<string, ThreadRecord>();
  #softFlushTimer: ReturnType<typeof setTimeout> | undefined = undefined;

  constructor(filePath: string = DEFAULT_STATE_PATH) {
    this.#filePath = filePath;
    this.#chainKey = normalizeStoreKey(filePath);
  }

  get filePath(): string {
    return this.#filePath;
  }

  #invalidateCache(): void {
    this.#cache = undefined;
    this.#cachedStamp = undefined;
    this.#cachedEpoch = -1;
  }

  #setCache(indexed: IndexedState, stamp: FileStamp | "enoent", epoch: number): void {
    this.#cache = indexed;
    this.#cachedStamp = stamp;
    this.#cachedEpoch = epoch;
  }

  #applyPendingSoft(indexed: IndexedState): IndexedState {
    if (this.#pendingSoftThreads.size === 0) return indexed;
    const threads: Record<string, ThreadRecord> = { ...indexed.state.threads };
    let changed = false;
    for (const [threadID, thread] of this.#pendingSoftThreads) {
      if (threads[threadID] !== thread) {
        threads[threadID] = thread;
        changed = true;
      }
    }
    if (!changed) return indexed;
    return buildIndexedState({ version: 1, projects: indexed.state.projects, threads });
  }

  #applySoftToCache(thread: ThreadRecord): void {
    const cache = this.#cache;
    if (cache === undefined) return;
    const threads: Record<string, ThreadRecord> = { ...cache.state.threads, [thread.id]: thread };
    this.#cache = buildIndexedState({
      version: 1,
      projects: cache.state.projects,
      threads,
    });
  }

  #scheduleSoftFlush(flushDelayMs: number): void {
    if (this.#softFlushTimer !== undefined) {
      clearTimeout(this.#softFlushTimer);
      this.#softFlushTimer = undefined;
    }
    const delay =
      Number.isFinite(flushDelayMs) && flushDelayMs >= 0 ? Math.floor(flushDelayMs) : 500;
    const timer = setTimeout(() => {
      this.#softFlushTimer = undefined;
      void this.#flushPendingSoft().catch(() => undefined);
    }, delay);
    timer.unref?.();
    this.#softFlushTimer = timer;
  }

  async #flushPendingSoft(): Promise<void> {
    if (this.#softFlushTimer !== undefined) {
      clearTimeout(this.#softFlushTimer);
      this.#softFlushTimer = undefined;
    }
    if (this.#pendingSoftThreads.size === 0) return;

    const pending = new Map(this.#pendingSoftThreads);
    this.#pendingSoftThreads.clear();
    try {
      await this.#mutateDurable(
        (draft) => {
          let changed = false;
          for (const [threadID, thread] of pending) {
            if (draft.threads[threadID] === undefined) continue;
            draft.threads[threadID] = thread;
            changed = true;
          }
          return changed;
        },
        (changed) => changed,
      );
    } catch (error) {
      for (const [threadID, thread] of pending) {
        if (!this.#pendingSoftThreads.has(threadID)) {
          this.#pendingSoftThreads.set(threadID, thread);
        }
      }
      throw error;
    }
  }

  async #readState(): Promise<IndexedState> {
    const indexed = await this.#readBaseState();
    return this.#applyPendingSoft(indexed);
  }

  async #readBaseState(): Promise<IndexedState> {
    const currentEpoch = writeEpochByPath.get(this.#chainKey) ?? 0;
    let statBefore: FileStamp;
    try {
      statBefore = await statWithRetry(this.#filePath);
    } catch (error) {
      if (isEnoentError(error)) {
        if (
          this.#cache !== undefined &&
          this.#cachedStamp === "enoent" &&
          this.#cachedEpoch === currentEpoch
        ) {
          return this.#cache;
        }
        const empty = buildIndexedState(emptyState());
        const epochAfter = writeEpochByPath.get(this.#chainKey) ?? 0;
        if (epochAfter === currentEpoch) {
          this.#setCache(empty, "enoent", currentEpoch);
          return empty;
        }
        if (this.#cache !== undefined && this.#cachedEpoch === epochAfter) {
          return this.#cache;
        }
        return empty;
      }
      if ((writeEpochByPath.get(this.#chainKey) ?? 0) === currentEpoch) {
        this.#invalidateCache();
      }
      throw error;
    }

    if (
      this.#cache !== undefined &&
      this.#cachedStamp !== undefined &&
      this.#cachedStamp !== "enoent" &&
      sameFileStamp(this.#cachedStamp, statBefore) &&
      this.#cachedEpoch === currentEpoch
    ) {
      return this.#cache;
    }

    let raw: string;
    try {
      raw = await readFileWithRetry(this.#filePath);
    } catch (error) {
      if (isEnoentError(error)) {
        const empty = buildIndexedState(emptyState());
        const epochAfter = writeEpochByPath.get(this.#chainKey) ?? 0;
        if (epochAfter === currentEpoch) {
          this.#setCache(empty, "enoent", currentEpoch);
          return empty;
        }
        if (this.#cache !== undefined && this.#cachedEpoch === epochAfter) {
          return this.#cache;
        }
        return empty;
      }
      if ((writeEpochByPath.get(this.#chainKey) ?? 0) === currentEpoch) {
        this.#invalidateCache();
      }
      throw error;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      if ((writeEpochByPath.get(this.#chainKey) ?? 0) === currentEpoch) {
        this.#invalidateCache();
      }
      throw error;
    }

    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      if ((writeEpochByPath.get(this.#chainKey) ?? 0) === currentEpoch) {
        this.#invalidateCache();
      }
      throw new Error(`Invalid project store state in ${this.#filePath}: expected JSON object`);
    }
    const projectsRaw = Reflect.get(parsed, "projects");
    const threadsRaw = Reflect.get(parsed, "threads");
    if (projectsRaw !== undefined && !isRecordOf<ProjectRecord>(projectsRaw)) {
      if ((writeEpochByPath.get(this.#chainKey) ?? 0) === currentEpoch) {
        this.#invalidateCache();
      }
      throw new Error(`Invalid project store state in ${this.#filePath}: "projects" must be an object`);
    }
    if (threadsRaw !== undefined && !isRecordOf<ThreadRecord>(threadsRaw)) {
      if ((writeEpochByPath.get(this.#chainKey) ?? 0) === currentEpoch) {
        this.#invalidateCache();
      }
      throw new Error(`Invalid project store state in ${this.#filePath}: "threads" must be an object`);
    }

    const projects: Record<string, ProjectRecord> = isRecordOf<ProjectRecord>(projectsRaw)
      ? stripUndefinedJson(projectsRaw)
      : {};
    const threads: Record<string, ThreadRecord> = isRecordOf<ThreadRecord>(threadsRaw)
      ? stripUndefinedJson(threadsRaw)
      : {};
    const state: StoreFile = {
      version: 1,
      projects,
      threads,
    };
    const indexed = buildIndexedState(state);

    let statAfter: FileStamp | undefined;
    try {
      statAfter = await statWithRetry(this.#filePath);
    } catch {
      statAfter = undefined;
    }

    const epochAfterRead = writeEpochByPath.get(this.#chainKey) ?? 0;
    if (
      epochAfterRead === currentEpoch &&
      statAfter !== undefined &&
      sameFileStamp(statBefore, statAfter)
    ) {
      this.#setCache(indexed, statAfter, currentEpoch);
      return indexed;
    }
    if (this.#cache !== undefined && this.#cachedEpoch === epochAfterRead) {
      return this.#cache;
    }
    if (this.#cachedEpoch < epochAfterRead) {
      this.#invalidateCache();
    }
    return indexed;
  }

  async #mutate<T>(fn: (state: StoreFile) => T, shouldWrite?: (result: T) => boolean): Promise<T> {
    await this.#flushPendingSoft();
    return this.#mutateDurable(fn, shouldWrite);
  }

  async #mutateDurable<T>(
    fn: (state: StoreFile) => T,
    shouldWrite?: (result: T) => boolean,
  ): Promise<T> {
    const run = async (): Promise<T> => {
      const currentIndexed = await this.#readBaseState();
      const current = currentIndexed.state;
      const draft: StoreFile = {
        version: 1,
        projects: { ...current.projects },
        threads: { ...current.threads },
      };
      const result = fn(draft);
      if (!shouldWrite || shouldWrite(result)) {
        for (const [id, project] of Object.entries(draft.projects)) {
          if (project !== current.projects[id]) {
            draft.projects[id] = stripUndefinedJson(project);
          }
        }
        for (const [id, thread] of Object.entries(draft.threads)) {
          if (thread !== current.threads[id]) {
            draft.threads[id] = stripUndefinedJson(thread);
          }
        }

        await fs.mkdir(path.dirname(this.#filePath), { recursive: true });
        const tmp = `${this.#filePath}.${crypto.randomBytes(4).toString("hex")}.tmp`;
        await fs.writeFile(tmp, JSON.stringify(draft, null, 2), "utf8");
        await renameWithRetry(tmp, this.#filePath);

        const nextEpoch = (writeEpochByPath.get(this.#chainKey) ?? 0) + 1;
        writeEpochByPath.set(this.#chainKey, nextEpoch);
        try {
          const stat = await statWithRetry(this.#filePath);
          if ((writeEpochByPath.get(this.#chainKey) ?? 0) === nextEpoch) {
            this.#setCache(buildIndexedState(draft), stat, nextEpoch);
          }
        } catch {
          if (this.#cachedEpoch <= nextEpoch) {
            this.#invalidateCache();
          }
        }
      }
      return result;
    };

    const prev = writeChainsByPath.get(this.#chainKey) ?? Promise.resolve();
    const next = prev.then(run, run);
    const tail = next.then(
      () => undefined,
      () => undefined,
    );
    writeChainsByPath.set(this.#chainKey, tail);
    void tail.finally(() => {
      if (writeChainsByPath.get(this.#chainKey) === tail) {
        writeChainsByPath.delete(this.#chainKey);
      }
    });
    return next;
  }

  async listProjects(): Promise<ProjectRecord[]> {
    const indexed = await this.#readState();
    return indexed.sortedProjects.map((project) => stripUndefinedJson(project));
  }

  async getProject(projectID: string): Promise<ProjectRecord | undefined> {
    const indexed = await this.#readState();
    const project = indexed.state.projects[projectID];
    return project ? stripUndefinedJson(project) : undefined;
  }

  async saveProject(project: ProjectRecord): Promise<void> {
    await this.#mutate((state) => {
      state.projects[project.id] = project;
    });
  }

  async mutateProject(
    projectID: string,
    updater: (project: ProjectRecord) => ProjectRecord | undefined,
  ): Promise<ProjectRecord | undefined> {
    return this.#mutate(
      (state) => {
        const current = state.projects[projectID];
        if (!current) return undefined;
        const next = updater(stripUndefinedJson(current));
        if (!next) return undefined;
        const clean = stripUndefinedJson(next);
        state.projects[projectID] = clean;
        return clean;
      },
      (result) => result !== undefined,
    );
  }

  async deleteProject(projectID: string): Promise<void> {
    await this.#mutate(
      (state) => {
        let changed = false;
        if (projectID in state.projects) {
          delete state.projects[projectID];
          changed = true;
        }
        for (const [id, thread] of Object.entries(state.threads)) {
          if (thread.projectID === projectID) {
            delete state.threads[id];
            changed = true;
          }
        }
        return changed;
      },
      (changed) => changed,
    );
  }

  async listAllThreads(): Promise<ThreadRecord[]> {
    const indexed = await this.#readState();
    return indexed.sortedThreads.map((thread) => stripUndefinedJson(thread));
  }

  async listThreads(projectID: string): Promise<ThreadRecord[]> {
    const indexed = await this.#readState();
    const threads = indexed.threadsByProjectID.get(projectID);
    return threads ? threads.map((thread) => stripUndefinedJson(thread)) : [];
  }

  async getThread(threadID: string): Promise<ThreadRecord | undefined> {
    const indexed = await this.#readState();
    const thread = indexed.state.threads[threadID];
    return thread ? stripUndefinedJson(thread) : undefined;
  }

  async findThreadBySession(sessionID: string): Promise<ThreadRecord | undefined> {
    if (!sessionID) return undefined;
    const indexed = await this.#readState();
    const threadID = indexed.sessionToThreadID.get(sessionID);
    if (!threadID) return undefined;
    const thread = indexed.state.threads[threadID];
    return thread ? stripUndefinedJson(thread) : undefined;
  }

  async findProjectBySession(sessionID: string): Promise<ProjectRecord | undefined> {
    if (!sessionID) return undefined;
    const indexed = await this.#readState();
    const coordinatorProjectID = indexed.sessionToCoordinatorProjectID.get(sessionID);
    if (coordinatorProjectID) {
      const coordinatorProject = indexed.state.projects[coordinatorProjectID];
      return coordinatorProject ? stripUndefinedJson(coordinatorProject) : undefined;
    }
    const threadID = indexed.sessionToThreadID.get(sessionID);
    if (!threadID) return undefined;
    const thread = indexed.state.threads[threadID];
    if (!thread) return undefined;
    const project = indexed.state.projects[thread.projectID];
    return project ? stripUndefinedJson(project) : undefined;
  }

  async saveThread(thread: ThreadRecord): Promise<void> {
    await this.#mutate((state) => {
      state.threads[thread.id] = thread;
    });
  }

  async mutateThread(
    threadID: string,
    updater: (thread: ThreadRecord) => ThreadRecord | undefined,
  ): Promise<ThreadRecord | undefined> {
    return this.#mutate(
      (state) => {
        const current = state.threads[threadID];
        if (!current) return undefined;
        const next = updater(stripUndefinedJson(current));
        if (!next) return undefined;
        const clean = stripUndefinedJson(next);
        state.threads[threadID] = clean;
        return clean;
      },
      (result) => result !== undefined,
    );
  }

  async mutateThreadSoft(
    threadID: string,
    updater: (thread: ThreadRecord) => ThreadRecord | undefined,
    flushDelayMs: number = 500,
  ): Promise<ThreadRecord | undefined> {
    const indexed = await this.#readState();
    const current = indexed.state.threads[threadID];
    if (!current) return undefined;
    const next = updater(stripUndefinedJson(current));
    if (!next) return undefined;
    const clean = stripUndefinedJson(next);
    this.#pendingSoftThreads.set(threadID, clean);
    this.#applySoftToCache(clean);
    this.#scheduleSoftFlush(flushDelayMs);
    return clean;
  }

  async flush(): Promise<void> {
    await this.#flushPendingSoft();
    const chain = writeChainsByPath.get(this.#chainKey);
    if (chain !== undefined) await chain;
  }

  async deleteThreads(threadIDs: readonly string[]): Promise<number> {
    if (threadIDs.length === 0) return 0;
    const idSet = new Set(threadIDs);
    return this.#mutate(
      (state) => {
        let deleted = 0;
        for (const id of idSet) {
          if (state.threads[id]) {
            delete state.threads[id];
            deleted += 1;
          }
        }
        return deleted;
      },
      (deleted) => deleted > 0,
    );
  }

  async getSnapshot(projectID: string): Promise<ProjectSnapshot | undefined> {
    const indexed = await this.#readState();
    const project = indexed.state.projects[projectID];
    if (!project) return undefined;
    const threads = (indexed.threadsByProjectID.get(projectID) ?? []).map((thread) =>
      stripUndefinedJson(thread),
    );
    return { project: stripUndefinedJson(project), threads };
  }

  async listSummaries(): Promise<ProjectSummary[]> {
    const indexed = await this.#readState();
    return indexed.sortedProjects.map((project) => {
      const mine = indexed.threadsByProjectID.get(project.id) ?? [];
      let waitingCount = 0;
      let workingCount = 0;
      let reviewCount = 0;
      for (const thread of mine) {
        if (thread.status === "waiting_on_you") waitingCount += 1;
        else if (thread.status === "working") workingCount += 1;
        else if (thread.status === "ready_for_review") reviewCount += 1;
      }
      return {
        id: project.id,
        name: project.name,
        goal: project.goal,
        directory: project.directory,
        coordinatorSessionID: project.coordinatorSessionID,
        pinned: project.pinned,
        paused: project.paused,
        ...(project.icon !== undefined ? { icon: project.icon } : {}),
        ...(project.color !== undefined ? { color: project.color } : {}),
        waitingCount,
        workingCount,
        reviewCount,
        totalThreads: mine.length,
        updatedAt: project.updatedAt,
        ...(project.archived !== undefined ? { archived: project.archived } : {}),
        ...(project.archivedAt !== undefined ? { archivedAt: project.archivedAt } : {}),
        ...(project.autoContinueAfterLimit !== undefined
          ? { autoContinueAfterLimit: project.autoContinueAfterLimit }
          : {}),
        ...(project.notifications !== undefined ? { notifications: project.notifications } : {}),
      };
    });
  }

  async upsertMemory(projectID: string, entry: MemoryEntry): Promise<ProjectRecord | undefined> {
    return this.#mutate(
      (state) => {
        const project = state.projects[projectID];
        if (!project) return undefined;
        const remaining = project.memory.filter((item) => item.key !== entry.key);
        const updated: ProjectRecord = stripUndefinedJson({
          ...project,
          memory: [...remaining, entry].sort((a, b) => a.key.localeCompare(b.key)),
          updatedAt: Date.now(),
        });
        state.projects[projectID] = updated;
        return updated;
      },
      (result) => result !== undefined,
    );
  }

  async removeMemory(projectID: string, key: string): Promise<ProjectRecord | undefined> {
    return this.#mutate(
      (state) => {
        const project = state.projects[projectID];
        if (!project) return undefined;
        const updated: ProjectRecord = stripUndefinedJson({
          ...project,
          memory: project.memory.filter((item) => item.key !== key),
          updatedAt: Date.now(),
        });
        state.projects[projectID] = updated;
        return updated;
      },
      (result) => result !== undefined,
    );
  }

  async addArtifact(projectID: string, artifact: ArtifactRecord): Promise<ProjectRecord | undefined> {
    return this.#mutate(
      (state) => {
        const project = state.projects[projectID];
        if (!project) return undefined;
        const remaining = project.artifacts.filter((item) => item.id !== artifact.id);
        const updated: ProjectRecord = stripUndefinedJson({
          ...project,
          artifacts: [artifact, ...remaining],
          updatedAt: Date.now(),
        });
        state.projects[projectID] = updated;
        return updated;
      },
      (result) => result !== undefined,
    );
  }

  async addContextItem(projectID: string, item: ContextItem): Promise<ProjectRecord | undefined> {
    return this.#mutate(
      (state) => {
        const project = state.projects[projectID];
        if (!project) return undefined;
        const remaining = project.contextItems.filter(
          (existing) =>
            existing.id !== item.id &&
            !(existing.kind === item.kind && existing.target === item.target),
        );
        const updated: ProjectRecord = stripUndefinedJson({
          ...project,
          contextItems: [...remaining, item],
          updatedAt: Date.now(),
        });
        state.projects[projectID] = updated;
        return updated;
      },
      (result) => result !== undefined,
    );
  }

  async removeContextItem(projectID: string, itemID: string): Promise<ProjectRecord | undefined> {
    const outcome = await this.#mutate(
      (state) => {
        const project = state.projects[projectID];
        if (!project) return undefined;
        const nextItems = project.contextItems.filter((item) => item.id !== itemID);
        if (nextItems.length === project.contextItems.length) {
          return { project: stripUndefinedJson(project), changed: false };
        }
        const updated: ProjectRecord = stripUndefinedJson({
          ...project,
          contextItems: nextItems,
          updatedAt: Date.now(),
        });
        state.projects[projectID] = updated;
        return { project: updated, changed: true };
      },
      (result) => result !== undefined && result.changed,
    );
    return outcome?.project;
  }
}
