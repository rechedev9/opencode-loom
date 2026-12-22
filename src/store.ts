import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type {
  ArtifactRecord,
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

function emptyState(): StoreFile {
  return { version: 1, projects: {}, threads: {} };
}

function isRecordOf<T>(value: unknown): value is Record<string, T> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isEnoentError(error: unknown): boolean {
  return typeof error === "object" && error !== null && Reflect.get(error, "code") === "ENOENT";
}

export class ProjectStore {
  readonly #filePath: string;
  #writeChain: Promise<void> = Promise.resolve();

  constructor(filePath: string = DEFAULT_STATE_PATH) {
    this.#filePath = filePath;
  }

  get filePath(): string {
    return this.#filePath;
  }

  async #readState(): Promise<StoreFile> {
    let raw: string;
    try {
      raw = await fs.readFile(this.#filePath, "utf8");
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
        await fs.rename(tmp, this.#filePath);
      }
      return result;
    };

    const next = this.#writeChain.then(run, run);
    this.#writeChain = next.then(
      () => undefined,
      () => undefined,
    );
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
}
