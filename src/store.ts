import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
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

async function statWithRetry(filePath: string): Promise<{ mtimeMs: number; size: number }> {
  let attempt = 0;
  while (true) {
    try {
      const stat = await fs.stat(filePath);
      return { mtimeMs: stat.mtimeMs, size: stat.size };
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
  #cache: StoreFile | undefined = undefined;
  #cachedMtimeMs = -1;
  #cachedSize = -1;
  #cachedEpoch = -1;
  #sortedProjects: ProjectRecord[] = [];
  #sortedThreads: ThreadRecord[] = [];
  #sessionToThreadID = new Map<string, string>();
  #sessionToCoordinatorProjectID = new Map<string, string>();
  #threadsByProjectID = new Map<string, ThreadRecord[]>();

  constructor(filePath: string = DEFAULT_STATE_PATH) {
    this.#filePath = filePath;
    this.#chainKey = normalizeStoreKey(filePath);
  }

  get filePath(): string {
    return this.#filePath;
  }

  #invalidateCache(): void {
    this.#cache = undefined;
    this.#cachedMtimeMs = -1;
    this.#cachedSize = -1;
    this.#cachedEpoch = -1;
    this.#sortedProjects = [];
    this.#sortedThreads = [];
    this.#sessionToThreadID.clear();
    this.#sessionToCoordinatorProjectID.clear();
    this.#threadsByProjectID.clear();
  }

  #setCache(state: StoreFile, mtimeMs: number, size: number, epoch: number): void {
    this.#cache = state;
    this.#cachedMtimeMs = mtimeMs;
    this.#cachedSize = size;
    this.#cachedEpoch = epoch;
    this.#rebuildIndexes(state);
  }

  #rebuildIndexes(state: StoreFile): void {
    this.#sessionToThreadID.clear();
    this.#sessionToCoordinatorProjectID.clear();
    this.#threadsByProjectID.clear();

    const projects = Object.values(state.projects).sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      return b.updatedAt - a.updatedAt;
    });
    this.#sortedProjects = projects;

    for (const project of projects) {
      if (
        project.coordinatorSessionID &&
        !this.#sessionToCoordinatorProjectID.has(project.coordinatorSessionID)
      ) {
        this.#sessionToCoordinatorProjectID.set(project.coordinatorSessionID, project.id);
      }
    }

    const threads = Object.values(state.threads).sort((a, b) => b.updatedAt - a.updatedAt);
    this.#sortedThreads = threads;

    for (const thread of threads) {
      if (thread.sessionID && !this.#sessionToThreadID.has(thread.sessionID)) {
        this.#sessionToThreadID.set(thread.sessionID, thread.id);
      }
      const list = this.#threadsByProjectID.get(thread.projectID);
      if (list) {
        list.push(thread);
      } else {
        this.#threadsByProjectID.set(thread.projectID, [thread]);
      }
    }
  }

  async #readState(): Promise<StoreFile> {
    const currentEpoch = writeEpochByPath.get(this.#chainKey) ?? 0;
    let stat: { mtimeMs: number; size: number };
    try {
      stat = await statWithRetry(this.#filePath);
    } catch (error) {
      if (isEnoentError(error)) {
        if (
          this.#cache !== undefined &&
          this.#cachedMtimeMs === -1 &&
          this.#cachedSize === -1 &&
          this.#cachedEpoch === currentEpoch
        ) {
          return this.#cache;
        }
        const empty = emptyState();
        this.#setCache(empty, -1, -1, currentEpoch);
        return empty;
      }
      this.#invalidateCache();
      throw error;
    }

    if (
      this.#cache !== undefined &&
      this.#cachedMtimeMs === stat.mtimeMs &&
      this.#cachedSize === stat.size &&
      this.#cachedEpoch === currentEpoch
    ) {
      return this.#cache;
    }

    let raw: string;
    try {
      raw = await readFileWithRetry(this.#filePath);
    } catch (error) {
      if (isEnoentError(error)) {
        const empty = emptyState();
        this.#setCache(empty, -1, -1, writeEpochByPath.get(this.#chainKey) ?? 0);
        return empty;
      }
      this.#invalidateCache();
      throw error;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      this.#invalidateCache();
      throw error;
    }

    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      this.#invalidateCache();
      throw new Error(`Invalid project store state in ${this.#filePath}: expected JSON object`);
    }
    const projectsRaw = Reflect.get(parsed, "projects");
    const threadsRaw = Reflect.get(parsed, "threads");
    if (projectsRaw !== undefined && !isRecordOf<ProjectRecord>(projectsRaw)) {
      this.#invalidateCache();
      throw new Error(`Invalid project store state in ${this.#filePath}: "projects" must be an object`);
    }
    if (threadsRaw !== undefined && !isRecordOf<ThreadRecord>(threadsRaw)) {
      this.#invalidateCache();
      throw new Error(`Invalid project store state in ${this.#filePath}: "threads" must be an object`);
    }
    const state: StoreFile = {
      version: 1,
      projects: isRecordOf<ProjectRecord>(projectsRaw) ? projectsRaw : {},
      threads: isRecordOf<ThreadRecord>(threadsRaw) ? threadsRaw : {},
    };

    const epochAfterRead = writeEpochByPath.get(this.#chainKey) ?? 0;
    if (epochAfterRead === currentEpoch) {
      this.#setCache(state, stat.mtimeMs, stat.size, currentEpoch);
    } else {
      this.#setCache(state, -1, -1, -1);
    }
    return state;
  }

  async #mutate<T>(fn: (state: StoreFile) => T, shouldWrite?: (result: T) => boolean): Promise<T> {
    const run = async (): Promise<T> => {
      const current = await this.#readState();
      const draft: StoreFile = {
        version: 1,
        projects: { ...current.projects },
        threads: { ...current.threads },
      };
      const result = fn(draft);
      if (!shouldWrite || shouldWrite(result)) {
        await fs.mkdir(path.dirname(this.#filePath), { recursive: true });
        const tmp = `${this.#filePath}.${crypto.randomBytes(4).toString("hex")}.tmp`;
        await fs.writeFile(tmp, JSON.stringify(draft, null, 2), "utf8");
        await renameWithRetry(tmp, this.#filePath);

        const nextEpoch = (writeEpochByPath.get(this.#chainKey) ?? 0) + 1;
        writeEpochByPath.set(this.#chainKey, nextEpoch);
        try {
          const stat = await statWithRetry(this.#filePath);
          this.#setCache(draft, stat.mtimeMs, stat.size, nextEpoch);
        } catch {
          this.#invalidateCache();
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
    await this.#readState();
    return [...this.#sortedProjects];
  }

  async getProject(projectID: string): Promise<ProjectRecord | undefined> {
    const state = await this.#readState();
    return state.projects[projectID];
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
        const next = updater(current);
        if (!next) return undefined;
        state.projects[projectID] = next;
        return next;
      },
      (result) => result !== undefined,
    );
  }

  async deleteProject(projectID: string): Promise<void> {
    await this.#mutate((state) => {
      delete state.projects[projectID];
      for (const [id, thread] of Object.entries(state.threads)) {
        if (thread.projectID === projectID) {
          delete state.threads[id];
        }
      }
    });
  }

  async listAllThreads(): Promise<ThreadRecord[]> {
    await this.#readState();
    return [...this.#sortedThreads];
  }

  async listThreads(projectID: string): Promise<ThreadRecord[]> {
    await this.#readState();
    return [...(this.#threadsByProjectID.get(projectID) ?? [])];
  }

  async getThread(threadID: string): Promise<ThreadRecord | undefined> {
    const state = await this.#readState();
    return state.threads[threadID];
  }

  async findThreadBySession(sessionID: string): Promise<ThreadRecord | undefined> {
    if (!sessionID) return undefined;
    const state = await this.#readState();
    const threadID = this.#sessionToThreadID.get(sessionID);
    return threadID ? state.threads[threadID] : undefined;
  }

  async findProjectBySession(sessionID: string): Promise<ProjectRecord | undefined> {
    if (!sessionID) return undefined;
    const state = await this.#readState();
    const coordinatorProjectID = this.#sessionToCoordinatorProjectID.get(sessionID);
    if (coordinatorProjectID) {
      return state.projects[coordinatorProjectID];
    }
    const threadID = this.#sessionToThreadID.get(sessionID);
    if (!threadID) return undefined;
    const thread = state.threads[threadID];
    if (!thread) return undefined;
    return state.projects[thread.projectID];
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
        const next = updater(current);
        if (!next) return undefined;
        state.threads[threadID] = next;
        return next;
      },
      (result) => result !== undefined,
    );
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
    const state = await this.#readState();
    const project = state.projects[projectID];
    if (!project) return undefined;
    const threads = [...(this.#threadsByProjectID.get(projectID) ?? [])];
    return { project, threads };
  }

  async listSummaries(): Promise<ProjectSummary[]> {
    await this.#readState();
    return this.#sortedProjects.map((project) => {
      const mine = this.#threadsByProjectID.get(project.id) ?? [];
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
        waitingCount,
        workingCount,
        reviewCount,
        totalThreads: mine.length,
        updatedAt: project.updatedAt,
      };
    });
  }

  async upsertMemory(projectID: string, entry: MemoryEntry): Promise<ProjectRecord | undefined> {
    return this.#mutate((state) => {
      const project = state.projects[projectID];
      if (!project) return undefined;
      const remaining = project.memory.filter((item) => item.key !== entry.key);
      const updated: ProjectRecord = {
        ...project,
        memory: [...remaining, entry].sort((a, b) => a.key.localeCompare(b.key)),
        updatedAt: Date.now(),
      };
      state.projects[projectID] = updated;
      return updated;
    });
  }

  async removeMemory(projectID: string, key: string): Promise<ProjectRecord | undefined> {
    return this.#mutate((state) => {
      const project = state.projects[projectID];
      if (!project) return undefined;
      const updated: ProjectRecord = {
        ...project,
        memory: project.memory.filter((item) => item.key !== key),
        updatedAt: Date.now(),
      };
      state.projects[projectID] = updated;
      return updated;
    });
  }

  async addArtifact(projectID: string, artifact: ArtifactRecord): Promise<ProjectRecord | undefined> {
    return this.#mutate((state) => {
      const project = state.projects[projectID];
      if (!project) return undefined;
      const remaining = project.artifacts.filter((item) => item.id !== artifact.id);
      const updated: ProjectRecord = {
        ...project,
        artifacts: [artifact, ...remaining],
        updatedAt: Date.now(),
      };
      state.projects[projectID] = updated;
      return updated;
    });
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
        const updated: ProjectRecord = {
          ...project,
          contextItems: [...remaining, item],
          updatedAt: Date.now(),
        };
        state.projects[projectID] = updated;
        return updated;
      },
      (result) => result !== undefined,
    );
  }

  async removeContextItem(projectID: string, itemID: string): Promise<ProjectRecord | undefined> {
    return this.#mutate(
      (state) => {
        const project = state.projects[projectID];
        if (!project) return undefined;
        const nextItems = project.contextItems.filter((item) => item.id !== itemID);
        if (nextItems.length === project.contextItems.length) {
          return project;
        }
        const updated: ProjectRecord = {
          ...project,
          contextItems: nextItems,
          updatedAt: Date.now(),
        };
        state.projects[projectID] = updated;
        return updated;
      },
      (result) => result !== undefined,
    );
  }
}
