import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  checkFsmInvariants,
  createFsmState,
  hasDependencyCycle,
  transitionThread,
  type FsmEffect,
  type FsmState,
  type FsmThread,
  type ThreadEvent,
} from "./fsm.ts";
import type { ThreadStatus } from "./types.ts";

const NOW = 1_000;
const PAST = 500;
const FUTURE = 2_000;

function canonicalizeState(state: FsmState, now: number): string {
  const sortedThreads = [...state.threads]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((t) => {
      const deps = t.dependsOn ? [...t.dependsOn].sort().join(",") : "";
      const wait = t.waitingReason !== undefined ? "1" : "0";
      const snooze =
        t.snoozedUntil === undefined
          ? "N"
          : t.snoozedUntil <= now
            ? "E"
            : "F";
      const rate =
        t.rateLimitedUntil === undefined
          ? "N"
          : t.rateLimitedUntil <= now
            ? "E"
            : "F";
      return `${t.id}:${t.status}:${deps}:${wait}:${snooze}:${rate}`;
    });
  return `${state.paused ? 1 : 0}|${state.maxConcurrentThreads ?? "inf"}|${sortedThreads.join(";")}`;
}

function buildEventsForState(
  state: FsmState,
  threadConfigs: readonly { readonly id: string; readonly dependsOn: readonly string[] }[],
): ThreadEvent[] {
  const events: ThreadEvent[] = [];
  const present = new Set<string>(state.threads.map((t) => t.id));

  events.push(state.paused ? { type: "resume_project" } : { type: "pause_project" });

  for (const cfg of threadConfigs) {
    if (!present.has(cfg.id)) {
      events.push({ type: "spawn", threadID: cfg.id, dependsOn: cfg.dependsOn });
    }
  }

  for (const thread of state.threads) {
    const id = thread.id;
    switch (thread.status) {
      case "queued":
        events.push({ type: "execution_started", threadID: id });
        events.push({ type: "snooze", threadID: id, until: FUTURE });
        events.push({ type: "resolve", threadID: id });
        break;
      case "working":
        events.push({ type: "execution_succeeded", threadID: id, hasPr: false, verifyRequired: false });
        events.push({ type: "execution_succeeded", threadID: id, hasPr: true, verifyRequired: false });
        events.push({ type: "execution_succeeded", threadID: id, hasPr: false, verifyRequired: true });
        events.push({ type: "execution_failed", threadID: id, canEscalate: false });
        events.push({ type: "execution_failed", threadID: id, canEscalate: true });
        events.push({ type: "permission_asked", threadID: id, reason: "approve" });
        events.push({ type: "rate_limited", threadID: id, until: FUTURE });
        events.push({ type: "rate_limited", threadID: id, until: PAST });
        events.push({ type: "snooze", threadID: id, until: FUTURE });
        events.push({ type: "resolve", threadID: id });
        events.push({ type: "pr_updated", threadID: id, state: "OPEN", checkStatus: "failing" });
        events.push({ type: "pr_updated", threadID: id, state: "OPEN", checkStatus: "pending", mergeQueue: true });
        events.push({ type: "pr_updated", threadID: id, state: "OPEN", checkStatus: "passing" });
        events.push({ type: "pr_updated", threadID: id, state: "MERGED", checkStatus: "passing" });
        events.push({ type: "pr_updated", threadID: id, state: "CLOSED", checkStatus: "unknown" });
        break;
      case "waiting_on_you":
        events.push({ type: "permission_asked", threadID: id, reason: "retry" });
        events.push({ type: "permission_replied", threadID: id });
        events.push({ type: "execution_started", threadID: id });
        events.push({ type: "snooze", threadID: id, until: FUTURE, note: "check" });
        events.push({ type: "resolve", threadID: id });
        events.push({ type: "pr_updated", threadID: id, state: "OPEN", checkStatus: "passing" });
        break;
      case "ready_for_review":
        events.push({ type: "execution_started", threadID: id });
        events.push({ type: "snooze", threadID: id, until: FUTURE });
        events.push({ type: "resolve", threadID: id });
        events.push({ type: "pr_updated", threadID: id, state: "OPEN", checkStatus: "failing" });
        events.push({ type: "pr_updated", threadID: id, state: "OPEN", checkStatus: "pending", mergeQueue: true });
        events.push({ type: "pr_updated", threadID: id, state: "MERGED", checkStatus: "passing" });
        events.push({ type: "pr_updated", threadID: id, state: "CLOSED", checkStatus: "unknown" });
        break;
      case "landing":
        events.push({ type: "permission_asked", threadID: id, reason: "merge" });
        events.push({ type: "pr_updated", threadID: id, state: "MERGED", checkStatus: "passing" });
        events.push({ type: "pr_updated", threadID: id, state: "CLOSED", checkStatus: "unknown" });
        events.push({ type: "pr_updated", threadID: id, state: "OPEN", checkStatus: "failing" });
        events.push({ type: "resolve", threadID: id });
        break;
      case "idle":
        events.push({ type: "execution_started", threadID: id });
        events.push({ type: "snooze", threadID: id, until: PAST, note: "wake" });
        events.push({ type: "snooze", threadID: id, until: FUTURE });
        events.push({ type: "resolve", threadID: id });
        events.push({ type: "pr_updated", threadID: id, state: "OPEN", checkStatus: "passing" });
        break;
      case "snoozed":
        events.push({ type: "unsnooze", threadID: id });
        events.push({ type: "snooze_expired", threadID: id });
        events.push({ type: "execution_started", threadID: id });
        events.push({ type: "resolve", threadID: id });
        break;
      case "resolved":
        events.push({ type: "reopen", threadID: id });
        events.push({ type: "execution_started", threadID: id });
        events.push({ type: "execution_succeeded", threadID: id, hasPr: true, verifyRequired: false });
        events.push({ type: "execution_failed", threadID: id, canEscalate: false });
        events.push({ type: "permission_asked", threadID: id, reason: "blocked" });
        events.push({ type: "snooze", threadID: id, until: FUTURE });
        events.push({ type: "snooze_expired", threadID: id });
        events.push({ type: "pr_updated", threadID: id, state: "OPEN", checkStatus: "failing" });
        events.push({ type: "pr_updated", threadID: id, state: "MERGED", checkStatus: "passing" });
        break;
    }
  }

  return events;
}

function assertTransitionSafety(
  prevState: FsmState,
  event: ThreadEvent,
  nextState: FsmState,
  effects: readonly FsmEffect[],
  now: number,
): void {
  const violations = checkFsmInvariants(nextState, now);
  assert.deepEqual(
    violations,
    [],
    `Invariant violation after ${event.type}: ${violations.join("; ")}`,
  );

  const prevById = new Map<string, FsmThread>(prevState.threads.map((t) => [t.id, t]));
  const nextById = new Map<string, FsmThread>(nextState.threads.map((t) => [t.id, t]));

  for (const effect of effects) {
    if (effect.type === "notify_coordinator") {
      const prev = prevById.get(effect.threadID);
      const next = nextById.get(effect.threadID);
      assert.notEqual(
        prev?.status,
        "resolved",
        `notify_coordinator emitted for already-resolved thread ${effect.threadID} on ${event.type}`,
      );
      assert.notEqual(
        next?.status,
        "resolved",
        `notify_coordinator emitted for resolved thread ${effect.threadID} on ${event.type}`,
      );
    }
    if (effect.type === "start_thread") {
      assert.equal(nextState.paused, false, `start_thread emitted while paused on ${event.type}`);
      assert.notEqual(nextById.get(effect.threadID)?.status, "resolved");
      const started = prevById.get(effect.threadID) ?? nextById.get(effect.threadID);
      if (started?.dependsOn) {
        for (const depID of started.dependsOn) {
          if (!depID || depID === started.id) continue;
          const dep = nextById.get(depID);
          if (dep) {
            assert.ok(
              dep.status === "idle" || dep.status === "ready_for_review" || dep.status === "resolved",
              `start_thread emitted for ${effect.threadID} while dependency ${depID} is ${dep.status}`,
            );
          }
        }
      }
    }
    if (effect.type === "escalate_thread" || effect.type === "run_verify") {
      assert.equal(prevById.get(effect.threadID)?.status, "working");
    }
  }
}

function exploreBfs(options: {
  readonly maxConcurrentThreads: number;
  readonly threadConfigs: readonly { readonly id: string; readonly dependsOn: readonly string[] }[];
  readonly maxStates: number;
}): { readonly visited: number; readonly transitions: number } {
  const initial = createFsmState({
    paused: false,
    maxConcurrentThreads: options.maxConcurrentThreads,
    threads: [],
  });
  assert.deepEqual(checkFsmInvariants(initial, NOW), []);

  const visited = new Set<string>([canonicalizeState(initial, NOW)]);
  const queue: FsmState[] = [initial];
  let transitions = 0;

  while (queue.length > 0 && visited.size < options.maxStates) {
    const current = queue.shift();
    if (!current) break;

    const events = buildEventsForState(current, options.threadConfigs);
    for (const event of events) {
      const { nextState, effects } = transitionThread(current, event, NOW);
      transitions += 1;
      assertTransitionSafety(current, event, nextState, effects, NOW);

      const key = canonicalizeState(nextState, NOW);
      if (!visited.has(key)) {
        visited.add(key);
        if (visited.size <= options.maxStates) {
          queue.push(nextState);
        }
      }
    }
  }

  return { visited: visited.size, transitions };
}

describe("[fsm] BFS model checker", () => {
  it("explores thousands of reachable states for 3 chained threads with maxConcurrentThreads=1", () => {
    const result = exploreBfs({
      maxConcurrentThreads: 1,
      threadConfigs: [
        { id: "t1", dependsOn: [] },
        { id: "t2", dependsOn: ["t1"] },
        { id: "t3", dependsOn: ["t2"] },
      ],
      maxStates: 4_000,
    });
    assert.ok(result.visited >= 2_000, `Expected >= 2000 reachable states, got ${result.visited}`);
    assert.ok(result.transitions >= 10_000, `Expected >= 10000 transitions, got ${result.transitions}`);
  });

  it("explores thousands of reachable states for 3 fan-out threads with maxConcurrentThreads=2", () => {
    const result = exploreBfs({
      maxConcurrentThreads: 2,
      threadConfigs: [
        { id: "t1", dependsOn: [] },
        { id: "t2", dependsOn: ["t1"] },
        { id: "t3", dependsOn: ["t1"] },
      ],
      maxStates: 4_000,
    });
    assert.ok(result.visited >= 2_000, `Expected >= 2000 reachable states, got ${result.visited}`);
    assert.ok(result.transitions >= 10_000, `Expected >= 10000 transitions, got ${result.transitions}`);
  });

  it("preserves invariants for a 3-node diamond dependency graph (t3 -> t1, t2) with maxConcurrentThreads=2", () => {
    const result = exploreBfs({
      maxConcurrentThreads: 2,
      threadConfigs: [
        { id: "t1", dependsOn: [] },
        { id: "t2", dependsOn: [] },
        { id: "t3", dependsOn: ["t1", "t2"] },
      ],
      maxStates: 3_000,
    });
    assert.ok(result.visited >= 1_500, `Expected >= 1500 reachable states, got ${result.visited}`);
  });

  it("never emits notify_coordinator for resolved threads across all events", () => {
    let state = createFsmState({ maxConcurrentThreads: 2 });
    state = transitionThread(state, { type: "spawn", threadID: "a" }, NOW).nextState;
    state = transitionThread(state, { type: "permission_asked", threadID: "a", reason: "ok" }, NOW).nextState;
    state = transitionThread(state, { type: "resolve", threadID: "a" }, NOW).nextState;

    const events: ThreadEvent[] = [
      { type: "execution_started", threadID: "a" },
      { type: "execution_succeeded", threadID: "a", hasPr: true, verifyRequired: false },
      { type: "execution_succeeded", threadID: "a", hasPr: false, verifyRequired: true },
      { type: "execution_failed", threadID: "a", canEscalate: false },
      { type: "execution_failed", threadID: "a", canEscalate: true },
      { type: "permission_asked", threadID: "a", reason: "again" },
      { type: "permission_replied", threadID: "a" },
      { type: "rate_limited", threadID: "a", until: FUTURE },
      { type: "snooze", threadID: "a", until: PAST, note: "ignored" },
      { type: "unsnooze", threadID: "a" },
      { type: "snooze_expired", threadID: "a" },
      { type: "pr_updated", threadID: "a", state: "OPEN", checkStatus: "failing" },
      { type: "pr_updated", threadID: "a", state: "OPEN", checkStatus: "passing" },
      { type: "pr_updated", threadID: "a", state: "MERGED", checkStatus: "passing" },
      { type: "pr_updated", threadID: "a", state: "CLOSED", checkStatus: "unknown" },
    ];

    for (const event of events) {
      const res = transitionThread(state, event, NOW);
      assert.deepEqual(res.effects, [], `Expected no effects for resolved thread on ${event.type}`);
      assert.equal(res.nextState.threads[0]?.status, "resolved");
      assert.equal(res.nextState.threads[0]?.waitingReason, undefined);
      assert.equal(res.nextState.threads[0]?.snoozedUntil, undefined);
      assert.deepEqual(checkFsmInvariants(res.nextState, NOW), []);
    }
  });
});

describe("[fsm] hasDependencyCycle", () => {
  it("handles empty inputs and whitespace IDs", () => {
    assert.equal(hasDependencyCycle([], "", ["a"]), false);
    assert.equal(hasDependencyCycle([], "   ", ["a"]), false);
    assert.equal(hasDependencyCycle([], "a", []), false);
    assert.equal(hasDependencyCycle([], "a", ["", "   "]), false);
  });

  it("detects direct self-loops including whitespace and duplicates", () => {
    assert.equal(hasDependencyCycle([], "a", ["a"]), true);
    assert.equal(hasDependencyCycle([], "  a  ", ["a"]), true);
    assert.equal(hasDependencyCycle([], "a", ["  a  ", "a"]), true);
  });

  it("detects 2-node cycles", () => {
    const nodes = [{ id: "a", dependsOn: ["b"] }];
    assert.equal(hasDependencyCycle(nodes, "b", ["a"]), true);
    assert.equal(hasDependencyCycle(nodes, "c", ["a"]), false);
  });

  it("detects 3-node cycles", () => {
    const nodes = [
      { id: "a", dependsOn: ["b"] },
      { id: "b", dependsOn: ["c"] },
    ];
    assert.equal(hasDependencyCycle(nodes, "c", ["a"]), true);
    assert.equal(hasDependencyCycle(nodes, "d", ["a"]), false);
  });

  it("accepts valid diamond DAG without cycle", () => {
    const nodes = [
      { id: "a", dependsOn: [] },
      { id: "b", dependsOn: ["a"] },
      { id: "c", dependsOn: ["a"] },
    ];
    assert.equal(hasDependencyCycle(nodes, "d", ["b", "c"]), false);
    assert.equal(hasDependencyCycle(nodes, "d", ["b", "c", "b"]), false);
  });

  it("accepts non-existent dependencies and ignores unreachable cycles", () => {
    assert.equal(hasDependencyCycle([], "a", ["ghost1", "ghost2"]), false);
    const nodes = [
      { id: "x", dependsOn: ["y"] },
      { id: "y", dependsOn: ["x"] },
      { id: "ok", dependsOn: ["ghost"] },
    ];
    assert.equal(hasDependencyCycle(nodes, "z", ["ok", "missing"]), false);
    assert.equal(hasDependencyCycle(nodes, "z", ["x"]), true);
  });

  it("spawn rejects self-loop and cyclic dependencies", () => {
    let state = createFsmState();
    state = transitionThread(state, { type: "spawn", threadID: "a", dependsOn: ["a"] }, NOW).nextState;
    assert.equal(state.threads.length, 0);

    state = transitionThread(state, { type: "spawn", threadID: "a", dependsOn: ["b"] }, NOW).nextState;
    assert.equal(state.threads.length, 1);
    state = transitionThread(state, { type: "spawn", threadID: "b", dependsOn: ["a"] }, NOW).nextState;
    assert.equal(state.threads.length, 1);
  });
});

describe("[fsm] checkFsmInvariants", () => {
  it("detects concurrency violations and excludes actively rate-limited threads", () => {
    const state: FsmState = {
      paused: false,
      maxConcurrentThreads: 1,
      threads: [
        { id: "a", status: "working", createdAt: 1 },
        { id: "b", status: "working", createdAt: 2 },
      ],
    };
    assert.equal(checkFsmInvariants(state, NOW).some((v) => v.includes("Concurrency violation")), true);

    const rateLimitedState: FsmState = {
      paused: false,
      maxConcurrentThreads: 1,
      threads: [
        { id: "a", status: "working", createdAt: 1 },
        { id: "b", status: "working", rateLimitedUntil: FUTURE, createdAt: 2 },
      ],
    };
    assert.deepEqual(checkFsmInvariants(rateLimitedState, NOW), []);

    // Exact boundary: rateLimitedUntil === now is NO longer actively rate-limited
    const boundaryState: FsmState = {
      paused: false,
      maxConcurrentThreads: 1,
      threads: [
        { id: "a", status: "working", createdAt: 1 },
        { id: "b", status: "working", rateLimitedUntil: NOW, createdAt: 2 },
      ],
    };
    assert.equal(checkFsmInvariants(boundaryState, NOW).some((v) => v.includes("Concurrency violation")), true);
  });

  it("detects queue deadlocks only when unpaused, slot available, and dependencies satisfied", () => {
    const deadlocked: FsmState = {
      paused: false,
      maxConcurrentThreads: 1,
      threads: [{ id: "a", status: "queued", createdAt: 1 }],
    };
    assert.equal(checkFsmInvariants(deadlocked, NOW).some((v) => v.includes("Queue deadlock")), true);

    const pausedOk: FsmState = { ...deadlocked, paused: true };
    assert.deepEqual(checkFsmInvariants(pausedOk, NOW), []);

    const fullSlotOk: FsmState = {
      paused: false,
      maxConcurrentThreads: 1,
      threads: [
        { id: "w", status: "working", createdAt: 1 },
        { id: "q", status: "queued", createdAt: 2 },
      ],
    };
    assert.deepEqual(checkFsmInvariants(fullSlotOk, NOW), []);

    const waitingDepOk: FsmState = {
      paused: false,
      maxConcurrentThreads: 2,
      threads: [
        { id: "w", status: "working", createdAt: 1 },
        { id: "q", status: "queued", dependsOn: ["w"], createdAt: 2 },
      ],
    };
    assert.deepEqual(checkFsmInvariants(waitingDepOk, NOW), []);

    const missingDepDeadlock: FsmState = {
      paused: false,
      maxConcurrentThreads: 2,
      threads: [{ id: "q", status: "queued", dependsOn: ["missing", "q", ""], createdAt: 1 }],
    };
    assert.equal(checkFsmInvariants(missingDepDeadlock, NOW).some((v) => v.includes("Queue deadlock")), true);

    const unlimitedDeadlock: FsmState = {
      paused: false,
      threads: [{ id: "q", status: "queued", createdAt: 1 }],
    };
    assert.equal(checkFsmInvariants(unlimitedDeadlock, NOW).some((v) => v.includes("Queue deadlock")), true);
  });

  it("detects dependency cycles in state graph", () => {
    const cyclic: FsmState = {
      paused: true,
      threads: [
        { id: "a", status: "queued", dependsOn: ["b"], createdAt: 1 },
        { id: "b", status: "queued", dependsOn: ["a"], createdAt: 2 },
      ],
    };
    assert.equal(checkFsmInvariants(cyclic, NOW).some((v) => v.includes("Dependency cycle")), true);
  });

  it("detects invalid snoozed and resolved thread metadata", () => {
    const missingSnooze: FsmState = {
      paused: false,
      threads: [{ id: "s", status: "snoozed", createdAt: 1 }],
    };
    assert.equal(checkFsmInvariants(missingSnooze, NOW).some((v) => v.includes("Snooze invariant")), true);

    const nonFiniteSnooze: FsmState = {
      paused: false,
      threads: [{ id: "s", status: "snoozed", snoozedUntil: Number.POSITIVE_INFINITY, createdAt: 1 }],
    };
    assert.equal(checkFsmInvariants(nonFiniteSnooze, NOW).some((v) => v.includes("Snooze invariant")), true);

    const resolvedWaiting: FsmState = {
      paused: false,
      threads: [{ id: "r", status: "resolved", waitingReason: "leftover", createdAt: 1 }],
    };
    assert.equal(checkFsmInvariants(resolvedWaiting, NOW).some((v) => v.includes("waitingReason")), true);

    const resolvedSnoozed: FsmState = {
      paused: false,
      threads: [{ id: "r", status: "resolved", snoozedUntil: FUTURE, createdAt: 1 }],
    };
    assert.equal(checkFsmInvariants(resolvedSnoozed, NOW).some((v) => v.includes("snoozedUntil")), true);
  });
});

describe("[fsm] transitions, scheduling, and boundaries", () => {
  it("normalizes createFsmState options", () => {
    assert.deepEqual(createFsmState(), { paused: false, threads: [] });
    assert.equal(createFsmState({ paused: true }).paused, true);
    assert.equal(createFsmState({ maxConcurrentThreads: 0 }).maxConcurrentThreads, undefined);
    assert.equal(createFsmState({ maxConcurrentThreads: -3 }).maxConcurrentThreads, undefined);
    assert.equal(createFsmState({ maxConcurrentThreads: Number.NaN }).maxConcurrentThreads, undefined);
    assert.equal(createFsmState({ maxConcurrentThreads: Number.POSITIVE_INFINITY }).maxConcurrentThreads, undefined);
    assert.equal(createFsmState({ maxConcurrentThreads: 1 }).maxConcurrentThreads, 1);
    assert.equal(createFsmState({ maxConcurrentThreads: 2.9 }).maxConcurrentThreads, 2);
  });

  it("handles spawn sanitization, duplicates, and rateLimitedUntil boundaries", () => {
    let state = createFsmState({ paused: true });
    state = transitionThread(state, { type: "spawn", threadID: "   " }, NOW).nextState;
    assert.equal(state.threads.length, 0);

    const first = transitionThread(
      state,
      { type: "spawn", threadID: "  t1  ", dependsOn: ["", "d1", "  d1  "], rateLimitedUntil: NOW },
      NOW,
    ).nextState;
    assert.equal(first.threads.length, 1);
    assert.equal(first.threads[0]?.id, "t1");
    assert.deepEqual(first.threads[0]?.dependsOn, ["d1"]);
    assert.equal(first.threads[0]?.rateLimitedUntil, undefined);

    const dup = transitionThread(first, { type: "spawn", threadID: "t1" }, NOW).nextState;
    assert.equal(dup.threads.length, 1);

    const emptyDeps = transitionThread(first, { type: "spawn", threadID: "t2", dependsOn: [] }, NOW).nextState;
    const t2 = emptyDeps.threads.find((t) => t.id === "t2");
    assert.equal(t2 ? "dependsOn" in t2 : true, false);

    const finiteFuture = transitionThread(
      emptyDeps,
      { type: "spawn", threadID: "t3", rateLimitedUntil: FUTURE },
      NOW,
    ).nextState;
    assert.equal(finiteFuture.threads.find((t) => t.id === "t3")?.rateLimitedUntil, FUTURE);

    const nonFinite = transitionThread(
      finiteFuture,
      { type: "spawn", threadID: "t4", rateLimitedUntil: Number.POSITIVE_INFINITY },
      NOW,
    ).nextState;
    assert.equal(nonFinite.threads.find((t) => t.id === "t4")?.rateLimitedUntil, undefined);
  });

  it("prioritizes fan-out, then FIFO createdAt, then ascending id when draining queue", () => {
    const pausedState: FsmState = {
      paused: true,
      maxConcurrentThreads: 1,
      threads: [
        { id: "a", status: "queued", createdAt: 10 },
        { id: "b", status: "queued", createdAt: 20 },
        { id: "c", status: "queued", dependsOn: ["b", "b", "c", ""], createdAt: 30 },
        { id: "d", status: "queued", dependsOn: ["b"], createdAt: 40 },
      ],
    };
    const resFanOut = transitionThread(pausedState, { type: "resume_project" }, NOW);
    assert.deepEqual(resFanOut.effects, [{ type: "start_thread", threadID: "b" }]);

    // Same fan-out, tie-break by oldest createdAt (duplicate dep must count only once!)
    const dupDepFanOut: FsmState = {
      paused: true,
      maxConcurrentThreads: 1,
      threads: [
        { id: "a", status: "queued", createdAt: 10 },
        { id: "b", status: "queued", createdAt: 20 },
        { id: "c", status: "queued", dependsOn: ["a"], createdAt: 30 },
        { id: "d", status: "queued", dependsOn: ["b", "b"], createdAt: 40 },
      ],
    };
    const resDupFan = transitionThread(dupDepFanOut, { type: "resume_project" }, NOW);
    assert.deepEqual(resDupFan.effects, [{ type: "start_thread", threadID: "a" }]);
    assert.equal(resDupFan.nextState.maxConcurrentThreads, 1);

    // Self-dep must NOT count toward fan-out
    const selfDepFanOut: FsmState = {
      paused: true,
      maxConcurrentThreads: 1,
      threads: [
        { id: "a", status: "queued", createdAt: 10 },
        { id: "b", status: "queued", dependsOn: ["b"], createdAt: 20 },
      ],
    };
    const resSelfFan = transitionThread(selfDepFanOut, { type: "resume_project" }, NOW);
    assert.deepEqual(resSelfFan.effects, [{ type: "start_thread", threadID: "a" }]);

    // Queued thread with unsatisfied dependency must NOT be promoted even with available slots
    const blockedDepState: FsmState = {
      paused: true,
      maxConcurrentThreads: 2,
      threads: [
        { id: "w", status: "working", createdAt: 10 },
        { id: "q", status: "queued", dependsOn: ["w"], createdAt: 20 },
      ],
    };
    const resBlockedDep = transitionThread(blockedDepState, { type: "resume_project" }, NOW);
    assert.equal(resBlockedDep.nextState.threads.find((t) => t.id === "q")?.status, "queued");
    assert.deepEqual(resBlockedDep.effects, []);

    // Same fan-out, tie-break by oldest createdAt
    const fifoState: FsmState = {
      paused: true,
      maxConcurrentThreads: 1,
      threads: [
        { id: "z", status: "queued", createdAt: 5 },
        { id: "a", status: "queued", createdAt: 10 },
      ],
    };
    const resFifo = transitionThread(fifoState, { type: "resume_project" }, NOW);
    assert.deepEqual(resFifo.effects, [{ type: "start_thread", threadID: "z" }]);

    // Same fan-out and same createdAt, tie-break by id ascending
    const idTieState: FsmState = {
      paused: true,
      maxConcurrentThreads: 1,
      threads: [
        { id: "b", status: "queued", createdAt: 10 },
        { id: "a", status: "queued", createdAt: 10 },
      ],
    };
    const resIdTie = transitionThread(idTieState, { type: "resume_project" }, NOW);
    assert.deepEqual(resIdTie.effects, [{ type: "start_thread", threadID: "a" }]);

    // Non-queued dependent must NOT increase fan-out score
    const nonQueuedDepState: FsmState = {
      paused: true,
      maxConcurrentThreads: 1,
      threads: [
        { id: "a", status: "queued", createdAt: 10 },
        { id: "b", status: "queued", createdAt: 20 },
        { id: "c", status: "idle", dependsOn: ["b"], createdAt: 30 },
      ],
    };
    const resNoFan = transitionThread(nonQueuedDepState, { type: "resume_project" }, NOW);
    assert.deepEqual(resNoFan.effects, [{ type: "start_thread", threadID: "a" }]);
  });

  it("demotes recently cleared rate-limited threads first, then newest createdAt, then id descending", () => {
    // Recently cleared rate limit demoted before older/newer active worker
    const rlExpireState: FsmState = {
      paused: false,
      maxConcurrentThreads: 1,
      threads: [
        { id: "a", status: "working", createdAt: 100, rateLimitedUntil: NOW },
        { id: "b", status: "working", createdAt: 200 },
      ],
    };
    const expiredRes = transitionThread(rlExpireState, { type: "pause_project" }, NOW);
    assert.equal(expiredRes.nextState.threads.find((t) => t.id === "a")?.status, "queued");
    assert.equal(expiredRes.nextState.threads.find((t) => t.id === "a")?.rateLimitedUntil, undefined);
    assert.equal(expiredRes.nextState.threads.find((t) => t.id === "b")?.status, "working");

    // Same expired flag, demote newest createdAt
    const newestDemote: FsmState = {
      paused: true,
      maxConcurrentThreads: 1,
      threads: [
        { id: "old", status: "working", createdAt: 10 },
        { id: "new", status: "working", createdAt: 20 },
      ],
    };
    const demoteNewestRes = transitionThread(newestDemote, { type: "pause_project" }, NOW);
    assert.equal(demoteNewestRes.nextState.threads.find((t) => t.id === "new")?.status, "queued");
    assert.equal(demoteNewestRes.nextState.threads.find((t) => t.id === "old")?.status, "working");

    // Same expired flag and same createdAt, demote descending id
    const tieDemote: FsmState = {
      paused: true,
      maxConcurrentThreads: 1,
      threads: [
        { id: "a", status: "working", createdAt: 10 },
        { id: "b", status: "working", createdAt: 10 },
      ],
    };
    const demoteTieRes = transitionThread(tieDemote, { type: "pause_project" }, NOW);
    assert.equal(demoteTieRes.nextState.threads.find((t) => t.id === "b")?.status, "queued");
    assert.equal(demoteTieRes.nextState.threads.find((t) => t.id === "a")?.status, "working");

    // Clearing expired rate limit preserves waitingReason, snoozedUntil, snoozeNote
    const preserveExtras: FsmState = {
      paused: true,
      threads: [
        {
          id: "s",
          status: "snoozed",
          waitingReason: "w",
          snoozedUntil: FUTURE,
          snoozeNote: "n",
          rateLimitedUntil: PAST,
          createdAt: 1,
        },
      ],
    };
    const preserved = transitionThread(preserveExtras, { type: "pause_project" }, NOW).nextState.threads[0];
    assert.equal(preserved?.rateLimitedUntil, undefined);
    assert.equal(preserved?.waitingReason, "w");
    assert.equal(preserved?.snoozedUntil, FUTURE);
    assert.equal(preserved?.snoozeNote, "n");
  });

  it("handles rate-limited queued threads without consuming concurrency slots", () => {
    const state: FsmState = {
      paused: false,
      maxConcurrentThreads: 1,
      threads: [
        { id: "rl", status: "queued", rateLimitedUntil: FUTURE, createdAt: 1 },
        { id: "normal", status: "queued", createdAt: 2 },
      ],
    };
    const res = transitionThread(state, { type: "resume_project" }, NOW);
    assert.equal(res.nextState.threads.find((t) => t.id === "rl")?.status, "working");
    assert.equal(res.nextState.threads.find((t) => t.id === "rl")?.rateLimitedUntil, FUTURE);
    assert.equal(res.nextState.threads.find((t) => t.id === "normal")?.status, "working");
    assert.equal(res.effects.filter((e) => e.type === "start_thread").length, 2);
    assert.deepEqual(checkFsmInvariants(res.nextState, NOW), []);
  });

  it("handles rate_limited future, exact-boundary, and non-finite clearing", () => {
    const base: FsmState = {
      paused: false,
      maxConcurrentThreads: 1,
      threads: [{ id: "a", status: "working", createdAt: 1 }],
    };
    const limited = transitionThread(base, { type: "rate_limited", threadID: "a", until: FUTURE }, NOW).nextState;
    assert.equal(limited.threads[0]?.rateLimitedUntil, FUTURE);

    const clearedAtNow = transitionThread(limited, { type: "rate_limited", threadID: "a", until: NOW }, NOW).nextState;
    assert.equal(clearedAtNow.threads[0]?.rateLimitedUntil, undefined);

    const limited2 = transitionThread(clearedAtNow, { type: "rate_limited", threadID: "a", until: FUTURE }, NOW).nextState;
    const clearedNonFinite = transitionThread(
      limited2,
      { type: "rate_limited", threadID: "a", until: Number.NaN },
      NOW,
    ).nextState;
    assert.equal(clearedNonFinite.threads[0]?.rateLimitedUntil, undefined);

    // Rate-limited clearing when another active worker holds the only slot demotes the cleared thread
    const crowded: FsmState = {
      paused: false,
      maxConcurrentThreads: 1,
      threads: [
        { id: "a", status: "working", rateLimitedUntil: FUTURE, createdAt: 1 },
        { id: "b", status: "working", createdAt: 2 },
      ],
    };
    const clearedCrowded = transitionThread(crowded, { type: "rate_limited", threadID: "a", until: PAST }, NOW).nextState;
    assert.equal(clearedCrowded.threads.find((t) => t.id === "a")?.status, "queued");
    assert.equal(clearedCrowded.threads.find((t) => t.id === "b")?.status, "working");

    // Ignored when thread is not working
    const idleState: FsmState = {
      paused: false,
      threads: [{ id: "i", status: "idle", createdAt: 1 }],
    };
    assert.equal(
      transitionThread(idleState, { type: "rate_limited", threadID: "i", until: FUTURE }, NOW).nextState.threads[0]?.rateLimitedUntil,
      undefined,
    );
  });

  it("handles execution_started, execution_succeeded, and execution_failed", () => {
    // execution_started respects maxConcurrentThreads boundary
    const fullState: FsmState = {
      paused: false,
      maxConcurrentThreads: 1,
      threads: [
        { id: "w", status: "working", createdAt: 1 },
        { id: "i", status: "idle", createdAt: 2 },
      ],
    };
    const blocked = transitionThread(fullState, { type: "execution_started", threadID: "i" }, NOW).nextState;
    assert.equal(blocked.threads.find((t) => t.id === "i")?.status, "queued");

    // execution_started on already active working thread stays working
    const alreadyActive = transitionThread(fullState, { type: "execution_started", threadID: "w" }, NOW).nextState;
    assert.equal(alreadyActive.threads.find((t) => t.id === "w")?.status, "working");

    // execution_started clears rateLimitedUntil and prefers demotion if crowded
    const rlCrowded: FsmState = {
      paused: false,
      maxConcurrentThreads: 1,
      threads: [
        { id: "rl", status: "working", rateLimitedUntil: FUTURE, createdAt: 1 },
        { id: "w", status: "working", createdAt: 2 },
      ],
    };
    const rlStarted = transitionThread(rlCrowded, { type: "execution_started", threadID: "rl" }, NOW).nextState;
    assert.equal(rlStarted.threads.find((t) => t.id === "rl")?.status, "queued");
    assert.equal(rlStarted.threads.find((t) => t.id === "w")?.status, "working");

    // execution_succeeded verifyRequired preserves active rateLimitedUntil
    const rlWorking: FsmState = {
      paused: false,
      threads: [{ id: "a", status: "working", rateLimitedUntil: FUTURE, createdAt: 1 }],
    };
    const verifyRes = transitionThread(
      rlWorking,
      { type: "execution_succeeded", threadID: "a", hasPr: false, verifyRequired: true },
      NOW,
    );
    assert.equal(verifyRes.nextState.threads[0]?.status, "working");
    assert.equal(verifyRes.nextState.threads[0]?.rateLimitedUntil, FUTURE);
    assert.deepEqual(verifyRes.effects, [{ type: "run_verify", threadID: "a" }]);

    // execution_succeeded without PR -> idle, with PR -> ready_for_review
    const idleDone = transitionThread(
      { paused: false, threads: [{ id: "a", status: "working", createdAt: 1 }] },
      { type: "execution_succeeded", threadID: "a", hasPr: false, verifyRequired: false },
      NOW,
    );
    assert.equal(idleDone.nextState.threads[0]?.status, "idle");
    assert.deepEqual(idleDone.effects, [{ type: "notify_coordinator", threadID: "a", reason: "completed" }]);

    const prDone = transitionThread(
      { paused: false, threads: [{ id: "a", status: "working", createdAt: 1 }] },
      { type: "execution_succeeded", threadID: "a", hasPr: true, verifyRequired: false },
      NOW,
    );
    assert.equal(prDone.nextState.threads[0]?.status, "ready_for_review");
    assert.deepEqual(prDone.effects, [{ type: "notify_coordinator", threadID: "a", reason: "ready_for_review" }]);

    // execution_failed canEscalate clears rate limit and escalates
    const escRes = transitionThread(rlWorking, { type: "execution_failed", threadID: "a", canEscalate: true }, NOW);
    assert.equal(escRes.nextState.threads[0]?.status, "working");
    assert.equal(escRes.nextState.threads[0]?.rateLimitedUntil, undefined);
    assert.deepEqual(escRes.effects, [{ type: "escalate_thread", threadID: "a" }]);

    // execution_failed canEscalate on rate-limited thread demotes it (not newer active worker)
    const escCrowded: FsmState = {
      paused: false,
      maxConcurrentThreads: 1,
      threads: [
        { id: "rl", status: "working", rateLimitedUntil: FUTURE, createdAt: 1 },
        { id: "w", status: "working", createdAt: 2 },
      ],
    };
    const escCrowdedRes = transitionThread(
      escCrowded,
      { type: "execution_failed", threadID: "rl", canEscalate: true },
      NOW,
    );
    assert.equal(escCrowdedRes.nextState.threads.find((t) => t.id === "rl")?.status, "queued");
    assert.equal(escCrowdedRes.nextState.threads.find((t) => t.id === "w")?.status, "working");
    assert.deepEqual(escCrowdedRes.effects, [{ type: "escalate_thread", threadID: "rl" }]);

    // execution_failed non-escalatable -> waiting_on_you
    const failRes = transitionThread(
      { paused: false, threads: [{ id: "a", status: "working", createdAt: 1 }] },
      { type: "execution_failed", threadID: "a", canEscalate: false },
      NOW,
    );
    assert.equal(failRes.nextState.threads[0]?.status, "waiting_on_you");
    assert.equal(failRes.nextState.threads[0]?.waitingReason, "Execution failed");
    assert.deepEqual(failRes.effects, [{ type: "notify_coordinator", threadID: "a", reason: "execution_failed" }]);
  });

  it("handles permission_asked, permission_replied, snooze, unsnooze, snooze_expired, resolve, reopen, and pr_updated", () => {
    // permission_asked defaults blank reason and ignores idle
    const blankPerm = transitionThread(
      { paused: false, threads: [{ id: "a", status: "working", createdAt: 1 }] },
      { type: "permission_asked", threadID: "a", reason: "   " },
      NOW,
    );
    assert.equal(blankPerm.nextState.threads[0]?.waitingReason, "Permission required");
    assert.deepEqual(blankPerm.effects, [{ type: "notify_coordinator", threadID: "a", reason: "permission_asked" }]);

    const ignoredPerm = transitionThread(
      { paused: false, threads: [{ id: "a", status: "idle", createdAt: 1 }] },
      { type: "permission_asked", threadID: "a", reason: "no" },
      NOW,
    );
    assert.equal(ignoredPerm.nextState.threads[0]?.status, "idle");
    assert.deepEqual(ignoredPerm.effects, []);

    const landingPerm = transitionThread(
      { paused: false, threads: [{ id: "a", status: "landing", createdAt: 1 }] },
      { type: "permission_asked", threadID: "a", reason: "merge?" },
      NOW,
    );
    assert.equal(landingPerm.nextState.threads[0]?.status, "waiting_on_you");
    assert.equal(landingPerm.nextState.threads[0]?.waitingReason, "merge?");

    // permission_replied promotes when unpaused and stays queued when paused
    const repliedPaused = transitionThread(
      { paused: true, threads: [{ id: "a", status: "waiting_on_you", waitingReason: "x", createdAt: 1 }] },
      { type: "permission_replied", threadID: "a" },
      NOW,
    );
    assert.equal(repliedPaused.nextState.threads[0]?.status, "queued");

    const repliedActive = transitionThread(
      { paused: false, threads: [{ id: "a", status: "waiting_on_you", waitingReason: "x", createdAt: 1 }] },
      { type: "permission_replied", threadID: "a" },
      NOW,
    );
    assert.equal(repliedActive.nextState.threads[0]?.status, "working");

    // snooze ignores non-finite until and trims note
    const nonFiniteSnooze = transitionThread(
      { paused: false, threads: [{ id: "a", status: "idle", createdAt: 1 }] },
      { type: "snooze", threadID: "a", until: Number.POSITIVE_INFINITY },
      NOW,
    );
    assert.equal(nonFiniteSnooze.nextState.threads[0]?.status, "idle");

    const snoozedWithNote = transitionThread(
      { paused: false, threads: [{ id: "a", status: "idle", createdAt: 1 }] },
      { type: "snooze", threadID: "a", until: NOW, note: "  ping me  " },
      NOW,
    );
    assert.equal(snoozedWithNote.nextState.threads[0]?.snoozeNote, "ping me");

    // snooze_expired boundary: === now triggers with note
    const expiredNote = transitionThread(snoozedWithNote.nextState, { type: "snooze_expired", threadID: "a" }, NOW);
    assert.equal(expiredNote.nextState.threads[0]?.status, "waiting_on_you");
    assert.equal(expiredNote.nextState.threads[0]?.waitingReason, "Reminder: ping me");
    assert.deepEqual(expiredNote.effects, [{ type: "notify_coordinator", threadID: "a", reason: "Reminder: ping me" }]);

    // snooze_expired without note uses default message, future does not trigger
    const futureSnooze = transitionThread(
      { paused: false, threads: [{ id: "a", status: "idle", createdAt: 1 }] },
      { type: "snooze", threadID: "a", until: FUTURE, note: "   " },
      NOW,
    );
    assert.equal(futureSnooze.nextState.threads[0]?.snoozeNote, undefined);
    const notExpired = transitionThread(futureSnooze.nextState, { type: "snooze_expired", threadID: "a" }, NOW);
    assert.equal(notExpired.nextState.threads[0]?.status, "snoozed");

    const expiredDefault = transitionThread(
      { paused: false, threads: [{ id: "a", status: "snoozed", snoozedUntil: NOW, createdAt: 1 }] },
      { type: "snooze_expired", threadID: "a" },
      NOW,
    );
    assert.equal(expiredDefault.nextState.threads[0]?.waitingReason, "Snooze expired");
    assert.deepEqual(expiredDefault.effects, [{ type: "notify_coordinator", threadID: "a", reason: "Snooze expired" }]);

    // unsnooze only from snoozed
    assert.equal(
      transitionThread(futureSnooze.nextState, { type: "unsnooze", threadID: "a" }, NOW).nextState.threads[0]?.status,
      "idle",
    );
    assert.equal(
      transitionThread(
        { paused: false, threads: [{ id: "a", status: "working", createdAt: 1 }] },
        { type: "unsnooze", threadID: "a" },
        NOW,
      ).nextState.threads[0]?.status,
      "working",
    );

    // reopen only from resolved
    assert.equal(
      transitionThread(
        { paused: false, threads: [{ id: "a", status: "resolved", createdAt: 1 }] },
        { type: "reopen", threadID: "a" },
        NOW,
      ).nextState.threads[0]?.status,
      "idle",
    );
    assert.equal(
      transitionThread(
        { paused: false, threads: [{ id: "a", status: "waiting_on_you", waitingReason: "x", createdAt: 1 }] },
        { type: "reopen", threadID: "a" },
        NOW,
      ).nextState.threads[0]?.status,
      "waiting_on_you",
    );

    // pr_updated transitions including passing ignored when working
    const passingWorking = transitionThread(
      { paused: false, threads: [{ id: "a", status: "working", createdAt: 1 }] },
      { type: "pr_updated", threadID: "a", state: "OPEN", checkStatus: "passing" },
      NOW,
    );
    assert.equal(passingWorking.nextState.threads[0]?.status, "working");

    const passingIdle = transitionThread(
      { paused: false, threads: [{ id: "a", status: "idle", createdAt: 1 }] },
      { type: "pr_updated", threadID: "a", state: "OPEN", checkStatus: "passing" },
      NOW,
    );
    assert.equal(passingIdle.nextState.threads[0]?.status, "ready_for_review");

    const failing = transitionThread(
      { paused: false, threads: [{ id: "a", status: "ready_for_review", createdAt: 1 }] },
      { type: "pr_updated", threadID: "a", state: "OPEN", checkStatus: "failing" },
      NOW,
    );
    assert.equal(failing.nextState.threads[0]?.status, "waiting_on_you");
    assert.equal(failing.nextState.threads[0]?.waitingReason, "CI failing");
    assert.deepEqual(failing.effects, [{ type: "notify_coordinator", threadID: "a", reason: "ci_failing" }]);

    const landing = transitionThread(
      { paused: false, threads: [{ id: "a", status: "ready_for_review", createdAt: 1 }] },
      { type: "pr_updated", threadID: "a", state: "OPEN", checkStatus: "pending", mergeQueue: true },
      NOW,
    );
    assert.equal(landing.nextState.threads[0]?.status, "landing");

    const closed = transitionThread(landing.nextState, { type: "pr_updated", threadID: "a", state: "CLOSED", checkStatus: "unknown" }, NOW);
    assert.equal(closed.nextState.threads[0]?.status, "idle");

    const merged = transitionThread(landing.nextState, { type: "pr_updated", threadID: "a", state: "MERGED", checkStatus: "passing" }, NOW);
    assert.equal(merged.nextState.threads[0]?.status, "resolved");
  });

  it("handles dependency satisfaction with idle, ready_for_review, resolved, and non-finite rate limits", () => {
    const satisfiedStatuses: readonly ThreadStatus[] = ["idle", "ready_for_review", "resolved"];
    for (const satStatus of satisfiedStatuses) {
      const state: FsmState = {
        paused: true,
        threads: [
          { id: "dep", status: satStatus, createdAt: 1 },
          { id: "child", status: "queued", dependsOn: ["dep"], createdAt: 2 },
        ],
      };
      const drained = transitionThread(state, { type: "resume_project" }, NOW);
      assert.equal(drained.nextState.threads.find((t) => t.id === "child")?.status, "working");
    }

    const nonFiniteRl: FsmState = {
      paused: true,
      threads: [{ id: "a", status: "working", rateLimitedUntil: Number.POSITIVE_INFINITY, createdAt: 1 }],
    };
    const cleared = transitionThread(nonFiniteRl, { type: "resume_project" }, NOW);
    assert.equal(cleared.nextState.threads[0]?.rateLimitedUntil, undefined);
  });
});
