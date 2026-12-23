import path from "node:path";
import type { ProjectRecord, ThreadRecord, ThreadStatus } from "./types.ts";

const SATISFIED_DEPENDENCY_STATUSES = new Set<ThreadStatus>([
  "idle",
  "ready_for_review",
  "resolved",
]);

function isWindowsPath(value: string): boolean {
  return /^[a-zA-Z]:[\\/]/.test(value) || value.includes("\\");
}

function normalizeAnyPath(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (!trimmed) return "";
  const win = isWindowsPath(trimmed);
  const pathMod = win ? path.win32 : path.posix;
  let normalized = pathMod.normalize(trimmed).replace(/\\/g, "/");
  if (normalized.length > 1 && !/^[a-zA-Z]:\/$/.test(normalized)) {
    normalized = normalized.replace(/\/+$/, "");
  }
  return win ? normalized.toLowerCase() : normalized;
}

export function normalizeRepoFilePath(filePath: string, baseDir?: string): string {
  const trimmed = filePath.trim();
  if (!trimmed) return "";
  const isAbsolute =
    trimmed.startsWith("/") || /^[a-zA-Z]:[\\/]/.test(trimmed) || trimmed.startsWith("\\\\");
  if (!isAbsolute && baseDir && baseDir.trim()) {
    const base = baseDir.trim();
    const win = isWindowsPath(base) || isWindowsPath(trimmed);
    const resolved = win ? path.win32.resolve(base, trimmed) : path.posix.resolve(base, trimmed);
    return normalizeAnyPath(resolved);
  }
  return normalizeAnyPath(trimmed);
}

export function areDependenciesSatisfied(
  thread: Pick<ThreadRecord, "id" | "dependsOn">,
  allThreads: readonly ThreadRecord[],
): boolean {
  if (!thread.dependsOn || thread.dependsOn.length === 0) {
    return true;
  }
  const byId = new Map<string, ThreadRecord>();
  for (const item of allThreads) {
    byId.set(item.id, item);
  }
  for (const depID of thread.dependsOn) {
    if (!depID || depID === thread.id) continue;
    const dependency = byId.get(depID);
    if (!dependency) continue;
    if (!SATISFIED_DEPENDENCY_STATUSES.has(dependency.status)) {
      return false;
    }
  }
  return true;
}

export function pickRunnableQueuedThreads(
  project: ProjectRecord,
  threads: readonly ThreadRecord[],
): ThreadRecord[] {
  const workingCount = threads.filter((thread) => thread.status === "working").length;
  const maxConcurrent =
    project.maxConcurrentThreads !== undefined &&
    Number.isFinite(project.maxConcurrentThreads) &&
    project.maxConcurrentThreads > 0
      ? Math.floor(project.maxConcurrentThreads)
      : undefined;

  const availableSlots =
    maxConcurrent === undefined ? Infinity : Math.max(0, maxConcurrent - workingCount);
  if (availableSlots === 0) {
    return [];
  }

  const queued = threads
    .filter((thread) => thread.status === "queued")
    .sort((a, b) => a.createdAt - b.createdAt);

  const runnable: ThreadRecord[] = [];
  for (const thread of queued) {
    if (!areDependenciesSatisfied(thread, threads)) continue;
    runnable.push(thread);
    if (runnable.length >= availableSlots) {
      break;
    }
  }
  return runnable;
}

export function findFileCollision(
  targetThread: ThreadRecord,
  normalizedFilePath: string,
  siblingThreads: readonly ThreadRecord[],
): ThreadRecord | undefined {
  const targetEffectiveDir = normalizeAnyPath(
    targetThread.worktreeDirectory ?? targetThread.directory,
  );
  const targetFile = normalizeAnyPath(normalizedFilePath);
  if (!targetEffectiveDir || !targetFile) {
    return undefined;
  }

  for (const other of siblingThreads) {
    if (other.id === targetThread.id) continue;
    if (other.status !== "working") continue;
    const otherEffectiveDir = normalizeAnyPath(other.worktreeDirectory ?? other.directory);
    if (otherEffectiveDir !== targetEffectiveDir) continue;
    const touched = other.touchedFiles ?? [];
    if (touched.some((entry) => normalizeAnyPath(entry) === targetFile)) {
      return other;
    }
  }
  return undefined;
}

export function isSnoozeExpired(
  thread: Pick<ThreadRecord, "status" | "snoozedUntil">,
  now: number = Date.now(),
): boolean {
  return (
    thread.status === "snoozed" &&
    thread.snoozedUntil !== undefined &&
    Number.isFinite(thread.snoozedUntil) &&
    thread.snoozedUntil <= now
  );
}
