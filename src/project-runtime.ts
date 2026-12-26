import fs from "node:fs/promises";
import path from "node:path";
import { normalizeOptionalText } from "./forms.ts";
import { deriveThreadTransitionFromPr } from "./pr-watcher.ts";
import {
  belongsToProject,
  parseAutomationTrigger,
  projectLocation,
  toProjectAutomationInfo,
} from "./plugin-helpers.ts";
import { makeId, shortPath } from "./server-helpers.ts";
import type { ProjectStore } from "./store.ts";
import type { ThreadRuntimeState } from "./thread-runtime.ts";
import type {
  AttentionThreadItem,
  ProjectAutomationInfo,
  ProjectRecord,
  ThreadPrInfo,
  ThreadRecord,
  ThreadStatus,
  WorkspaceOverview,
} from "./types.ts";
import type { ProjectsPluginContext } from "./index.ts";

async function isGitRepository(directory: string): Promise<boolean> {
  try {
    const stat = await fs.stat(path.join(directory, ".git"));
    return stat.isDirectory() || stat.isFile();
  } catch {
    return false;
  }
}

export interface ProjectRuntimeDeps {
  readonly ctx: ProjectsPluginContext;
  readonly store: ProjectStore;
  readonly nowMs: () => number;
  readonly state: ThreadRuntimeState;
  readonly emitChange: (
    projectID: string,
    reason: string,
    threadID?: string,
    threadPatch?: ThreadRecord | Record<string, unknown>,
  ) => Promise<void>;
  readonly syncCoordinatorContext: (projectID: string) => Promise<void>;
  readonly notifyCoordinator: (
    project: ProjectRecord,
    thread: ThreadRecord,
    headline: string,
    details?: string,
    notifyOptions?: { deduplicate?: boolean; otherThreadID?: string },
  ) => Promise<boolean>;
  readonly clearCollisionsWithThread: (
    projectID: string,
    finishedThreadIDs: readonly string[],
  ) => Promise<void>;
  readonly drainProjectQueue: (projectID: string) => Promise<ThreadRecord[]>;
  readonly promptWithSessionRecovery: (
    thread: ThreadRecord,
    text: string,
    project?: ProjectRecord,
  ) => Promise<ThreadRecord>;
  readonly markThreadWaitingError: (
    threadID: string,
    waitingReason: string,
    subtitle: string,
    onlyIfStatus?: ThreadStatus,
  ) => Promise<ThreadRecord | undefined>;
  readonly fetchPrInfo: (repoDir: string, prRef: string) => Promise<ThreadPrInfo | undefined>;
  readonly setupFirstTurnEnabled: boolean;
}

export function createProjectRuntime(deps: ProjectRuntimeDeps) {
  const { ctx, store, nowMs, state } = deps;

  const createProject = async (input: {
    name: string;
    goal?: string;
    directory?: string;
    instructions?: string;
    pinned?: boolean;
    icon?: string;
    color?: string;
  }) => {
    const directory = input.directory?.trim() || ctx.location.directory;
    const icon = normalizeOptionalText(input.icon);
    const color = normalizeOptionalText(input.color);
    const coordinator = await ctx.session.create({
      title: input.name.trim(),
      agent: "project-coordinator",
      ...projectLocation({ directory }),
      metadata: { source: "opencode-projects", role: "coordinator" },
    });
    const now = nowMs();
    const project: ProjectRecord = {
      id: makeId("proj"),
      name: input.name.trim(),
      goal: input.goal?.trim() ?? "",
      directory,
      coordinatorSessionID: coordinator.id,
      instructions: input.instructions?.trim() ?? "",
      pinned: input.pinned ?? true,
      paused: false,
      ...(icon !== undefined ? { icon } : {}),
      ...(color !== undefined ? { color } : {}),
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
    await deps.syncCoordinatorContext(project.id);
    await deps.emitChange(project.id, "project_created");
    if (deps.setupFirstTurnEnabled && (await isGitRepository(directory))) {
      const text = `First turn on the newly created project "${project.name}".

Explore this repository (README, package manifest, CI config, tests, and existing scripts) with a single \`fast\` tier thread: call \`project_spawn_thread\` with a read-only exploration brief and \`{ tier: "fast", isolate: false }\`. Do NOT modify files during this exploration.

When the exploration reports back, summarize it to me and call \`project_propose_setup\` with concrete, actionable configuration recommendations — for example a verification command, a thread start mode ("auto" or "propose"), maxConcurrentThreads, autoFixCi, autoEscalateTier, allowCrossProjectMessaging, or additional project instructions. I will review and apply them from the "Recomendaciones de configuración" panel.`;
      try {
        await ctx.session.synthetic({
          sessionID: project.coordinatorSessionID,
          description: "Recomendaciones de configuración inicial",
          text,
          delivery: "queue",
          resume: false,
        });
      } catch {
        /* Synthetic first-turn notice is best-effort. */
      }
    }
    const threads: ThreadRecord[] = [];
    return { project, threads };
  };

  const buildWorkspaceOverview = async (): Promise<WorkspaceOverview> => {
    const [allProjects, allThreads] = await Promise.all([
      store.listSummaries(),
      store.listAllThreads(),
    ]);
    const projects = allProjects.filter((project) => project.archived !== true);
    const projectNameById = new Map<string, string>(projects.map((p) => [p.id, p.name]));
    let totalWorking = 0;
    let totalWaiting = 0;
    let totalReview = 0;
    let totalQueued = 0;
    let totalSnoozed = 0;
    const attentionThreads: AttentionThreadItem[] = [];

    for (const thread of allThreads) {
      const projectName = projectNameById.get(thread.projectID);
      if (projectName === undefined) continue;
      if (thread.status === "working") totalWorking += 1;
      else if (thread.status === "waiting_on_you") totalWaiting += 1;
      else if (thread.status === "ready_for_review") totalReview += 1;
      else if (thread.status === "queued") totalQueued += 1;
      else if (thread.status === "snoozed") totalSnoozed += 1;
      if (
        thread.status === "waiting_on_you" ||
        thread.status === "ready_for_review" ||
        (thread.collisions?.length ?? 0) > 0
      ) {
        attentionThreads.push({
          projectID: thread.projectID,
          projectName,
          thread: { ...thread },
        });
      }
    }
    const priority = (s: ThreadStatus): number =>
      s === "waiting_on_you" ? 0 : s === "ready_for_review" ? 1 : 2;
    attentionThreads.sort(
      (a, b) =>
        priority(a.thread.status) - priority(b.thread.status) || b.thread.updatedAt - a.thread.updatedAt,
    );
    return {
      totalProjects: projects.length,
      totalWorking,
      totalWaiting,
      totalReview,
      totalQueued,
      totalSnoozed,
      projects: projects.map((item) => ({ ...item })),
      attentionThreads,
    };
  };

  const listProjectAutomations = async (
    project: ProjectRecord,
  ): Promise<{ automations: ProjectAutomationInfo[]; supported: boolean }> => {
    const automationApi = ctx.experimental?.automation;
    if (!automationApi) return { automations: [], supported: false };
    if (project.archived === true) return { automations: [], supported: true };
    try {
      const all = await automationApi.list({ directory: project.directory });
      return {
        automations: all
          .filter((item) => belongsToProject(item, project))
          .map((item) => ({ ...toProjectAutomationInfo(item, project.id) })),
        supported: true,
      };
    } catch {
      return { automations: [], supported: false };
    }
  };

  const createProjectAutomation = async (input: {
    project: ProjectRecord;
    name: string;
    prompt: string;
    schedule: string;
  }): Promise<ProjectAutomationInfo> => {
    const automationApi = ctx.experimental?.automation;
    if (!automationApi) throw new Error("Automations are not available in this host.");
    if (input.project.archived === true) {
      throw new Error("Automations are suspended while the project is archived.");
    }
    const created = await automationApi.create({
      sessionID: input.project.coordinatorSessionID,
      directory: input.project.directory,
      name: input.name.trim(),
      trigger: parseAutomationTrigger(input.schedule),
      action: {
        type: "prompt",
        prompt: input.prompt.trim(),
        to: { session: input.project.coordinatorSessionID },
      },
      state: { source: "opencode-projects", projectID: input.project.id },
    });
    await deps.emitChange(input.project.id, "automation_created");
    return toProjectAutomationInfo(created, input.project.id);
  };

  const refreshProjectPrStatus = async (
    projectID: string,
    threadID?: string,
  ): Promise<{ updated: number; threads: ThreadRecord[] } | undefined> => {
    const project = await store.getProject(projectID);
    if (!project || project.archived === true) return undefined;
    const targets = (await store.listThreads(project.id)).filter(
      (t) =>
        (!threadID || t.id === threadID) &&
        t.status !== "resolved" &&
        Boolean(t.prUrl?.trim() || t.prNumber !== undefined),
    );
    if (targets.length === 0) return { updated: 0, threads: [] };

    const updatedThreads: ThreadRecord[] = [];
    const notifications: Array<{ thread: ThreadRecord; headline: string }> = [];

    for (const thread of targets) {
      const prRef = thread.prUrl?.trim() || (thread.prNumber !== undefined ? String(thread.prNumber) : undefined);
      if (!prRef) continue;
      const prInfo = await deps.fetchPrInfo(thread.worktreeDirectory ?? thread.directory, prRef);
      if (!prInfo) continue;

      const prevState = thread.prInfo?.state;
      const prevCheckStatus = thread.prInfo?.checkStatus;
      const prevStatus = thread.status;
      const shouldAutoFixCi =
        project.autoFixCi === true &&
        prInfo.state === "OPEN" &&
        prInfo.checkStatus === "failing" &&
        prInfo.headSha !== undefined &&
        prInfo.headSha !== thread.lastCiAutoFixSha &&
        (thread.ciAutoFixAttempts ?? 0) < 2;

      const updated = await store.mutateThread(thread.id, (current) => {
        const transition = deriveThreadTransitionFromPr(current.status, prInfo, current.prNumber);
        const nextStatus = shouldAutoFixCi ? "working" : (transition.nextStatus ?? current.status);
        const nextSubtitle = shouldAutoFixCi
          ? "Auto-fix de CI en curso"
          : (transition.subtitle ?? current.subtitle);
        const nextWaitingReason = shouldAutoFixCi
          ? undefined
          : transition.nextStatus !== undefined
            ? transition.waitingReason
            : current.waitingReason;
        const nextAttempts = shouldAutoFixCi
          ? (current.ciAutoFixAttempts ?? 0) + 1
          : current.ciAutoFixAttempts;
        const nextSha = shouldAutoFixCi ? prInfo.headSha : current.lastCiAutoFixSha;
        const changed =
          nextStatus !== current.status ||
          nextSubtitle !== current.subtitle ||
          nextWaitingReason !== current.waitingReason ||
          nextAttempts !== current.ciAutoFixAttempts ||
          nextSha !== current.lastCiAutoFixSha ||
          current.prInfo?.state !== prInfo.state ||
          current.prInfo?.checkStatus !== prInfo.checkStatus ||
          current.prInfo?.reviewDecision !== prInfo.reviewDecision ||
          current.prInfo?.mergeQueue !== prInfo.mergeQueue ||
          current.prInfo?.title !== prInfo.title ||
          current.prInfo?.headSha !== prInfo.headSha;
        return {
          ...current,
          status: nextStatus,
          subtitle: nextSubtitle,
          waitingReason: nextWaitingReason,
          ciAutoFixAttempts: nextAttempts,
          lastCiAutoFixSha: nextSha,
          prInfo,
          updatedAt: changed ? nowMs() : current.updatedAt,
        };
      });
      if (!updated) continue;

      let finalThread = updated;
      if (shouldAutoFixCi) {
        const prLabel =
          finalThread.prNumber !== undefined && Number.isFinite(finalThread.prNumber)
            ? `PR #${finalThread.prNumber}`
            : "PR";
        const checksList =
          prInfo.failingChecks && prInfo.failingChecks.length > 0
            ? prInfo.failingChecks.map((name) => `- ${name}`).join("\n")
            : "- (sin nombres de checks disponibles; revisa `gh pr checks`)";
        const fixPrompt = `Los checks de CI están fallando en ${prLabel}${prInfo.headSha ? ` (commit ${prInfo.headSha.slice(0, 7)})` : ""}:\n${checksList}\n\nInvestiga los fallos, corrige el código o los tests y haz push a la rama.`;
        try {
          state.markTurnStarted(finalThread.id);
          finalThread = await deps.promptWithSessionRecovery(finalThread, fixPrompt, project);
        } catch {
          const reverted = await deps.markThreadWaitingError(
            finalThread.id,
            `CI fallando en ${prLabel}`,
            "CI fallando",
          );
          if (reverted) finalThread = reverted;
        }
      }

      updatedThreads.push(finalThread);
      if (finalThread.status === "resolved") {
        await deps.clearCollisionsWithThread(project.id, [finalThread.id]);
      }

      const transition = deriveThreadTransitionFromPr(prevStatus, prInfo, finalThread.prNumber);
      const becameMerged =
        prInfo.state === "MERGED" && prevState !== "MERGED" && prevStatus !== "resolved";
      const becameFailing =
        prInfo.state === "OPEN" && prInfo.checkStatus === "failing" && prevCheckStatus !== "failing";
      if (
        (becameMerged || (becameFailing && finalThread.status === "waiting_on_you")) &&
        transition.notifyHeadline
      ) {
        notifications.push({ thread: finalThread, headline: transition.notifyHeadline });
      }
    }

    if (updatedThreads.length > 0) {
      await deps.syncCoordinatorContext(project.id);
      const singleThread = updatedThreads.length === 1 ? updatedThreads[0] : undefined;
      await deps.emitChange(project.id, "pr_status_refreshed", singleThread?.id, singleThread);
      for (const notice of notifications) {
        await deps.notifyCoordinator(project, notice.thread, notice.headline);
      }
      await deps.drainProjectQueue(project.id);
    }
    return { updated: updatedThreads.length, threads: updatedThreads.map((item) => ({ ...item })) };
  };

  return {
    createProject,
    buildWorkspaceOverview,
    listProjectAutomations,
    createProjectAutomation,
    refreshProjectPrStatus,
  };
}

export type ProjectRuntime = ReturnType<typeof createProjectRuntime>;
