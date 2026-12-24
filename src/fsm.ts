import type { PrCheckStatus, ThreadStatus } from "./types.ts";

export interface DependencyNode {
  readonly id: string;
  readonly dependsOn?: readonly string[];
}

export interface FsmThread extends DependencyNode {
  readonly status: ThreadStatus;
  readonly waitingReason?: string;
  readonly snoozedUntil?: number;
  readonly snoozeNote?: string;
  readonly rateLimitedUntil?: number;
  readonly createdAt: number;
}

export interface FsmState {
  readonly paused: boolean;
  readonly maxConcurrentThreads?: number;
  readonly threads: readonly FsmThread[];
}

export type ThreadEvent =
  | { readonly type: "spawn"; readonly threadID: string; readonly dependsOn?: readonly string[]; readonly rateLimitedUntil?: number }
  | { readonly type: "execution_started"; readonly threadID: string }
  | { readonly type: "execution_succeeded"; readonly threadID: string; readonly hasPr: boolean; readonly verifyRequired: boolean }
  | { readonly type: "execution_failed"; readonly threadID: string; readonly canEscalate: boolean }
  | { readonly type: "permission_asked"; readonly threadID: string; readonly reason: string }
  | { readonly type: "permission_replied"; readonly threadID: string }
  | { readonly type: "rate_limited"; readonly threadID: string; readonly until: number }
  | { readonly type: "snooze"; readonly threadID: string; readonly until: number; readonly note?: string }
  | { readonly type: "unsnooze"; readonly threadID: string }
  | { readonly type: "snooze_expired"; readonly threadID: string }
  | { readonly type: "resolve"; readonly threadID: string }
  | { readonly type: "reopen"; readonly threadID: string }
  | { readonly type: "pause_project" }
  | { readonly type: "resume_project" }
  | {
      readonly type: "pr_updated";
      readonly threadID: string;
      readonly state: "OPEN" | "MERGED" | "CLOSED";
      readonly checkStatus: PrCheckStatus;
      readonly mergeQueue?: boolean;
    };

export type FsmEffect =
  | { readonly type: "start_thread"; readonly threadID: string }
  | { readonly type: "notify_coordinator"; readonly threadID: string; readonly reason: string }
  | { readonly type: "escalate_thread"; readonly threadID: string }
  | { readonly type: "run_verify"; readonly threadID: string };

export interface TransitionResult {
  readonly nextState: FsmState;
  readonly effects: readonly FsmEffect[];
}

interface CleanStatusExtras {
  readonly waitingReason?: string;
  readonly snoozedUntil?: number;
  readonly snoozeNote?: string;
  readonly rateLimitedUntil?: number;
}

const SATISFIED_DEPENDENCY_STATUSES: ReadonlySet<ThreadStatus> = new Set<ThreadStatus>([
  "idle",
  "ready_for_review",
  "resolved",
]);

export function createFsmState(options?: {
  readonly paused?: boolean;
  readonly maxConcurrentThreads?: number;
  readonly threads?: readonly FsmThread[];
}): FsmState {
  const maxConcurrent = normalizeMaxConcurrent(options?.maxConcurrentThreads);
  return {
    paused: options?.paused === true,
    ...(maxConcurrent !== undefined ? { maxConcurrentThreads: maxConcurrent } : {}),
    threads: options?.threads ? [...options.threads] : [],
  };
}

function normalizeMaxConcurrent(value?: number): number | undefined {
  return value !== undefined && Number.isFinite(value) && value >= 1 ? Math.floor(value) : undefined;
}

function sanitizeDependsOn(dependsOn?: readonly string[]): readonly string[] {
  if (!dependsOn || dependsOn.length === 0) return [];
  const seen = new Set<string>();
  const cleaned: string[] = [];
  for (const raw of dependsOn) {
    const id = raw.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    cleaned.push(id);
  }
  return cleaned;
}

function isActivelyRateLimited(thread: FsmThread, now: number): boolean {
  return (
    thread.rateLimitedUntil !== undefined &&
    Number.isFinite(thread.rateLimitedUntil) &&
    thread.rateLimitedUntil > now
  );
}

function countActiveWorking(threads: readonly FsmThread[], now: number): number {
  let count = 0;
  for (const thread of threads) {
    if (thread.status === "working" && !isActivelyRateLimited(thread, now)) count += 1;
  }
  return count;
}

function indexThreads(threads: readonly FsmThread[]): ReadonlyMap<string, FsmThread> {
  const byId = new Map<string, FsmThread>();
  for (const thread of threads) byId.set(thread.id, thread);
  return byId;
}

function areDependenciesSatisfied(
  thread: DependencyNode,
  byId: ReadonlyMap<string, FsmThread>,
): boolean {
  if (!thread.dependsOn || thread.dependsOn.length === 0) return true;
  for (const depID of thread.dependsOn) {
    if (!depID || depID === thread.id) continue;
    const dep = byId.get(depID);
    if (dep && !SATISFIED_DEPENDENCY_STATUSES.has(dep.status)) return false;
  }
  return true;
}

function countQueuedDependents(threads: readonly FsmThread[]): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  for (const thread of threads) {
    if (thread.status !== "queued" || !thread.dependsOn || thread.dependsOn.length === 0) continue;
    const seen = new Set<string>();
    for (const depID of thread.dependsOn) {
      if (!depID || depID === thread.id || seen.has(depID)) continue;
      seen.add(depID);
      counts.set(depID, (counts.get(depID) ?? 0) + 1);
    }
  }
  return counts;
}

function setCleanStatus(
  thread: FsmThread,
  status: ThreadStatus,
  extras?: CleanStatusExtras,
): FsmThread {
  return {
    id: thread.id,
    status,
    createdAt: thread.createdAt,
    ...(thread.dependsOn && thread.dependsOn.length > 0 ? { dependsOn: thread.dependsOn } : {}),
    ...(extras?.waitingReason !== undefined ? { waitingReason: extras.waitingReason } : {}),
    ...(extras?.snoozedUntil !== undefined ? { snoozedUntil: extras.snoozedUntil } : {}),
    ...(extras?.snoozeNote !== undefined ? { snoozeNote: extras.snoozeNote } : {}),
    ...(extras?.rateLimitedUntil !== undefined ? { rateLimitedUntil: extras.rateLimitedUntil } : {}),
  };
}

function buildAdjacencyMap(nodes: readonly DependencyNode[]): Map<string, readonly string[]> {
  const adj = new Map<string, readonly string[]>();
  for (const node of nodes) adj.set(node.id, sanitizeDependsOn(node.dependsOn));
  return adj;
}

function dfsHasCycleFrom(
  nodeID: string,
  adj: ReadonlyMap<string, readonly string[]>,
  marks: Map<string, number>,
): boolean {
  const mark = marks.get(nodeID) ?? 0;
  if (mark === 1) return true;
  if (mark === 2) return false;
  marks.set(nodeID, 1);
  const deps = adj.get(nodeID);
  if (deps) {
    for (const depID of deps) {
      if (dfsHasCycleFrom(depID, adj, marks)) return true;
    }
  }
  marks.set(nodeID, 2);
  return false;
}

export function hasDependencyCycle(
  threads: readonly DependencyNode[],
  newThreadID: string,
  dependsOn: readonly string[],
): boolean {
  const id = newThreadID.trim();
  const cleanedDeps = sanitizeDependsOn(dependsOn);
  if (!id || cleanedDeps.length === 0) return false;
  if (cleanedDeps.includes(id)) return true;
  const adj = buildAdjacencyMap(threads);
  adj.set(id, cleanedDeps);
  return dfsHasCycleFrom(id, adj, new Map<string, number>());
}

function graphHasAnyCycle(threads: readonly DependencyNode[]): boolean {
  const adj = buildAdjacencyMap(threads);
  const marks = new Map<string, number>();
  for (const node of threads) {
    if (dfsHasCycleFrom(node.id, adj, marks)) return true;
  }
  return false;
}

function reconcileAndDrain(
  paused: boolean,
  maxConcurrentThreads: number | undefined,
  inputThreads: readonly FsmThread[],
  now: number,
  effects: FsmEffect[],
  recentlyClearedRateLimitIDs: ReadonlySet<string>,
): FsmState {
  const expiredNowIDs = new Set<string>(recentlyClearedRateLimitIDs);
  let threads: FsmThread[] = inputThreads.map((thread) => {
    if (
      thread.rateLimitedUntil !== undefined &&
      (!Number.isFinite(thread.rateLimitedUntil) || thread.rateLimitedUntil <= now)
    ) {
      expiredNowIDs.add(thread.id);
      return setCleanStatus(thread, thread.status, {
        ...(thread.waitingReason !== undefined ? { waitingReason: thread.waitingReason } : {}),
        ...(thread.snoozedUntil !== undefined ? { snoozedUntil: thread.snoozedUntil } : {}),
        ...(thread.snoozeNote !== undefined ? { snoozeNote: thread.snoozeNote } : {}),
      });
    }
    return thread;
  });

  const maxConcurrent = normalizeMaxConcurrent(maxConcurrentThreads);
  if (maxConcurrent !== undefined) {
    const activeWorking = threads.filter(
      (thread) => thread.status === "working" && !isActivelyRateLimited(thread, now),
    );
    if (activeWorking.length > maxConcurrent) {
      const demoteIDs = new Set<string>(
        [...activeWorking]
          .sort((a, b) => {
            const expDiff = (expiredNowIDs.has(b.id) ? 1 : 0) - (expiredNowIDs.has(a.id) ? 1 : 0);
            if (expDiff !== 0) return expDiff;
            if (b.createdAt !== a.createdAt) return b.createdAt - a.createdAt;
            return b.id.localeCompare(a.id);
          })
          .slice(0, activeWorking.length - maxConcurrent)
          .map((item) => item.id),
      );
      threads = threads.map((thread) =>
        demoteIDs.has(thread.id) ? setCleanStatus(thread, "queued") : thread,
      );
    }
  }

  if (!paused) {
    let availableSlots =
      maxConcurrent === undefined
        ? Infinity
        : Math.max(0, maxConcurrent - countActiveWorking(threads, now));

    if (availableSlots > 0) {
      const byId = indexThreads(threads);
      const fanOut = countQueuedDependents(threads);
      const queued = threads
        .filter((thread) => thread.status === "queued")
        .sort((a, b) => {
          const fanDiff = (fanOut.get(b.id) ?? 0) - (fanOut.get(a.id) ?? 0);
          if (fanDiff !== 0) return fanDiff;
          if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt;
          return a.id.localeCompare(b.id);
        });

      const promotedIDs = new Set<string>();
      for (const candidate of queued) {
        if (availableSlots <= 0) break;
        if (!areDependenciesSatisfied(candidate, byId)) continue;
        promotedIDs.add(candidate.id);
        if (!isActivelyRateLimited(candidate, now)) availableSlots -= 1;
        effects.push({ type: "start_thread", threadID: candidate.id });
      }

      if (promotedIDs.size > 0) {
        threads = threads.map((thread) =>
          promotedIDs.has(thread.id)
            ? setCleanStatus(thread, "working", {
                ...(isActivelyRateLimited(thread, now)
                  ? { rateLimitedUntil: thread.rateLimitedUntil }
                  : {}),
              })
            : thread,
        );
      }
    }
  }

  return {
    paused,
    ...(maxConcurrent !== undefined ? { maxConcurrentThreads: maxConcurrent } : {}),
    threads,
  };
}

export function transitionThread(
  state: FsmState,
  event: ThreadEvent,
  now: number,
): TransitionResult {
  const effects: FsmEffect[] = [];
  const recentlyClearedRateLimitIDs = new Set<string>();
  let paused = state.paused;
  let threads: readonly FsmThread[] = state.threads;

  const findThread = (threadID: string): FsmThread | undefined =>
    threads.find((item) => item.id === threadID);
  const updateTarget = (target: FsmThread, status: ThreadStatus, extras?: CleanStatusExtras): void => {
    const updated = setCleanStatus(target, status, extras);
    threads = threads.map((item) => (item.id === updated.id ? updated : item));
  };

  switch (event.type) {
    case "pause_project":
      paused = true;
      break;

    case "resume_project":
      paused = false;
      break;

    case "spawn": {
      const id = event.threadID.trim();
      const dependsOn = sanitizeDependsOn(event.dependsOn);
      if (id && !findThread(id) && !hasDependencyCycle(threads, id, dependsOn)) {
        const hasRateLimit =
          event.rateLimitedUntil !== undefined &&
          Number.isFinite(event.rateLimitedUntil) &&
          event.rateLimitedUntil > now;
        threads = [
          ...threads,
          {
            id,
            status: "queued",
            createdAt: now,
            ...(dependsOn.length > 0 ? { dependsOn } : {}),
            ...(hasRateLimit ? { rateLimitedUntil: event.rateLimitedUntil } : {}),
          },
        ];
      }
      break;
    }

    case "execution_started": {
      const target = findThread(event.threadID);
      if (target && target.status !== "resolved") {
        if (target.rateLimitedUntil !== undefined) recentlyClearedRateLimitIDs.add(target.id);
        const alreadyActive = target.status === "working" && !isActivelyRateLimited(target, now);
        const maxConcurrent = normalizeMaxConcurrent(state.maxConcurrentThreads);
        const canStartNow =
          alreadyActive ||
          (!paused &&
            areDependenciesSatisfied(target, indexThreads(threads)) &&
            (maxConcurrent === undefined || countActiveWorking(threads, now) < maxConcurrent));
        updateTarget(target, canStartNow ? "working" : "queued");
      }
      break;
    }

    case "execution_succeeded": {
      const target = findThread(event.threadID);
      if (target && target.status === "working") {
        if (event.verifyRequired) {
          updateTarget(target, "working", {
            ...(isActivelyRateLimited(target, now)
              ? { rateLimitedUntil: target.rateLimitedUntil }
              : {}),
          });
          effects.push({ type: "run_verify", threadID: target.id });
        } else {
          updateTarget(target, event.hasPr ? "ready_for_review" : "idle");
          effects.push({
            type: "notify_coordinator",
            threadID: target.id,
            reason: event.hasPr ? "ready_for_review" : "completed",
          });
        }
      }
      break;
    }

    case "execution_failed": {
      const target = findThread(event.threadID);
      if (target && target.status === "working") {
        if (event.canEscalate) {
          if (target.rateLimitedUntil !== undefined) recentlyClearedRateLimitIDs.add(target.id);
          updateTarget(target, "working");
          effects.push({ type: "escalate_thread", threadID: target.id });
        } else {
          updateTarget(target, "waiting_on_you", { waitingReason: "Execution failed" });
          effects.push({ type: "notify_coordinator", threadID: target.id, reason: "execution_failed" });
        }
      }
      break;
    }

    case "permission_asked": {
      const target = findThread(event.threadID);
      if (
        target &&
        (target.status === "working" ||
          target.status === "waiting_on_you" ||
          target.status === "landing")
      ) {
        updateTarget(target, "waiting_on_you", {
          waitingReason: event.reason.trim() || "Permission required",
        });
        effects.push({ type: "notify_coordinator", threadID: target.id, reason: "permission_asked" });
      }
      break;
    }

    case "permission_replied": {
      const target = findThread(event.threadID);
      if (target && target.status === "waiting_on_you") updateTarget(target, "queued");
      break;
    }

    case "rate_limited": {
      const target = findThread(event.threadID);
      if (target && target.status === "working") {
        if (Number.isFinite(event.until) && event.until > now) {
          updateTarget(target, "working", { rateLimitedUntil: event.until });
        } else {
          if (target.rateLimitedUntil !== undefined) recentlyClearedRateLimitIDs.add(target.id);
          updateTarget(target, "working");
        }
      }
      break;
    }

    case "snooze": {
      const target = findThread(event.threadID);
      if (target && target.status !== "resolved" && Number.isFinite(event.until)) {
        const note = event.note?.trim();
        updateTarget(target, "snoozed", {
          snoozedUntil: event.until,
          ...(note ? { snoozeNote: note } : {}),
        });
      }
      break;
    }

    case "unsnooze": {
      const target = findThread(event.threadID);
      if (target && target.status === "snoozed") updateTarget(target, "idle");
      break;
    }

    case "snooze_expired": {
      const target = findThread(event.threadID);
      if (
        target &&
        target.status === "snoozed" &&
        target.snoozedUntil !== undefined &&
        Number.isFinite(target.snoozedUntil) &&
        target.snoozedUntil <= now
      ) {
        const reason = target.snoozeNote?.trim()
          ? `Reminder: ${target.snoozeNote.trim()}`
          : "Snooze expired";
        updateTarget(target, "waiting_on_you", { waitingReason: reason });
        effects.push({ type: "notify_coordinator", threadID: target.id, reason });
      }
      break;
    }

    case "resolve": {
      const target = findThread(event.threadID);
      if (target) updateTarget(target, "resolved");
      break;
    }

    case "reopen": {
      const target = findThread(event.threadID);
      if (target && target.status === "resolved") updateTarget(target, "idle");
      break;
    }

    case "pr_updated": {
      const target = findThread(event.threadID);
      if (target && target.status !== "resolved") {
        if (event.state === "MERGED") {
          updateTarget(target, "resolved");
        } else if (event.state === "CLOSED") {
          updateTarget(target, "idle");
        } else if (event.checkStatus === "failing") {
          updateTarget(target, "waiting_on_you", { waitingReason: "CI failing" });
          effects.push({ type: "notify_coordinator", threadID: target.id, reason: "ci_failing" });
        } else if (event.mergeQueue === true) {
          updateTarget(target, "landing");
        } else if (event.checkStatus === "passing" && target.status !== "working") {
          updateTarget(target, "ready_for_review");
        }
      }
      break;
    }
  }

  const nextState = reconcileAndDrain(
    paused,
    state.maxConcurrentThreads,
    threads,
    now,
    effects,
    recentlyClearedRateLimitIDs,
  );
  return { nextState, effects };
}

export function checkFsmInvariants(state: FsmState, now: number): string[] {
  const violations: string[] = [];
  const maxConcurrent = normalizeMaxConcurrent(state.maxConcurrentThreads);
  const activeWorking = countActiveWorking(state.threads, now);

  if (maxConcurrent !== undefined && activeWorking > maxConcurrent) {
    violations.push(
      `Concurrency violation: active working non-rate-limited threads (${activeWorking}) exceed maxConcurrentThreads (${maxConcurrent})`,
    );
  }

  const byId = indexThreads(state.threads);
  if (!state.paused) {
    const availableSlots =
      maxConcurrent === undefined ? Infinity : Math.max(0, maxConcurrent - activeWorking);
    if (availableSlots > 0) {
      for (const thread of state.threads) {
        if (thread.status === "queued" && areDependenciesSatisfied(thread, byId)) {
          violations.push(
            `Queue deadlock: queued thread "${thread.id}" has satisfied dependencies while project is unpaused and slots are available`,
          );
        }
      }
    }
  }

  if (graphHasAnyCycle(state.threads)) {
    violations.push("Dependency cycle detected in dependsOn graph");
  }

  for (const thread of state.threads) {
    if (
      thread.status === "snoozed" &&
      (thread.snoozedUntil === undefined || !Number.isFinite(thread.snoozedUntil))
    ) {
      violations.push(
        `Snooze invariant violation: snoozed thread "${thread.id}" is missing a finite snoozedUntil`,
      );
    }

    if (thread.status === "resolved") {
      if (thread.waitingReason !== undefined) {
        violations.push(`Resolved invariant violation: resolved thread "${thread.id}" still has waitingReason`);
      }
      if (thread.snoozedUntil !== undefined) {
        violations.push(`Resolved invariant violation: resolved thread "${thread.id}" still has snoozedUntil`);
      }
    }
  }

  return violations;
}
