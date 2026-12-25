import { findNextConfiguredEscalationTier, formatModelRefValue } from "./plugin-helpers.ts";
import {
  DEFAULT_VERIFY_TIMEOUT_MS,
  extractSessionID,
  isSameDir,
  runVerifyCommand,
} from "./server-helpers.ts";
import { extractSessionTokenUsage } from "./server-timeline.ts";
import type { ProjectStore } from "./store.ts";
import type { ThreadRuntimeState } from "./thread-runtime.ts";
import type { ProjectRecord, ThreadRecord, ThreadStatus, TokenCostSummary } from "./types.ts";
import type { ProjectsPluginContext } from "./index.ts";

export interface EventHandlerDeps {
  readonly ctx: ProjectsPluginContext;
  readonly store: ProjectStore;
  readonly nowMs: () => number;
  readonly state: ThreadRuntimeState;
  readonly locationDirectory: string;
  readonly emitChange: (
    projectID: string,
    reason: string,
    threadID?: string,
    threadPatch?: ThreadRecord | Record<string, unknown>,
  ) => Promise<void>;
  readonly syncCoordinatorContext: (projectID: string) => Promise<void>;
  readonly syncWorkerContext: (project: ProjectRecord, thread: ThreadRecord) => Promise<void>;
  readonly notifyCoordinator: (
    project: ProjectRecord,
    thread: ThreadRecord,
    headline: string,
    details?: string,
    notifyOptions?: { deduplicate?: boolean; otherThreadID?: string },
  ) => Promise<boolean>;
  readonly afterThreadStopped: (
    thread: ThreadRecord,
    reason: string,
    notify?: {
      readonly project: ProjectRecord | undefined;
      readonly headline: string;
      readonly details?: string;
      readonly deduplicate?: boolean;
    },
  ) => Promise<void>;
  readonly promptWithSessionRecovery: (
    thread: ThreadRecord,
    text: string,
    project?: ProjectRecord,
  ) => Promise<ThreadRecord>;
}

function summarizeContextUsage(
  contextMessages: Awaited<ReturnType<ProjectsPluginContext["session"]["context"]>>,
): TokenCostSummary {
  const usage = extractSessionTokenUsage(contextMessages);
  return {
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    costUsd: usage.costUsd,
  };
}

export function createEventHandler(deps: EventHandlerDeps) {
  const { ctx, store, nowMs, state } = deps;
  const verifyInFlight = new Set<string>();

  return async (event: { readonly type: string }): Promise<void> => {
    const sessionID = extractSessionID(event);
    if (!sessionID) return;
    const located = await store.findThreadBySession(sessionID);
    if (!located || !isSameDir(deps.locationDirectory, located.worktreeDirectory ?? located.directory)) {
      return;
    }
    const found = await store.getThread(located.id);
    if (!found || found.status === "resolved") return;

    if (event.type === "session.execution.started") {
      const now = nowMs();
      state.markTurnStarted(found.id, now);
      const updated = await store.mutateThread(found.id, (current) =>
        current.status === "working" && current.rateLimitedUntil === undefined
          ? undefined
          : { ...current, status: "working", waitingReason: undefined, rateLimitedUntil: undefined, updatedAt: now },
      );
      if (updated) await deps.emitChange(updated.projectID, "thread_started", updated.id, updated);
      return;
    }

    if (event.type === "permission.asked" || event.type === "form.created") {
      const reason =
        event.type === "permission.asked"
          ? "Esperando aprobación de permiso"
          : "Esperando tu respuesta a una pregunta";
      const updated = await store.mutateThread(found.id, (current) => ({
        ...current,
        status: "waiting_on_you",
        waitingReason: reason,
        subtitle: reason,
        updatedAt: nowMs(),
      }));
      if (!updated) return;
      await deps.syncCoordinatorContext(updated.projectID);
      await deps.emitChange(updated.projectID, "thread_waiting", updated.id, updated);
      const project = await store.getProject(updated.projectID);
      if (project) await deps.notifyCoordinator(project, updated, reason);
      return;
    }

    if (event.type === "permission.replied" || event.type === "form.replied" || event.type === "form.cancelled") {
      const now = nowMs();
      const updated = await store.mutateThread(found.id, (current) =>
        current.status !== "waiting_on_you"
          ? undefined
          : { ...current, status: "working", waitingReason: undefined, subtitle: "Continuando trabajo", updatedAt: now },
      );
      if (updated) {
        state.markTurnStarted(updated.id, now);
        await deps.emitChange(updated.projectID, "thread_resumed", updated.id, updated);
      }
      return;
    }

    if (event.type === "session.execution.failed") {
      const freshFailed = await store.getThread(found.id);
      if (!freshFailed || freshFailed.status === "resolved" || freshFailed.status === "queued" || freshFailed.status === "snoozed") {
        return;
      }
      const project = await store.getProject(freshFailed.projectID);
      const nextConfig =
        project &&
        !project.paused &&
        project.autoEscalateTier !== false &&
        (freshFailed.escalationCount ?? 0) < 2
          ? findNextConfiguredEscalationTier(project, freshFailed.tier)
          : undefined;

      if (project && nextConfig !== undefined) {
        const canonicalModel = formatModelRefValue(nextConfig.model);
        try {
          await ctx.session.switchModel({ sessionID: freshFailed.sessionID, model: nextConfig.model });
          const now = nowMs();
          const escalated = await store.mutateThread(freshFailed.id, (current) =>
            current.status === "resolved" ||
            current.status === "queued" ||
            current.status === "snoozed" ||
            (current.escalationCount ?? 0) >= 2 ||
            current.tier !== freshFailed.tier
              ? undefined
              : {
                  ...current,
                  status: "working",
                  tier: nextConfig.tier,
                  model: canonicalModel ?? current.model,
                  escalationCount: (current.escalationCount ?? 0) + 1,
                  subtitle: `Escalado a tier ${nextConfig.tier}`,
                  waitingReason: undefined,
                  rateLimitedUntil: undefined,
                  updatedAt: now,
                },
          );
          if (escalated) {
            state.markTurnStarted(escalated.id, now);
            await deps.syncWorkerContext(project, escalated);
            await deps.syncCoordinatorContext(project.id);
            await deps.emitChange(project.id, "thread_escalated", escalated.id, escalated);
            await ctx.session.prompt({
              sessionID: escalated.sessionID,
              text: `La ejecución anterior falló y el hilo ha sido escalado automáticamente al tier "${nextConfig.tier}" (${canonicalModel ?? nextConfig.tier}). Reintenta completar el objetivo:\n\n${escalated.goal}`,
            });
            return;
          }
        } catch {
          /* Fall through to mark thread failed. */
        }
      }

      const updated = await store.mutateThread(freshFailed.id, (current) =>
        current.status === "resolved" || current.status === "queued" || current.status === "snoozed"
          ? undefined
          : {
              ...current,
              status: "waiting_on_you",
              waitingReason: "La ejecución falló y requiere revisión",
              subtitle: "Error en la ejecución",
              rateLimitedUntil: undefined,
              updatedAt: nowMs(),
            },
      );
      if (updated) {
        await deps.afterThreadStopped(updated, "thread_failed", {
          project,
          headline: "El hilo ha fallado durante su ejecución.",
        });
      }
      return;
    }

    if (event.type === "session.execution.interrupted") {
      const updated = await store.mutateThread(found.id, (current) =>
        current.status !== "working"
          ? undefined
          : { ...current, status: "idle", subtitle: "Interrumpido", rateLimitedUntil: undefined, updatedAt: nowMs() },
      );
      if (updated) await deps.afterThreadStopped(updated, "thread_interrupted");
      return;
    }

    if (event.type === "session.execution.succeeded" || event.type === "session.idle") {
      if (verifyInFlight.has(found.id)) return;
      const freshBeforeVerify = await store.getThread(found.id);
      if (!freshBeforeVerify || freshBeforeVerify.status !== "working") return;

      let latestUsage: TokenCostSummary | undefined;
      try {
        latestUsage = summarizeContextUsage(await ctx.session.context({ sessionID: found.sessionID }));
      } catch {
        /* ignore */
      }

      const project = await store.getProject(freshBeforeVerify.projectID);
      const verifyCommand = project?.verifyCommand?.trim();
      let verificationPassed = false;

      if (project && verifyCommand && (freshBeforeVerify.touchedFiles?.length ?? 0) > 0) {
        verifyInFlight.add(freshBeforeVerify.id);
        try {
          const timeoutMs =
            project.verifyTimeoutMs !== undefined &&
            Number.isFinite(project.verifyTimeoutMs) &&
            project.verifyTimeoutMs > 0
              ? project.verifyTimeoutMs
              : DEFAULT_VERIFY_TIMEOUT_MS;
          const result = await runVerifyCommand(
            verifyCommand,
            freshBeforeVerify.worktreeDirectory ?? freshBeforeVerify.directory,
            timeoutMs,
          );
          if (!result.ok) {
            const latestProject = await store.getProject(project.id);
            const attempts = freshBeforeVerify.verifyAttempts ?? 0;
            let recordedAttempts = attempts;
            if (attempts < 2 && !latestProject?.paused) {
              const now = nowMs();
              const retried = await store.mutateThread(freshBeforeVerify.id, (current) =>
                current.status !== "working"
                  ? undefined
                  : {
                      ...current,
                      status: "working",
                      verifyAttempts: attempts + 1,
                      subtitle: `Verificación fallida (${attempts + 1}/2)`,
                      rateLimitedUntil: undefined,
                      ...(latestUsage ? { usage: latestUsage } : {}),
                      updatedAt: now,
                    },
              );
              if (!retried) return;
              recordedAttempts = retried.verifyAttempts ?? attempts + 1;
              state.markTurnStarted(retried.id, now);
              await deps.emitChange(project.id, "thread_verify_failed", retried.id, retried);
              const retryText = `El comando de verificación \`${verifyCommand}\` falló (intento ${attempts + 1}/2). Corrige los errores antes de finalizar:\n\n\`\`\`\n${result.output}\n\`\`\``;
              try {
                await deps.promptWithSessionRecovery(retried, retryText, latestProject ?? project);
                return;
              } catch {
                /* fall through */
              }
            }
            const reason = `verifyCommand "${verifyCommand}" falló tras ${recordedAttempts} reintentos`;
            const exhausted = await store.mutateThread(freshBeforeVerify.id, (current) =>
              current.status !== "working"
                ? undefined
                : {
                    ...current,
                    status: "waiting_on_you",
                    waitingReason: reason,
                    subtitle: "Verificación fallida",
                    rateLimitedUntil: undefined,
                    ...(latestUsage ? { usage: latestUsage } : {}),
                    updatedAt: nowMs(),
                  },
            );
            if (exhausted) {
              await deps.afterThreadStopped(exhausted, "thread_verify_exhausted", {
                project,
                headline: reason,
                details: result.output,
              });
            }
            return;
          }
          verificationPassed = true;
        } finally {
          verifyInFlight.delete(freshBeforeVerify.id);
        }
      }

      const updated = await store.mutateThread(found.id, (current) => {
        if (current.status !== "working") return undefined;
        const nextStatus: ThreadStatus = current.prUrl ? "ready_for_review" : "idle";
        return {
          ...current,
          status: nextStatus,
          subtitle: nextStatus === "ready_for_review" ? "PR lista para revisar" : "Turno terminado",
          rateLimitedUntil: undefined,
          ...(verificationPassed ? { verifyAttempts: undefined } : {}),
          ...(latestUsage ? { usage: latestUsage } : {}),
          updatedAt: nowMs(),
        };
      });
      if (updated) {
        await deps.afterThreadStopped(updated, "thread_idle", {
          project,
          headline: updated.subtitle,
          details: updated.lastReportedSummary,
          deduplicate: true,
        });
      }
    }
  };
}
