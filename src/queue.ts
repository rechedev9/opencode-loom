import path from "node:path";
import type {
  ArtifactRecord,
  ModelTier,
  ProjectRecord,
  ThreadRecord,
  ThreadStatus,
} from "./types.ts";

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
    const win = isWindowsPath(base);
    const resolved = win
      ? path.win32.resolve(base, trimmed)
      : path.posix.resolve(base, trimmed.replace(/\\/g, "/"));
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

function countQueuedDependents(threads: readonly ThreadRecord[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const thread of threads) {
    if (thread.status !== "queued" || !thread.dependsOn || thread.dependsOn.length === 0) {
      continue;
    }
    const seen = new Set<string>();
    for (const depID of thread.dependsOn) {
      if (!depID || depID === thread.id || seen.has(depID)) continue;
      seen.add(depID);
      counts.set(depID, (counts.get(depID) ?? 0) + 1);
    }
  }
  return counts;
}

export function pickRunnableQueuedThreads(
  project: ProjectRecord,
  threads: readonly ThreadRecord[],
  now: number = Date.now(),
): ThreadRecord[] {
  if (project.paused) {
    return [];
  }

  const workingCount = threads.filter((thread) => {
    if (thread.status !== "working") return false;
    const isRateLimited =
      thread.rateLimitedUntil !== undefined &&
      Number.isFinite(thread.rateLimitedUntil) &&
      thread.rateLimitedUntil > now;
    return !isRateLimited;
  }).length;
  const maxConcurrent =
    project.maxConcurrentThreads !== undefined &&
    Number.isFinite(project.maxConcurrentThreads) &&
    project.maxConcurrentThreads >= 1
      ? Math.floor(project.maxConcurrentThreads)
      : undefined;

  const availableSlots =
    maxConcurrent === undefined ? Infinity : Math.max(0, maxConcurrent - workingCount);
  if (availableSlots === 0) {
    return [];
  }

  const fanOut = countQueuedDependents(threads);
  const queued = threads
    .filter((thread) => thread.status === "queued")
    .sort((a, b) => {
      const fanDiff = (fanOut.get(b.id) ?? 0) - (fanOut.get(a.id) ?? 0);
      if (fanDiff !== 0) return fanDiff;
      return a.createdAt - b.createdAt;
    });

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

export function buildFanInContext(
  thread: ThreadRecord,
  allThreads: readonly ThreadRecord[],
  artifacts: readonly ArtifactRecord[],
): string {
  if (!thread.dependsOn || thread.dependsOn.length === 0) {
    return "";
  }

  const byId = new Map<string, ThreadRecord>();
  for (const item of allThreads) {
    byId.set(item.id, item);
  }

  const sections: string[] = [];
  const seen = new Set<string>();
  for (const depID of thread.dependsOn) {
    if (!depID || depID === thread.id || seen.has(depID)) continue;
    seen.add(depID);
    const dep = byId.get(depID);
    if (!dep) continue;

    const depDetails: string[] = [];
    if (dep.branch?.trim()) {
      depDetails.push(`  - Rama: \`${dep.branch.trim()}\``);
    }
    if (dep.prUrl?.trim()) {
      const prMeta = dep.prInfo ? ` (${dep.prInfo.state}, CI: ${dep.prInfo.checkStatus})` : "";
      depDetails.push(`  - PR: ${dep.prUrl.trim()}${prMeta}`);
    }
    if (dep.lastReportedSummary?.trim()) {
      depDetails.push(`  - Resumen: ${dep.lastReportedSummary.trim()}`);
    }
    if (dep.sessionID) {
      const depArtifacts = artifacts.filter((art) => art.threadSessionID === dep.sessionID);
      for (const art of depArtifacts) {
        const summary = art.summary.trim() ? ` — ${art.summary.trim()}` : "";
        depDetails.push(`  - Artefacto: **${art.title}** (\`${art.path}\`)${summary}`);
      }
    }
    if (depDetails.length === 0) continue;
    sections.push([`- **${dep.title}** (\`${dep.id}\`, estado: ${dep.status})`, ...depDetails].join("\n"));
  }

  if (sections.length === 0) {
    return "";
  }

  return ["## Contexto de hilos previos (Fan-in)", ...sections].join("\n");
}

export function nextEscalationTier(tier?: ModelTier): ModelTier | undefined {
  switch (tier) {
    case "fast":
      return "standard";
    case "standard":
      return "heavy";
    case "heavy":
    default:
      return undefined;
  }
}

export function findFileCollision(
  targetThread: ThreadRecord,
  normalizedFilePath: string,
  siblingThreads: readonly ThreadRecord[],
): ThreadRecord | undefined {
  const targetEffectiveDir = normalizeAnyPath(
    targetThread.worktreeDirectory?.trim() || targetThread.directory,
  );
  const targetFile = normalizeRepoFilePath(normalizedFilePath, targetEffectiveDir);
  if (!targetEffectiveDir || !targetFile) {
    return undefined;
  }

  for (const other of siblingThreads) {
    if (other.id === targetThread.id) continue;
    if (other.status !== "working") continue;
    const otherEffectiveDir = normalizeAnyPath(
      other.worktreeDirectory?.trim() || other.directory,
    );
    if (otherEffectiveDir !== targetEffectiveDir) continue;
    const touched = other.touchedFiles ?? [];
    if (
      touched.some(
        (entry) => normalizeRepoFilePath(entry, otherEffectiveDir) === targetFile,
      )
    ) {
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
