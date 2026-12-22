import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { Plugin } from "@opencode/plugin";
import {
  buildCoordinatorContextBlock,
  buildWorkerContextBlock,
  COORDINATOR_AGENT_ID,
  COORDINATOR_SYSTEM_PROMPT,
  WORKER_AGENT_ID,
  WORKER_SYSTEM_PROMPT,
} from "./prompts.ts";
import { ProjectsRpc } from "./rpc.ts";
import { ProjectStore } from "./store.ts";
import type { ArtifactRecord, ProjectRecord, ThreadRecord, ThreadStatus } from "./types.ts";

const execFileAsync = promisify(execFile);
const PROJECT_CONTEXT_KEY = "opencode-projects.state";
const PR_URL_PATTERN = /https:\/\/github\.com\/[^/\s]+\/[^/\s]+\/pull\/(\d+)/;

async function createGitWorktree(
  repoDir: string,
  worktreeName: string,
  branch: string,
): Promise<string> {
  const root = path.join(os.homedir(), ".local", "share", "opencode", "projects-worktrees", path.basename(repoDir));
  await fs.mkdir(root, { recursive: true });
  const targetDir = path.join(root, worktreeName);
  await execFileAsync("git", ["worktree", "add", "-b", branch, targetDir], { cwd: repoDir });
  return targetDir;
}

async function removeGitWorktree(repoDir: string, worktreeDir: string): Promise<void> {
  await execFileAsync("git", ["worktree", "remove", worktreeDir], { cwd: repoDir });
}

function makeId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(6).toString("hex")}`;
}

function slugify(value: string): string {
  return (
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "thread"
  );
}

function prop(value: unknown, key: string): unknown {
  if (typeof value !== "object" || value === null) return undefined;
  return Reflect.get(value, key);
}

function readString(value: unknown, key: string): string | undefined {
  const field = prop(value, key);
  return typeof field === "string" ? field : undefined;
}

function readBool(value: unknown, key: string): boolean | undefined {
  const field = prop(value, key);
  return typeof field === "boolean" ? field : undefined;
}

function readNumber(value: unknown, key: string): number | undefined {
  const field = prop(value, key);
  return typeof field === "number" ? field : undefined;
}

function shortPath(filePath: string): string {
  const normalized = filePath.replace(/\\/g, "/");
  const parts = normalized.split("/").filter(Boolean);
  return parts.slice(-2).join("/") || filePath;
}

function summarizeToolActivity(tool: string, input: unknown): string | undefined {
  const pathArg = readString(input, "path");
  if (tool === "read" && pathArg) {
    return `Leyendo ${shortPath(pathArg)}`;
  }
  if ((tool === "edit" || tool === "write") && pathArg) {
    return `Editando ${shortPath(pathArg)}`;
  }
  const patternArg = readString(input, "pattern");
  if (tool === "grep" && patternArg) {
    return `Buscando "${patternArg.slice(0, 40)}"`;
  }
  const commandArg = readString(input, "command");
  if (tool === "shell" && commandArg) {
    return `Ejecutando ${commandArg.slice(0, 52)}`;
  }
  const queryArg = readString(input, "query");
  if (tool === "websearch" && queryArg) {
    return `Buscando en web: ${queryArg.slice(0, 42)}`;
  }
  return undefined;
}

function parseModelRef(
  value: string | undefined,
): { providerID: string; id: string; variant?: string } | undefined {
  if (!value?.trim()) return undefined;
  const trimmed = value.trim();
  const slash = trimmed.indexOf("/");
  if (slash <= 0 || slash === trimmed.length - 1) return undefined;
  const providerID = trimmed.slice(0, slash);
  const rest = trimmed.slice(slash + 1);
  const hash = rest.indexOf("#");
  if (hash > 0 && hash < rest.length - 1) {
    return {
      providerID,
      id: rest.slice(0, hash),
      variant: rest.slice(hash + 1),
    };
  }
  return { providerID, id: rest };
}

function parseThreadStatus(value: unknown): ThreadStatus | undefined {
  switch (value) {
    case "waiting_on_you":
    case "ready_for_review":
    case "working":
    case "landing":
    case "idle":
    case "resolved":
      return value;
    default:
      return undefined;
  }
}

export default Plugin.define({
  id: "opencode-projects",
  async setup(ctx) {
    const store = new ProjectStore();
    const disposables: Array<() => Promise<void> | void> = [];

    const syncCoordinatorContext = async (projectID: string): Promise<void> => {
      const snapshot = await store.getSnapshot(projectID);
      if (!snapshot) return;
      const value = buildCoordinatorContextBlock(snapshot.project, snapshot.threads);
      try {
        await ctx.session.instructions.entry.put({
          sessionID: snapshot.project.coordinatorSessionID,
          key: PROJECT_CONTEXT_KEY,
          value,
        });
      } catch {
        // Coordinator session may not be reachable yet or may have been deleted externally.
      }
    };

    const syncWorkerContext = async (project: ProjectRecord, thread: ThreadRecord): Promise<void> => {
      const value = buildWorkerContextBlock(project, thread);
      try {
        await ctx.session.instructions.entry.put({
          sessionID: thread.sessionID,
          key: PROJECT_CONTEXT_KEY,
          value,
        });
      } catch {
        // Worker session may have been removed.
      }
    };

    const notifyCoordinator = async (
      project: ProjectRecord,
      thread: ThreadRecord,
      headline: string,
      details?: string,
    ): Promise<void> => {
      if (project.paused) return;
      const lines = [
        `↩ Thread update: "${thread.title}" (${thread.id})`,
        `Status: ${thread.status}`,
        headline,
      ];
      if (thread.branch) lines.push(`Branch: ${thread.branch}`);
      if (thread.prUrl) lines.push(`PR: ${thread.prUrl}`);
      if (details) lines.push("", details);

      try {
        await ctx.session.synthetic({
          sessionID: project.coordinatorSessionID,
          description: `↩ ${thread.title}`,
          text: lines.join("\n"),
          metadata: {
            source: "opencode-projects",
            kind: "thread_report",
            projectID: project.id,
            threadID: thread.id,
            threadSessionID: thread.sessionID,
            status: thread.status,
          },
          delivery: "queue",
          resume: true,
        });
      } catch {
        // Ignore if coordinator session is unavailable.
      }
    };

    const emitChange = async (projectID: string, reason: string, threadID?: string): Promise<void> => {
      await rpcReg.events.emit("updated", threadID ? { projectID, threadID, reason } : { projectID, reason });
    };

    const createProject = async (input: {
      name: string;
      goal?: string;
      directory?: string;
      instructions?: string;
      pinned?: boolean;
    }) => {
      const directory = input.directory?.trim() || ctx.location.directory;
      const coordinator = await ctx.session.create({
        title: input.name.trim(),
        agent: COORDINATOR_AGENT_ID,
        location: { directory },
        metadata: {
          source: "opencode-projects",
          role: "coordinator",
        },
      });

      const now = Date.now();
      const project: ProjectRecord = {
        id: makeId("proj"),
        name: input.name.trim(),
        goal: input.goal?.trim() ?? "",
        directory,
        coordinatorSessionID: coordinator.id,
        instructions: input.instructions?.trim() ?? "",
        pinned: input.pinned ?? true,
        paused: false,
        contextItems: [
          {
            id: makeId("ctx"),
            kind: "repo",
            label: shortPath(directory),
            target: directory,
            addedAt: now,
          },
        ],
        memory: [],
        artifacts: [],
        createdAt: now,
        updatedAt: now,
      };

      await store.saveProject(project);
      await syncCoordinatorContext(project.id);
      await emitChange(project.id, "project_created");
      const threads: ThreadRecord[] = [];
      return { project, threads };
    };

    const spawnThread = async (input: {
      projectID: string;
      title: string;
      prompt: string;
      isolate?: boolean;
      branch?: string;
      model?: string;
    }): Promise<ThreadRecord | undefined> => {
      const project = await store.getProject(input.projectID);
      if (!project) return undefined;

      let worktreeDirectory: string | undefined;
      let branch = input.branch?.trim() || undefined;
      let targetDirectory = project.directory;

      if (input.isolate) {
        const worktreeName = `${slugify(input.title)}-${crypto.randomBytes(2).toString("hex")}`;
        const requestedBranch = branch ?? `thread/${worktreeName}`;
        try {
          worktreeDirectory = await createGitWorktree(project.directory, worktreeName, requestedBranch);
          branch = requestedBranch;
          targetDirectory = worktreeDirectory;
        } catch {
          branch = undefined;
          // Fall back to project directory if repository does not support worktrees.
        }
      }

      const parsedModel = parseModelRef(input.model);
      const workerSession = await ctx.session.create({
        title: input.title.trim(),
        agent: WORKER_AGENT_ID,
        model: parsedModel,
        location: { directory: targetDirectory },
        metadata: {
          source: "opencode-projects",
          role: "worker",
          projectID: project.id,
        },
      });

      const now = Date.now();
      const thread: ThreadRecord = {
        id: makeId("thr"),
        projectID: project.id,
        sessionID: workerSession.id,
        title: input.title.trim(),
        goal: input.prompt.trim(),
        status: "working",
        subtitle: "Iniciando tarea",
        directory: project.directory,
        worktreeDirectory,
        branch,
        createdAt: now,
        updatedAt: now,
      };

      await store.saveThread(thread);
      await store.saveProject({ ...project, updatedAt: now });
      await syncWorkerContext(project, thread);
      await syncCoordinatorContext(project.id);

      await ctx.session.prompt({
        sessionID: workerSession.id,
        text: input.prompt.trim(),
      });

      await emitChange(project.id, "thread_spawned", thread.id);
      return thread;
    };

    const agentReg = await ctx.agent.transform((editor) => {
      editor.update(COORDINATOR_AGENT_ID, (agent) => {
        agent.description = "Project Coordinator that orchestrates parallel worker threads";
        agent.mode = "primary";
        agent.system = COORDINATOR_SYSTEM_PROMPT;
      });
      editor.update(WORKER_AGENT_ID, (agent) => {
        agent.description = "Focused project worker thread executing one delegated goal";
        agent.mode = "all";
        agent.system = WORKER_SYSTEM_PROMPT;
      });
    });
    disposables.push(() => agentReg.dispose());

    const toolReg = await ctx.tool.transform((editor) => {
      editor.add({
        name: "project_spawn_thread",
        description:
          "Start a parallel worker thread in the current project. Use isolate=true when the thread will edit git files.",
        input: {
          type: "object",
          properties: {
            title: { type: "string", description: "Short human-readable thread title" },
            prompt: { type: "string", description: "Complete task brief for the worker thread" },
            isolate: {
              type: "boolean",
              description: "Create an isolated git worktree and branch for this thread",
            },
            branch: { type: "string", description: "Optional git branch name when isolate=true" },
            model: {
              type: "string",
              description: "Optional model reference as providerID/modelID or providerID/modelID#variant",
            },
          },
          required: ["title", "prompt"],
          additionalProperties: false,
        },
        execute: async (rawInput, context) => {
          const title = readString(rawInput, "title");
          const prompt = readString(rawInput, "prompt");
          if (!title || !prompt) {
            return { content: "title and prompt are required." };
          }
          const project = await store.findProjectBySession(context.sessionID);
          if (!project) {
            return {
              content: "Current session does not belong to a coordinated project. Create a project first.",
            };
          }
          const thread = await spawnThread({
            projectID: project.id,
            title,
            prompt,
            isolate: readBool(rawInput, "isolate"),
            branch: readString(rawInput, "branch"),
            model: readString(rawInput, "model"),
          });
          if (!thread) {
            return { content: "Failed to spawn thread." };
          }
          return {
            content: JSON.stringify(
              {
                threadID: thread.id,
                sessionID: thread.sessionID,
                title: thread.title,
                branch: thread.branch ?? null,
                directory: thread.worktreeDirectory ?? thread.directory,
                status: thread.status,
              },
              null,
              2,
            ),
          };
        },
      });

      editor.add({
        name: "project_send_to_thread",
        description: "Send a follow-up instruction or context update to an existing project thread.",
        input: {
          type: "object",
          properties: {
            threadID: { type: "string" },
            message: { type: "string" },
          },
          required: ["threadID", "message"],
          additionalProperties: false,
        },
        execute: async (rawInput) => {
          const threadID = readString(rawInput, "threadID");
          const message = readString(rawInput, "message");
          if (!threadID || !message) return { content: "threadID and message are required." };
          const thread = await store.getThread(threadID);
          if (!thread) return { content: `Thread ${threadID} not found.` };
          const updated: ThreadRecord = {
            ...thread,
            status: "working",
            subtitle: "Procesando seguimiento",
            waitingReason: undefined,
            updatedAt: Date.now(),
          };
          await store.saveThread(updated);
          await ctx.session.prompt({
            sessionID: thread.sessionID,
            text: message,
          });
          await syncCoordinatorContext(thread.projectID);
          await emitChange(thread.projectID, "thread_messaged", thread.id);
          return { content: `Sent message to thread ${thread.title} (${thread.id}).` };
        },
      });

      editor.add({
        name: "project_read_thread",
        description: "Read the latest status and recent messages of a worker thread.",
        input: {
          type: "object",
          properties: {
            threadID: { type: "string" },
            limit: { type: "number" },
          },
          required: ["threadID"],
          additionalProperties: false,
        },
        execute: async (rawInput) => {
          const threadID = readString(rawInput, "threadID");
          if (!threadID) return { content: "threadID is required." };
          const thread = await store.getThread(threadID);
          if (!thread) return { content: `Thread ${threadID} not found.` };
          const messages = await ctx.session.context({ sessionID: thread.sessionID });
          const limit = readNumber(rawInput, "limit") ?? 6;
          const max = Math.max(1, Math.min(20, limit));
          const recent = messages.slice(-max);
          return {
            content: JSON.stringify(
              {
                thread,
                recentMessageCount: recent.length,
                recent,
              },
              null,
              2,
            ),
          };
        },
      });

      editor.add({
        name: "project_report_status",
        description:
          "Update the current thread's live 1-line subtitle, PR link, and status, and optionally notify the Project Coordinator.",
        input: {
          type: "object",
          properties: {
            subtitle: { type: "string", description: "Short 1-line description of current progress" },
            status: {
              type: "string",
              enum: ["working", "waiting_on_you", "ready_for_review", "landing", "idle", "resolved"],
            },
            summary: { type: "string", description: "Concise report to send back to the coordinator" },
            waitingReason: { type: "string", description: "What input or decision is needed from the user" },
            prUrl: { type: "string" },
            notifyCoordinator: { type: "boolean" },
          },
          required: ["subtitle"],
          additionalProperties: false,
        },
        execute: async (rawInput, context) => {
          const subtitle = readString(rawInput, "subtitle");
          if (!subtitle) return { content: "subtitle is required." };
          const thread = await store.findThreadBySession(context.sessionID);
          if (!thread) return { content: "Current session is not a tracked project thread." };

          const nextStatus = parseThreadStatus(readString(rawInput, "status")) ?? thread.status;
          const prUrl = readString(rawInput, "prUrl");
          const summary = readString(rawInput, "summary");
          const waitingReason = readString(rawInput, "waitingReason");
          const notifyFlag = readBool(rawInput, "notifyCoordinator");
          const prMatch = prUrl?.match(PR_URL_PATTERN);
          const updated: ThreadRecord = {
            ...thread,
            status: nextStatus,
            subtitle: subtitle.trim().slice(0, 120),
            waitingReason:
              waitingReason?.trim() || (nextStatus === "waiting_on_you" ? thread.waitingReason : undefined),
            prUrl: prUrl?.trim() || thread.prUrl,
            prNumber: prMatch ? Number(prMatch[1]) : thread.prNumber,
            lastReportedSummary: summary?.trim() || thread.lastReportedSummary,
            updatedAt: Date.now(),
          };
          await store.saveThread(updated);
          await syncCoordinatorContext(updated.projectID);
          await emitChange(updated.projectID, "thread_status_reported", updated.id);

          const shouldNotify =
            notifyFlag === true ||
            nextStatus === "waiting_on_you" ||
            nextStatus === "ready_for_review" ||
            nextStatus === "idle" ||
            nextStatus === "resolved";

          if (shouldNotify) {
            const project = await store.getProject(updated.projectID);
            if (project) {
              await notifyCoordinator(
                project,
                updated,
                updated.waitingReason ?? updated.subtitle,
                summary,
              );
            }
          }

          return { content: `Updated thread "${updated.title}" -> ${updated.status}: ${updated.subtitle}` };
        },
      });

      editor.add({
        name: "project_resolve_thread",
        description: "Mark a thread resolved and optionally remove its isolated git worktree.",
        input: {
          type: "object",
          properties: {
            threadID: { type: "string" },
            cleanupWorktree: { type: "boolean" },
          },
          required: ["threadID"],
          additionalProperties: false,
        },
        execute: async (rawInput) => {
          const threadID = readString(rawInput, "threadID");
          if (!threadID) return { content: "threadID is required." };
          const thread = await store.getThread(threadID);
          if (!thread) return { content: `Thread ${threadID} not found.` };

          if (readBool(rawInput, "cleanupWorktree") && thread.worktreeDirectory) {
            try {
              await removeGitWorktree(thread.directory, thread.worktreeDirectory);
            } catch {
              // Keep worktree if it still has uncommitted work.
            }
          }

          const updated: ThreadRecord = {
            ...thread,
            status: "resolved",
            subtitle: "Resuelto",
            waitingReason: undefined,
            updatedAt: Date.now(),
          };
          await store.saveThread(updated);
          await syncCoordinatorContext(updated.projectID);
          await emitChange(updated.projectID, "thread_resolved", updated.id);
          return { content: `Resolved thread ${updated.title} (${updated.id}).` };
        },
      });

      editor.add({
        name: "project_memory_write",
        description: "Save or update a shared memory entry visible to the Coordinator and all project threads.",
        input: {
          type: "object",
          properties: {
            key: { type: "string", description: "Short topic key, e.g. release-cadence or thread-limit" },
            content: { type: "string", description: "Concise fact, decision, or preference to remember" },
          },
          required: ["key", "content"],
          additionalProperties: false,
        },
        execute: async (rawInput, context) => {
          const key = readString(rawInput, "key");
          const content = readString(rawInput, "content");
          if (!key || !content) return { content: "key and content are required." };
          const project = await store.findProjectBySession(context.sessionID);
          if (!project) return { content: "Current session does not belong to a project." };
          await store.upsertMemory(project.id, {
            key: key.trim(),
            content: content.trim(),
            updatedAt: Date.now(),
            updatedBySessionID: context.sessionID,
          });
          await syncCoordinatorContext(project.id);
          await emitChange(project.id, "memory_updated");
          return { content: `Saved project memory "${key.trim()}".` };
        },
      });

      editor.add({
        name: "project_save_artifact",
        description: "Register a file or deliverable produced by a thread in the project's Artifacts and Context tab.",
        input: {
          type: "object",
          properties: {
            title: { type: "string" },
            path: { type: "string" },
            summary: { type: "string" },
          },
          required: ["title", "path", "summary"],
          additionalProperties: false,
        },
        execute: async (rawInput, context) => {
          const title = readString(rawInput, "title");
          const artifactPath = readString(rawInput, "path");
          const summary = readString(rawInput, "summary");
          if (!title || !artifactPath || !summary) {
            return { content: "title, path, and summary are required." };
          }
          const project = await store.findProjectBySession(context.sessionID);
          if (!project) return { content: "Current session does not belong to a project." };
          const now = Date.now();
          const artifact: ArtifactRecord = {
            id: makeId("art"),
            title: title.trim(),
            path: artifactPath.trim(),
            summary: summary.trim(),
            threadSessionID: context.sessionID,
            createdAt: now,
            updatedAt: now,
          };
          await store.addArtifact(project.id, artifact);
          await emitChange(project.id, "artifact_added");
          return { content: `Saved artifact "${artifact.title}" (${artifact.path}).` };
        },
      });
    });
    disposables.push(() => toolReg.dispose());

    const toolBeforeReg = await ctx.tool.hook("execute.before", async (event) => {
      if (event.tool.startsWith("project_")) return;
      const thread = await store.findThreadBySession(event.sessionID);
      if (!thread) return;
      const subtitle = summarizeToolActivity(event.tool, event.input);
      if (!subtitle || subtitle === thread.subtitle) return;
      const updated: ThreadRecord = {
        ...thread,
        status: thread.status === "waiting_on_you" ? "waiting_on_you" : "working",
        subtitle,
        updatedAt: Date.now(),
      };
      await store.saveThread(updated);
      await emitChange(updated.projectID, "thread_activity", updated.id);
    });
    disposables.push(() => toolBeforeReg.dispose());

    const rpcReg = await ctx.rpc.register(ProjectsRpc, {
      listProjects: async () => {
        const projects = await store.listSummaries();
        return { projects: projects.map((item) => ({ ...item })) };
      },
      getProject: async (rawInput) => {
        let projectID = readString(rawInput, "projectID");
        const sessionID = readString(rawInput, "sessionID");
        if (!projectID && sessionID) {
          const project = await store.findProjectBySession(sessionID);
          projectID = project?.id;
        }
        if (!projectID) return { snapshot: null };
        const snapshot = await store.getSnapshot(projectID);
        return { snapshot: snapshot ? { ...snapshot } : null };
      },
      createProject: async (rawInput, context) => {
        const name = readString(rawInput, "name");
        if (!name?.trim()) {
          return context.error("invalid_input", "Project name is required", { reason: "empty_name" });
        }
        const snapshot = await createProject({
          name,
          goal: readString(rawInput, "goal"),
          directory: readString(rawInput, "directory"),
          instructions: readString(rawInput, "instructions"),
          pinned: readBool(rawInput, "pinned"),
        });
        return { snapshot: { ...snapshot } };
      },
      updateProject: async (rawInput, context) => {
        const projectID = readString(rawInput, "projectID") ?? "";
        const project = await store.getProject(projectID);
        if (!project) {
          return context.error("not_found", "Project not found", { projectID });
        }
        const name = readString(rawInput, "name");
        const goal = readString(rawInput, "goal");
        const instructions = readString(rawInput, "instructions");
        const pinned = readBool(rawInput, "pinned");
        const paused = readBool(rawInput, "paused");
        const updated: ProjectRecord = {
          ...project,
          name: name !== undefined ? name.trim() || project.name : project.name,
          goal: goal !== undefined ? goal.trim() : project.goal,
          instructions: instructions !== undefined ? instructions.trim() : project.instructions,
          pinned: pinned ?? project.pinned,
          paused: paused ?? project.paused,
          updatedAt: Date.now(),
        };
        await store.saveProject(updated);
        await syncCoordinatorContext(updated.id);
        await emitChange(updated.id, "project_updated");
        const snapshot = await store.getSnapshot(updated.id);
        if (!snapshot) {
          return context.error("not_found", "Project not found", { projectID: updated.id });
        }
        return { snapshot: { ...snapshot } };
      },
      deleteProject: async (rawInput) => {
        const projectID = readString(rawInput, "projectID") ?? "";
        const existing = await store.getProject(projectID);
        if (!existing) return { deleted: false };
        await store.deleteProject(projectID);
        await emitChange(projectID, "project_deleted");
        return { deleted: true };
      },
      spawnThread: async (rawInput, context) => {
        const projectID = readString(rawInput, "projectID") ?? "";
        const title = readString(rawInput, "title") ?? "";
        const prompt = readString(rawInput, "prompt") ?? "";
        const thread = await spawnThread({
          projectID,
          title,
          prompt,
          isolate: readBool(rawInput, "isolate"),
          branch: readString(rawInput, "branch"),
          model: readString(rawInput, "model"),
        });
        if (!thread) {
          return context.error("not_found", "Project not found", { projectID });
        }
        return { thread: { ...thread } };
      },
      sendToThread: async (rawInput, context) => {
        const threadID = readString(rawInput, "threadID") ?? "";
        const message = readString(rawInput, "message") ?? "";
        const thread = await store.getThread(threadID);
        if (!thread) {
          return context.error("not_found", "Thread not found", { threadID });
        }
        const updated: ThreadRecord = {
          ...thread,
          status: "working",
          subtitle: "Recibiendo mensaje",
          waitingReason: undefined,
          updatedAt: Date.now(),
        };
        await store.saveThread(updated);
        await ctx.session.prompt({ sessionID: thread.sessionID, text: message });
        await syncCoordinatorContext(updated.projectID);
        await emitChange(updated.projectID, "thread_messaged", updated.id);
        return { thread: { ...updated } };
      },
      stopThread: async (rawInput, context) => {
        const threadID = readString(rawInput, "threadID") ?? "";
        const thread = await store.getThread(threadID);
        if (!thread) {
          return context.error("not_found", "Thread not found", { threadID });
        }
        const res = await ctx.session.interrupt({ sessionID: thread.sessionID, resume: false });
        const updated: ThreadRecord = {
          ...thread,
          status: "idle",
          subtitle: "Detenido",
          updatedAt: Date.now(),
        };
        await store.saveThread(updated);
        await syncCoordinatorContext(updated.projectID);
        await emitChange(updated.projectID, "thread_stopped", updated.id);
        return { interrupted: res.interrupted };
      },
      setThreadStatus: async (rawInput, context) => {
        const threadID = readString(rawInput, "threadID") ?? "";
        const thread = await store.getThread(threadID);
        if (!thread) {
          return context.error("not_found", "Thread not found", { threadID });
        }
        const status = parseThreadStatus(readString(rawInput, "status")) ?? thread.status;
        const subtitle = readString(rawInput, "subtitle");
        const updated: ThreadRecord = {
          ...thread,
          status,
          subtitle: subtitle?.trim() || thread.subtitle,
          waitingReason: status === "waiting_on_you" ? thread.waitingReason : undefined,
          updatedAt: Date.now(),
        };
        await store.saveThread(updated);
        await syncCoordinatorContext(updated.projectID);
        await emitChange(updated.projectID, "thread_status_changed", updated.id);
        return { thread: { ...updated } };
      },
      writeMemory: async (rawInput, context) => {
        const projectID = readString(rawInput, "projectID") ?? "";
        const key = readString(rawInput, "key") ?? "";
        const content = readString(rawInput, "content") ?? "";
        const updated = await store.upsertMemory(projectID, {
          key: key.trim(),
          content: content.trim(),
          updatedAt: Date.now(),
        });
        if (!updated) {
          return context.error("not_found", "Project not found", { projectID });
        }
        await syncCoordinatorContext(updated.id);
        await emitChange(updated.id, "memory_updated");
        const snapshot = await store.getSnapshot(updated.id);
        if (!snapshot) {
          return context.error("not_found", "Project not found", { projectID: updated.id });
        }
        return { snapshot: { ...snapshot } };
      },
      deleteMemory: async (rawInput, context) => {
        const projectID = readString(rawInput, "projectID") ?? "";
        const key = readString(rawInput, "key") ?? "";
        const updated = await store.removeMemory(projectID, key);
        if (!updated) {
          return context.error("not_found", "Project not found", { projectID });
        }
        await syncCoordinatorContext(updated.id);
        await emitChange(updated.id, "memory_updated");
        const snapshot = await store.getSnapshot(updated.id);
        if (!snapshot) {
          return context.error("not_found", "Project not found", { projectID: updated.id });
        }
        return { snapshot: { ...snapshot } };
      },
    });
    disposables.push(() => rpcReg.dispose());

    const controller = new AbortController();
    disposables.push(() => controller.abort());

    void (async () => {
      try {
        for await (const event of ctx.event.subscribe({
          types: [
            "session.execution.started",
            "session.execution.succeeded",
            "session.execution.failed",
            "session.execution.interrupted",
            "session.idle",
            "permission.asked",
            "permission.replied",
            "form.created",
            "form.replied",
            "form.cancelled",
          ],
          signal: controller.signal,
        })) {
          const sessionID = extractSessionID(event);
          if (!sessionID) continue;
          const thread = await store.findThreadBySession(sessionID);
          if (!thread) continue;

          if (event.type === "session.execution.started") {
            if (thread.status !== "working") {
              await store.saveThread({
                ...thread,
                status: "working",
                waitingReason: undefined,
                updatedAt: Date.now(),
              });
              await emitChange(thread.projectID, "thread_started", thread.id);
            }
          } else if (event.type === "permission.asked" || event.type === "form.created") {
            const reason =
              event.type === "permission.asked"
                ? "Esperando aprobación de permiso"
                : "Esperando tu respuesta a una pregunta";
            const updated: ThreadRecord = {
              ...thread,
              status: "waiting_on_you",
              waitingReason: reason,
              subtitle: reason,
              updatedAt: Date.now(),
            };
            await store.saveThread(updated);
            await syncCoordinatorContext(updated.projectID);
            await emitChange(updated.projectID, "thread_waiting", updated.id);
            const project = await store.getProject(updated.projectID);
            if (project) {
              await notifyCoordinator(project, updated, reason);
            }
          } else if (
            event.type === "permission.replied" ||
            event.type === "form.replied" ||
            event.type === "form.cancelled"
          ) {
            if (thread.status === "waiting_on_you") {
              await store.saveThread({
                ...thread,
                status: "working",
                waitingReason: undefined,
                subtitle: "Continuando trabajo",
                updatedAt: Date.now(),
              });
              await emitChange(thread.projectID, "thread_resumed", thread.id);
            }
          } else if (event.type === "session.execution.failed") {
            const updated: ThreadRecord = {
              ...thread,
              status: "waiting_on_you",
              waitingReason: "La ejecución falló y requiere revisión",
              subtitle: "Error en la ejecución",
              updatedAt: Date.now(),
            };
            await store.saveThread(updated);
            await syncCoordinatorContext(updated.projectID);
            await emitChange(updated.projectID, "thread_failed", updated.id);
            const project = await store.getProject(updated.projectID);
            if (project) {
              await notifyCoordinator(project, updated, "El hilo ha fallado durante su ejecución.");
            }
          } else if (event.type === "session.execution.succeeded" || event.type === "session.idle") {
            if (thread.status === "working") {
              const nextStatus: ThreadStatus = thread.prUrl ? "ready_for_review" : "idle";
              const updated: ThreadRecord = {
                ...thread,
                status: nextStatus,
                subtitle: nextStatus === "ready_for_review" ? "PR lista para revisar" : "Turno terminado",
                updatedAt: Date.now(),
              };
              await store.saveThread(updated);
              await syncCoordinatorContext(updated.projectID);
              await emitChange(updated.projectID, "thread_idle", updated.id);
              const project = await store.getProject(updated.projectID);
              if (project) {
                await notifyCoordinator(project, updated, updated.subtitle, updated.lastReportedSummary);
              }
            }
          }
        }
      } catch {
        // Subscription aborted during plugin cleanup.
      }
    })();

    return async () => {
      for (const dispose of disposables.reverse()) {
        await dispose();
      }
    };
  },
});

function extractSessionID(event: unknown): string | undefined {
  return readString(event, "sessionID") ?? readString(prop(event, "data"), "sessionID");
}
