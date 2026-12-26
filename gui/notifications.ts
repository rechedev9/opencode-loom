import type { ProjectNotificationSetting } from "./types";

export function normalizeNotificationSetting(
  value: ProjectNotificationSetting | undefined,
): ProjectNotificationSetting {
  if (value === "all" || value === "important" || value === "off") return value;
  return "important";
}

export function shouldNotifyThreadTransition(
  setting: ProjectNotificationSetting | undefined,
  becameWaiting: boolean,
  finishedAfterWorking: boolean,
): boolean {
  const level = normalizeNotificationSetting(setting);
  if (level === "off") return false;
  if (!becameWaiting && !finishedAfterWorking) return false;
  if (finishedAfterWorking && !becameWaiting && level !== "all") return false;
  return true;
}

export function shouldCountWaitingBadge(
  setting: ProjectNotificationSetting | undefined,
  archived?: boolean,
): boolean {
  return archived !== true && normalizeNotificationSetting(setting) !== "off";
}
