import type { Plugin } from "@opencode/plugin";
import {
  CrossProjectLoopGuard,
  isCoordinatorOnlyTool,
  resolveSafeArtifactPath,
} from "./security.ts";
import {
  extractPrUrlFromText,
  makeId,
  parseModelTier,
  parseThreadStatus,
  prop,
  readBool,
  readNumber,
  readString,
  readStringArray,
  removeCleanGitWorktree,
} from "./server-helpers.ts";
import type { ProjectStore } from "./store.ts";
import {
  type SetupRecommendationInput,
  type SuggestedThreadInput,
} from "./suggestions.ts";
import { registerSuggestionTools } from "./tools-suggestions.ts";
import type {
  ArtifactRecord,
  ModelTier,
  ProjectAutomationInfo,
  ProjectRecord,
  ThreadPrInfo,
  ThreadRecord,
  WorkspaceOverview,
} from "./types.ts";

export interface SpawnThreadParams {
  readonly projectID: string;
  readonly title: string;
  readonly prompt: string;
  readonly isolate?: boolean;
  readonly branch?: string;
  readonly model?: string;
  readonly tier?: ModelTier;
  readonly dependsOn?: readonly string[];
  readonly launchedByMessageID?: string;
}

export interface CleanupThreadsParams {
  readonly projectID: string;
  readonly statuses?: readonly string[];
  readonly mode?: "resolve" | "delete";
  readonly olderThanHours?: number;
  readonly removeSessions?: boolean;
  readonly resolvedSubtitle?: string;
}

export interface ProjectToolsDeps {
  readonly store: ProjectStore;
  readonly nowMs: () => number;
  readonly crossProjectLoopGuard: CrossProjectLoopGuard;
  readonly session: {
    readonly context: Plugin.Context["session"]["context"];
    readonly synthetic: Plugin.Context["session"]["synthetic"];
    readonly formCreate?: Plugin.Context["session"]["form"]["create"];
  };
  readonly spawnThread: (input: SpawnThreadParams) => Promise<ThreadRecord | undefined>;
  readonly deliverMessageToThread: (
    threadID: string,
    message: string,
    workingSubtitle: string,
  ) => Promise<ThreadRecord | undefined>;
  readonly cleanupThreads: (
    input: CleanupThreadsParams,
  ) => Promise<{ affected: number; threadIDs: string[] } | undefined>;
  readonly snoozeThread: (input: {
    threadID: string;
    durationMinutes: number;
    note?: string;
  }) => Promise<ThreadRecord | undefined>;
  readonly buildWorkspaceOverview: () => Promise<WorkspaceOverview>;
  readonly createProjectAutomation: (input: {
    project: ProjectRecord;
    name: string;
    prompt: string;
    schedule: string;
  }) => Promise<ProjectAutomationInfo>;
  readonly syncCoordinatorContext: (projectID: string) => Promise<void>;
  readonly emitChange: (projectID: string, reason: string, threadID?: string) => Promise<void>;
  readonly notifyCoordinator: (
    project: ProjectRecord,
    thread: ThreadRecord,
    headline: string,
    details?: string,
    options?: { deduplicate?: boolean; otherThreadID?: string },
  ) => Promise<boolean>;
  readonly clearCollisionsWithThread: (
    projectID: string,
    finishedThreadIDs: readonly string[],
  ) => Promise<void>;
  readonly drainProjectQueue: (projectID: string) => Promise<ThreadRecord[]>;
  readonly setStepStartedAt: (threadID: string, timestamp: number) => void;
  readonly fetchPrInfo?: (repoDir: string, prRef: string) => Promise<ThreadPrInfo | undefined>;
  readonly suggestThreads: (
    projectID: string,
    suggestions: readonly SuggestedThreadInput[],
    append?: boolean,
  ) => Promise<ProjectRecord | undefined>;
  readonly proposeSetup: (
    projectID: string,
    recommendations: readonly SetupRecommendationInput[],
  ) => Promise<ProjectRecord | undefined>;
}

interface ParsedDecisionOption {
  readonly value: string;
  readonly label: string;
  readonly description?: string;
}

function parseDecisionOptions(raw: unknown): ParsedDecisionOption[] {
  if (!Array.isArray(raw)) return [];
  const options: ParsedDecisionOption[] = [];
  for (const item of raw) {
    if (typeof item === "string") {
      const trimmed = item.trim();
      if (trimmed) {
        options.push({ value: trimmed, label: trimmed });
      }
      continue;
    }
    if (typeof item === "object" && item !== null) {
      const label = readString(item, "label")?.trim();
      if (!label) continue;
      const value = readString(item, "value")?.trim() || label;
      const description = readString(item, "description")?.trim();
      options.push(description ? { value, label, description } : { value, label });
    }
  }
  return options;
}

export function registerProjectTools(
  tool: Pick<Plugin.Context["tool"], "transform">,
  deps: ProjectToolsDeps,
) {
  const { store, nowMs } = deps;

  const rejectIfWorkerSession = async (
    toolName: string,
    sessionID: string,
  ): Promise<{ content: string } | undefined> => {
    if (!isCoordinatorOnlyTool(toolName)) return undefined;
    const workerThread = await store.findThreadBySession(sessionID);
    if (!workerThread) return undefined;
    return {
      content: `Tool "${toolName}" is restricted to the Project Coordinator and cannot be called by worker thread "${workerThread.title}" (${workerThread.id}).`,
    };
  };

  return tool.transform((editor) => {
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
          tier: {
            type: "string",
            enum: ["fast", "standard", "heavy"],
            description: "Optional model tier (fast, standard, heavy) configured in the project",
          },
          dependsOn: {
            type: "array",
            items: { type: "string" },
            description:
              "Optional threadIDs that must reach idle, ready_for_review, or resolved before this thread starts",
          },
        },
        required: ["title", "prompt"],
        additionalProperties: false,
      },
      execute: async (rawInput, context) => {
        const denied = await rejectIfWorkerSession("project_spawn_thread", context.sessionID);
        if (denied) return denied;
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
        let thread: ThreadRecord | undefined;
        try {
          thread = await deps.spawnThread({
            projectID: project.id,
            title,
            prompt,
            isolate: readBool(rawInput, "isolate"),
            branch: readString(rawInput, "branch"),
            model: readString(rawInput, "model"),
            tier: parseModelTier(readString(rawInput, "tier")),
            dependsOn: readStringArray(rawInput, "dependsOn"),
            launchedByMessageID: context.messageID,
          });
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error);
          return { content: `Failed to spawn thread: ${reason}` };
        }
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
              model: thread.model ?? null,
              tier: thread.tier ?? null,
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
      execute: async (rawInput, context) => {
        const denied = await rejectIfWorkerSession("project_send_to_thread", context.sessionID);
        if (denied) return denied;
        const threadID = readString(rawInput, "threadID");
        const message = readString(rawInput, "message");
        if (!threadID || !message) return { content: "threadID and message are required." };
        const updated = await deps.deliverMessageToThread(threadID, message, "Procesando seguimiento");
        if (!updated) return { content: `Thread ${threadID} not found.` };
        return { content: `Sent message to thread ${updated.title} (${updated.id}).` };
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
        let sessionMissing = !thread.sessionID;
        let messages: Awaited<ReturnType<Plugin.Context["session"]["context"]>> = [];
        if (!sessionMissing) {
          try {
            messages = await deps.session.context({ sessionID: thread.sessionID });
          } catch {
            sessionMissing = true;
          }
        }
        const rawLimit = readNumber(rawInput, "limit");
        const safeLimit = rawLimit !== undefined && Number.isFinite(rawLimit) ? rawLimit : 6;
        const max = Math.max(1, Math.min(20, Math.floor(safeLimit)));
        const recent = messages.slice(-max);
        return {
          content: JSON.stringify(
            {
              thread,
              sessionMissing,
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
        const found = await store.findThreadBySession(context.sessionID);
        if (!found) return { content: "Current session is not a tracked project thread." };

        const requestedStatus = parseThreadStatus(readString(rawInput, "status"));
        const rawPrUrl = readString(rawInput, "prUrl");
        const summary = readString(rawInput, "summary");
        const waitingReason = readString(rawInput, "waitingReason");
        const notifyFlag = readBool(rawInput, "notifyCoordinator");
        const extractedPr = rawPrUrl?.trim() ? extractPrUrlFromText(rawPrUrl) : undefined;
        let acceptedPr = extractedPr;
        if (acceptedPr && deps.fetchPrInfo) {
          const verified = await deps
            .fetchPrInfo(found.worktreeDirectory ?? found.directory, acceptedPr.prUrl)
            .catch(() => undefined);
          if (!verified) acceptedPr = undefined;
        }

        const updated = await store.mutateThread(found.id, (current) => {
          const nextStatus = requestedStatus ?? current.status;
          return {
            ...current,
            status: nextStatus,
            subtitle: subtitle.trim().slice(0, 120),
            waitingReason:
              waitingReason?.trim() || (nextStatus === "waiting_on_you" ? current.waitingReason : undefined),
            ...(acceptedPr
              ? { prUrl: acceptedPr.prUrl, prNumber: acceptedPr.prNumber }
              : {}),
            lastReportedSummary: summary?.trim() || current.lastReportedSummary,
            updatedAt: nowMs(),
          };
        });
        if (!updated) return { content: "Current session is not a tracked project thread." };

        if (updated.status === "working") {
          deps.setStepStartedAt(updated.id, updated.updatedAt);
        }

        await deps.syncCoordinatorContext(updated.projectID);
        await deps.emitChange(updated.projectID, "thread_status_reported", updated.id);

        const shouldNotify =
          notifyFlag === true ||
          updated.status === "waiting_on_you" ||
          updated.status === "ready_for_review" ||
          updated.status === "idle" ||
          updated.status === "resolved";

        if (shouldNotify) {
          const project = await store.getProject(updated.projectID);
          if (project) {
            await deps.notifyCoordinator(
              project,
              updated,
              updated.waitingReason ?? updated.subtitle,
              summary,
            );
          }
        }

        if (updated.status !== "working") {
          await deps.clearCollisionsWithThread(updated.projectID, [updated.id]);
          await deps.drainProjectQueue(updated.projectID);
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
      execute: async (rawInput, context) => {
        const denied = await rejectIfWorkerSession("project_resolve_thread", context.sessionID);
        if (denied) return denied;
        const threadID = readString(rawInput, "threadID");
        if (!threadID) return { content: "threadID is required." };
        const thread = await store.getThread(threadID);
        if (!thread) return { content: `Thread ${threadID} not found.` };

        let removedWorktree = false;
        if (readBool(rawInput, "cleanupWorktree") && thread.worktreeDirectory) {
          removedWorktree = await removeCleanGitWorktree(thread.directory, thread.worktreeDirectory);
        }

        const updated = await store.mutateThread(threadID, (current) => ({
          ...current,
          status: "resolved",
          subtitle: "Resuelto",
          waitingReason: undefined,
          snoozedUntil: undefined,
          snoozeNote: undefined,
          rateLimitedUntil: undefined,
          worktreeDirectory: removedWorktree ? undefined : current.worktreeDirectory,
          updatedAt: nowMs(),
        }));
        if (!updated) return { content: `Thread ${threadID} not found.` };
        await deps.clearCollisionsWithThread(updated.projectID, [updated.id]);
        await deps.syncCoordinatorContext(updated.projectID);
        await deps.emitChange(updated.projectID, "thread_resolved", updated.id);
        await deps.drainProjectQueue(updated.projectID);
        return { content: `Resolved thread ${updated.title} (${updated.id}).` };
      },
    });

    editor.add({
      name: "project_cleanup_threads",
      description:
        "Resolve or delete inactive/resolved threads in the current project, cleaning up clean git worktrees.",
      input: {
        type: "object",
        properties: {
          statuses: {
            type: "array",
            items: {
              type: "string",
              enum: [
                "waiting_on_you",
                "ready_for_review",
                "working",
                "landing",
                "queued",
                "snoozed",
                "idle",
                "resolved",
              ],
            },
            description: 'Thread statuses to match (defaults to ["idle"])',
          },
          mode: {
            type: "string",
            enum: ["resolve", "delete"],
            description: "Mark matching threads resolved (default) or delete them from the project store",
          },
          olderThanHours: {
            type: "number",
            description: "Only match threads untouched for at least this many hours",
          },
          removeSessions: {
            type: "boolean",
            description: "When mode=delete, also remove underlying OpenCode sessions",
          },
        },
        additionalProperties: false,
      },
      execute: async (rawInput, context) => {
        const denied = await rejectIfWorkerSession("project_cleanup_threads", context.sessionID);
        if (denied) return denied;
        const project = await store.findProjectBySession(context.sessionID);
        if (!project) return { content: "Current session does not belong to a project." };
        const rawMode = readString(rawInput, "mode");
        const result = await deps.cleanupThreads({
          projectID: project.id,
          statuses: readStringArray(rawInput, "statuses"),
          mode: rawMode === "delete" ? "delete" : "resolve",
          olderThanHours: readNumber(rawInput, "olderThanHours"),
          removeSessions: readBool(rawInput, "removeSessions"),
        });
        if (!result) return { content: "Project not found." };
        return { content: JSON.stringify(result, null, 2) };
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
          updatedAt: nowMs(),
          updatedBySessionID: context.sessionID,
        });
        await deps.syncCoordinatorContext(project.id);
        await deps.emitChange(project.id, "memory_updated");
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
        const safePath = await resolveSafeArtifactPath(project.directory, artifactPath);
        if ("error" in safePath) {
          return { content: `Invalid artifact path: ${safePath.error}` };
        }
        const now = nowMs();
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
        await deps.emitChange(project.id, "artifact_added");
        return { content: `Saved artifact "${artifact.title}" (${artifact.path}).` };
      },
    });

    editor.add({
      name: "project_ask_decision",
      description:
        "Ask the user for a quick structured decision using a form with clear selectable options.",
      input: {
        type: "object",
        properties: {
          title: { type: "string", description: "Short form title" },
          question: { type: "string", description: "Question or prompt for the decision" },
          options: {
            type: "array",
            minItems: 1,
            description: "Selectable choices as strings or { value, label, description } objects",
            items: {
              anyOf: [
                { type: "string" },
                {
                  type: "object",
                  properties: {
                    value: { type: "string" },
                    label: { type: "string" },
                    description: { type: "string" },
                  },
                  required: ["label"],
                  additionalProperties: false,
                },
              ],
            },
          },
        },
        required: ["title", "question", "options"],
        additionalProperties: false,
      },
      execute: async (rawInput, context) => {
        const title = readString(rawInput, "title")?.trim();
        const question = readString(rawInput, "question")?.trim();
        const parsedOptions = parseDecisionOptions(prop(rawInput, "options"));
        if (!title || !question || parsedOptions.length === 0) {
          return { content: "title, question, and at least one option are required." };
        }
        const createForm = deps.session.formCreate;
        if (!createForm) {
          return { content: "Structured forms are not supported in this host." };
        }
        try {
          const form = await createForm({
            sessionID: context.sessionID,
            title,
            metadata: {
              source: "opencode-projects",
              kind: "decision",
            },
            fields: [
              {
                key: "decision",
                title: question,
                required: true,
                type: "string",
                options: parsedOptions,
                custom: true,
              },
            ],
          });
          const thread = await store.findThreadBySession(context.sessionID);
          if (thread) {
            await deps.emitChange(thread.projectID, "form_created", thread.id);
          } else {
            const project = await store.findProjectBySession(context.sessionID);
            if (project) {
              await deps.emitChange(project.id, "form_created");
            }
          }
          return {
            content: JSON.stringify(
              {
                formID: form.id,
                title: form.title,
                question,
                options: parsedOptions,
              },
              null,
              2,
            ),
          };
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error);
          return { content: `Failed to create decision form: ${reason}` };
        }
      },
    });

    editor.add({
      name: "project_message_project",
      description:
        "Send a synthetic coordination message to another project's Coordinator when cross-project messaging is allowed on both projects.",
      input: {
        type: "object",
        properties: {
          targetProjectNameOrID: {
            type: "string",
            description: "Target project ID or exact project name",
          },
          message: {
            type: "string",
            description: "Message content to deliver to the target project's Coordinator",
          },
        },
        required: ["targetProjectNameOrID", "message"],
        additionalProperties: false,
      },
      execute: async (rawInput, context) => {
        const denied = await rejectIfWorkerSession("project_message_project", context.sessionID);
        if (denied) return denied;
        const targetRef = readString(rawInput, "targetProjectNameOrID")?.trim();
        const message = readString(rawInput, "message")?.trim();
        if (!targetRef || !message) {
          return { content: "targetProjectNameOrID and message are required." };
        }
        const sourceProject = await store.findProjectBySession(context.sessionID);
        if (!sourceProject) {
          return { content: "Current session does not belong to a project." };
        }
        if (sourceProject.allowCrossProjectMessaging === false) {
          return {
            content: `Project "${sourceProject.name}" has cross-project messaging disabled.`,
          };
        }

        const allProjects = await store.listProjects();
        const lowerTarget = targetRef.toLowerCase();
        const targetProject =
          allProjects.find((item) => item.id === targetRef) ??
          allProjects.find((item) => item.name.trim().toLowerCase() === lowerTarget);
        if (!targetProject) {
          return { content: `Target project "${targetRef}" not found.` };
        }
        if (targetProject.id === sourceProject.id) {
          return { content: "Target project must be a different project." };
        }
        if (targetProject.allowCrossProjectMessaging === false) {
          return {
            content: `Target project "${targetProject.name}" has cross-project messaging disabled.`,
          };
        }

        const loopCheck = deps.crossProjectLoopGuard.checkAndRecord(
          sourceProject.id,
          targetProject.id,
          nowMs(),
        );
        if (!loopCheck.allowed) {
          return {
            content: `Cross-project message blocked: ${loopCheck.reason}`,
          };
        }

        try {
          await deps.session.synthetic({
            sessionID: targetProject.coordinatorSessionID,
            description: `⇄ Mensaje desde ${sourceProject.name}`,
            text: [
              `⇄ Cross-project message from "${sourceProject.name}" (${sourceProject.id}):`,
              "",
              message,
            ].join("\n"),
            metadata: {
              source: "opencode-projects",
              kind: "cross_project_message",
              fromProjectID: sourceProject.id,
              fromProjectName: sourceProject.name,
              toProjectID: targetProject.id,
              fromSessionID: context.sessionID,
            },
            delivery: "queue",
            resume: true,
          });
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error);
          return {
            content: `Failed to deliver cross-project message to "${targetProject.name}": ${reason}`,
          };
        }

        await store.mutateProject(targetProject.id, (current) => ({
          ...current,
          updatedAt: nowMs(),
        }));
        await deps.syncCoordinatorContext(targetProject.id);
        await deps.syncCoordinatorContext(sourceProject.id);
        await deps.emitChange(targetProject.id, "cross_project_message");
        return {
          content: `Sent cross-project message from "${sourceProject.name}" to "${targetProject.name}" (${targetProject.id}).`,
        };
      },
    });

    editor.add({
      name: "project_schedule_task",
      description: "Schedule a recurring or timed automation task for the current project.",
      input: {
        type: "object",
        properties: {
          name: { type: "string", description: "Short name for the scheduled task" },
          prompt: { type: "string", description: "Prompt to execute on schedule" },
          schedule: {
            type: "string",
            description:
              "Cron expression (e.g. '0 9 * * 1-5'), interval (e.g. '1h', 'every 30m'), or ISO timestamp",
          },
        },
        required: ["name", "prompt", "schedule"],
        additionalProperties: false,
      },
      execute: async (rawInput, context) => {
        const denied = await rejectIfWorkerSession("project_schedule_task", context.sessionID);
        if (denied) return denied;
        const name = readString(rawInput, "name")?.trim();
        const prompt = readString(rawInput, "prompt")?.trim();
        const schedule = readString(rawInput, "schedule")?.trim();
        if (!name || !prompt || !schedule) {
          return { content: "name, prompt, and schedule are required." };
        }
        const project = await store.findProjectBySession(context.sessionID);
        if (!project) {
          return { content: "Current session does not belong to a project." };
        }
        try {
          const automation = await deps.createProjectAutomation({
            project,
            name,
            prompt,
            schedule,
          });
          return { content: JSON.stringify(automation, null, 2) };
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error);
          return { content: `Failed to schedule task: ${reason}` };
        }
      },
    });

    editor.add({
      name: "project_snooze_thread",
      description:
        "Snooze a thread for a number of minutes and wake it with a reminder for the Coordinator when the timer expires.",
      input: {
        type: "object",
        properties: {
          threadID: { type: "string", description: "Target thread ID to snooze" },
          durationMinutes: {
            type: "number",
            description: "Minutes until the reminder wakes the thread",
          },
          note: { type: "string", description: "Optional reminder note" },
        },
        required: ["threadID", "durationMinutes"],
        additionalProperties: false,
      },
      execute: async (rawInput, context) => {
        const denied = await rejectIfWorkerSession("project_snooze_thread", context.sessionID);
        if (denied) return denied;
        const threadID = readString(rawInput, "threadID")?.trim();
        const durationMinutes = readNumber(rawInput, "durationMinutes");
        const note = readString(rawInput, "note");
        if (!threadID) return { content: "threadID is required." };
        if (durationMinutes === undefined || !Number.isFinite(durationMinutes) || durationMinutes <= 0) {
          return { content: "durationMinutes must be a positive number." };
        }
        const updated = await deps.snoozeThread({ threadID, durationMinutes, note });
        if (!updated) return { content: `Thread ${threadID} not found.` };
        return { content: JSON.stringify(updated, null, 2) };
      },
    });

    registerSuggestionTools(editor, store, deps, rejectIfWorkerSession);

    editor.add({
      name: "project_workspace_overview",
      description:
        "Return Mission Control overview across all projects in the workspace, including thread counts and threads needing attention.",
      input: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      execute: async () => {
        const overview = await deps.buildWorkspaceOverview();
        return { content: JSON.stringify(overview, null, 2) };
      },
    });
  });
}
