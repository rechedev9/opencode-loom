import type { ProjectNotificationSetting, ProjectRecord, ThreadRecord } from "./types.ts";

export const DEFAULT_PROJECT_NOTIFICATIONS: ProjectNotificationSetting = "important";

export type ProjectNotificationKind = "needs_attention" | "coordinator" | "turn_finished";

export const RATE_LIMIT_WAITING_REASON = "Límite de uso alcanzado";

export function parseProjectNotificationSetting(
  value: string | undefined,
): ProjectNotificationSetting | undefined {
  switch (value?.trim()) {
    case "all":
      return "all";
    case "important":
      return "important";
    case "off":
      return "off";
    default:
      return undefined;
  }
}

export function resolveProjectNotificationSetting(
  value: ProjectNotificationSetting | undefined,
): ProjectNotificationSetting {
  return value ?? DEFAULT_PROJECT_NOTIFICATIONS;
}

export function shouldNotifyForProject(
  setting: ProjectNotificationSetting | undefined,
  kind: ProjectNotificationKind,
): boolean {
  const level = resolveProjectNotificationSetting(setting);
  if (level === "off") return false;
  if (level === "all") return true;
  return kind !== "turn_finished";
}

export function isAutoContinueAfterLimitEnabled(
  project: Pick<ProjectRecord, "autoContinueAfterLimit">,
): boolean {
  return project.autoContinueAfterLimit !== false;
}

export function buildArchivedWorkingThreadPatch(
  thread: ThreadRecord,
  now: number,
): ThreadRecord | undefined {
  if (thread.status !== "working") return undefined;
  return {
    ...thread,
    status: "resolved",
    subtitle: "Archivado",
    waitingReason: undefined,
    rateLimitedUntil: undefined,
    snoozedUntil: undefined,
    snoozeNote: undefined,
    updatedAt: now,
  };
}

export function buildRateLimitWaitingPatch(
  thread: ThreadRecord,
  now: number,
  rateLimitedUntil: number,
): ThreadRecord | undefined {
  if (thread.status !== "working") return undefined;
  return {
    ...thread,
    status: "waiting_on_you",
    waitingReason: RATE_LIMIT_WAITING_REASON,
    subtitle: RATE_LIMIT_WAITING_REASON,
    rateLimitedUntil,
    updatedAt: now,
  };
}
