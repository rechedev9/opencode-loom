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

  constructor(filePath: string = DEFAULT_STATE_PATH) {
    this.#filePath = filePath;
    this.#chainKey = normalizeStoreKey(filePath);
  }

  get filePath(): string {
    return this.#filePath;
  }

  async #readState(): Promise<StoreFile> {
    let raw: string;
    try {
      raw = await readFileWithRetry(this.#filePath);
    } catch (error) {
      if (isEnoentError(error)) {
        return emptyState();
      }
      throw error;
    }

    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new Error(`Invalid project store state in ${this.#filePath}: expected JSON object`);
    }
    const projectsRaw = Reflect.get(parsed, "projects");
    const threadsRaw = Reflect.get(parsed, "threads");
    if (projectsRaw !== undefined && !isRecordOf<ProjectRecord>(projectsRaw)) {
      throw new Error(`Invalid project store state in ${this.#filePath}: "projects" must be an object`);
    }
    if (threadsRaw !== undefined && !isRecordOf<ThreadRecord>(threadsRaw)) {
      throw new Error(`Invalid project store state in ${this.#filePath}: "threads" must be an object`);
    }
    return {
      version: 1,
      projects: isRecordOf<ProjectRecord>(projectsRaw) ? projectsRaw : {},
      threads: isRecordOf<ThreadRecord>(threadsRaw) ? threadsRaw : {},
    };
  }

  async #mutate<T>(fn: (state: StoreFile) => T, shouldWrite?: (result: T) => boolean): Promise<T> {
    const run = async (): Promise<T> => {
      const state = await this.#readState();
      const result = fn(state);
      if (!shouldWrite || shouldWrite(result)) {
        await fs.mkdir(path.dirname(this.#filePath), { recursive: true });
        const tmp = `${this.#filePath}.${crypto.randomBytes(4).toString("hex")}.tmp`;
        await fs.writeFile(tmp, JSON.stringify(state, null, 2), "utf8");
        await renameWithRetry(tmp, this.#filePath);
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
    const state = await this.#readState();
    return Object.values(state.projects).sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      return b.updatedAt - a.updatedAt;
    });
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
    const state = await this.#readState();
    return Object.values(state.threads).sort((a, b) => b.updatedAt - a.updatedAt);
  }

  async listThreads(projectID: string): Promise<ThreadRecord[]> {
    const all = await this.listAllThreads();
    return all.filter((thread) => thread.projectID === projectID);
  }

  async getThread(threadID: string): Promise<ThreadRecord | undefined> {
    const state = await this.#readState();
    return state.threads[threadID];
  }

  async findThreadBySession(sessionID: string): Promise<ThreadRecord | undefined> {
    const all = await this.listAllThreads();
    return all.find((thread) => thread.sessionID === sessionID);
  }

  async findProjectBySession(sessionID: string): Promise<ProjectRecord | undefined> {
    const state = await this.#readState();
    const coordinatorMatch = Object.values(state.projects).find(
      (project) => project.coordinatorSessionID === sessionID,
    );
    if (coordinatorMatch) return coordinatorMatch;
    const thread = Object.values(state.threads).find((item) => item.sessionID === sessionID);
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
    const threads = Object.values(state.threads)
      .filter((thread) => thread.projectID === projectID)
      .sort((a, b) => b.updatedAt - a.updatedAt);
    return { project, threads };
  }

  async listSummaries(): Promise<ProjectSummary[]> {
    const state = await this.#readState();
    const threads = Object.values(state.threads);
    return Object.values(state.projects)
      .sort((a, b) => {
        if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
        return b.updatedAt - a.updatedAt;
      })
      .map((project) => {
        const mine = threads.filter((thread) => thread.projectID === project.id);
        return {
          id: project.id,
          name: project.name,
          goal: project.goal,
          directory: project.directory,
          coordinatorSessionID: project.coordinatorSessionID,
          pinned: project.pinned,
          paused: project.paused,
          waitingCount: mine.filter((t) => t.status === "waiting_on_you").length,
          workingCount: mine.filter((t) => t.status === "working").length,
          reviewCount: mine.filter((t) => t.status === "ready_for_review").length,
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
