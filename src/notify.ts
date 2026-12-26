import { NotifyCooldownGuard, redactSensitiveText } from "./security.ts";
import { ThreadNotificationBatcher, type QueuedThreadNotification } from "./server-usage.ts";
import type { ProjectStore } from "./store.ts";
import type { ThreadRuntimeState } from "./thread-runtime.ts";
import type { ProjectRecord, ThreadRecord } from "./types.ts";
import type { ProjectsPluginContext } from "./index.ts";

const URGENT_NOTIFICATION_PATTERN = /colisi|error|fall|failed|excepci|bloque|⚠/i;
const COLLISION_OTHER_THREAD_PATTERN = /colisi[oó]n[^()]*\((thr_[A-Za-z0-9_]+)\)/i;

export interface CoordinatorNotifierDeps {
  readonly ctx: ProjectsPluginContext;
  readonly store: ProjectStore;
  readonly nowMs: () => number;
  readonly state: ThreadRuntimeState;
  readonly notificationBatchWindowMs: number;
}

export function createCoordinatorNotifier(deps: CoordinatorNotifierDeps) {
  const { ctx, store, nowMs, state } = deps;
  const notifyCooldownGuard = new NotifyCooldownGuard();

  const isLiveThread = async (threadID: string): Promise<ThreadRecord | undefined> => {
    const fresh = await store.getThread(threadID);
    if (!fresh || fresh.status === "resolved") return undefined;
    return fresh;
  };

  const relatedThreadIDFor = (
    headline: string,
    explicitOtherThreadID: string | undefined,
  ): string | undefined => {
    if (explicitOtherThreadID) return explicitOtherThreadID;
    const match = headline.match(COLLISION_OTHER_THREAD_PATTERN);
    return match ? match[1] : undefined;
  };

  const isDeliverable = async (
    threadID: string,
    headline: string,
    explicitOtherThreadID?: string,
  ): Promise<boolean> => {
    const fresh = await isLiveThread(threadID);
    if (!fresh) return false;
    const relatedThreadID = relatedThreadIDFor(headline, explicitOtherThreadID);
    if (relatedThreadID) {
      const other = await store.getThread(relatedThreadID);
      if (!other || other.status === "resolved") return false;
    }
    return true;
  };

  const notificationBatcher =
    deps.notificationBatchWindowMs > 0
      ? new ThreadNotificationBatcher({
          windowMs: deps.notificationBatchWindowMs,
          now: nowMs,
          shouldDeliver: (item: QueuedThreadNotification) =>
            isDeliverable(item.threadID, item.headline, item.otherThreadID),
          onFlush: async (batch) => {
            const single = batch.items.length === 1 ? batch.items[0] : undefined;
            try {
              await ctx.session.synthetic({
                sessionID: batch.coordinatorSessionID,
                description: batch.description,
                text: batch.text,
                metadata: {
                  source: "opencode-projects",
                  kind: "thread_report",
                  projectID: batch.projectID,
                  ...(single !== undefined
                    ? { threadID: single.threadID, status: single.status }
                    : {}),
                  threadIDs: batch.items.map((item) => item.threadID),
                  batchSize: batch.items.length,
                },
                delivery: "queue",
                resume: true,
              });
            } catch {
              /* Ignore coordinator notification failures. */
            }
          },
        })
      : undefined;

  const markThreadNotified = async (threadID: string): Promise<void> => {
    const notifiedAt = nowMs();
    state.markNotifiedInCurrentTurn(threadID);
    await store.mutateThread(threadID, (current) => ({ ...current, lastNotifiedAt: notifiedAt }));
  };

  const isImmediateNotification = (thread: ThreadRecord, headline: string): boolean =>
    thread.status === "waiting_on_you" || URGENT_NOTIFICATION_PATTERN.test(headline);

  const notifyCoordinator = async (
    project: ProjectRecord,
    thread: ThreadRecord,
    headline: string,
    details?: string,
    notifyOptions?: { deduplicate?: boolean; otherThreadID?: string },
  ): Promise<boolean> => {
    if (project.paused || project.archived === true) return false;
    const freshThread = await isLiveThread(thread.id);
    if (!freshThread) return false;
    if (!(await isDeliverable(freshThread.id, headline, notifyOptions?.otherThreadID))) return false;
    if (notifyOptions?.deduplicate && state.wasNotifiedInCurrentTurn(freshThread)) return false;
    if (!notifyCooldownGuard.checkAndRecord(freshThread.id, freshThread.status, nowMs()).allowed) {
      return false;
    }

    if (notificationBatcher !== undefined && !isImmediateNotification(freshThread, headline)) {
      const relatedThreadID = relatedThreadIDFor(headline, notifyOptions?.otherThreadID);
      notificationBatcher.enqueue({
        projectID: project.id,
        coordinatorSessionID: project.coordinatorSessionID,
        threadID: freshThread.id,
        threadTitle: freshThread.title,
        status: freshThread.status,
        headline,
        ...(details !== undefined ? { details } : {}),
        ...(freshThread.branch ? { branch: freshThread.branch } : {}),
        ...(freshThread.prUrl ? { prUrl: freshThread.prUrl } : {}),
        ...(relatedThreadID !== undefined ? { otherThreadID: relatedThreadID } : {}),
      });
      await markThreadNotified(freshThread.id);
      return true;
    }

    const lines = [
      `↩ Thread update: "${freshThread.title}" (${freshThread.id})`,
      `Status: ${freshThread.status}`,
      redactSensitiveText(headline),
    ];
    if (freshThread.branch) lines.push(`Branch: ${freshThread.branch}`);
    if (freshThread.prUrl) lines.push(`PR: ${freshThread.prUrl}`);
    if (details !== undefined) lines.push("", redactSensitiveText(details));

    try {
      await ctx.session.synthetic({
        sessionID: project.coordinatorSessionID,
        description: `↩ ${freshThread.title}`,
        text: lines.join("\n"),
        metadata: {
          source: "opencode-projects",
          kind: "thread_report",
          projectID: project.id,
          threadID: freshThread.id,
          threadSessionID: freshThread.sessionID,
          status: freshThread.status,
        },
        delivery: "queue",
        resume: true,
      });
      await markThreadNotified(freshThread.id);
      return true;
    } catch {
      return false;
    }
  };

  const clearThread = (threadID: string): void => {
    notifyCooldownGuard.clear(threadID);
  };

  const dispose = async (): Promise<void> => {
    if (notificationBatcher !== undefined) await notificationBatcher.dispose();
  };

  return { notifyCoordinator, clearThread, dispose };
}

export type CoordinatorNotifier = ReturnType<typeof createCoordinatorNotifier>;
