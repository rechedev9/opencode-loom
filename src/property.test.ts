import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { assertStrictJsonValue, stripUndefinedJson } from "./rpc-sanitize.ts";
import { ProjectStore } from "./store.ts";
import type {
  ArtifactRecord,
  ContextItem,
  MemoryEntry,
  ProjectRecord,
  ProjectSnapshot,
  ThreadPrInfo,
  ThreadRecord,
  ThreadStatus,
} from "./types.ts";

const THREAD_STATUSES: readonly ThreadStatus[] = [
  "waiting_on_you",
  "ready_for_review",
  "working",
  "landing",
  "queued",
  "idle",
  "snoozed",
  "resolved",
];

const CONTEXT_KINDS: readonly ContextItem["kind"][] = ["repo", "folder", "file", "url"];
const PR_STATES: readonly ThreadPrInfo["state"][] = ["OPEN", "MERGED", "CLOSED"];
const PR_CHECK_STATUSES: readonly ThreadPrInfo["checkStatus"][] = [
  "passing",
  "failing",
  "pending",
  "unknown",
];
const MODEL_TIERS: readonly NonNullable<ThreadRecord["tier"]>[] = ["fast", "standard", "heavy"];

interface Prng {
  next(): number;
  int(maxExclusive: number): number;
  bool(probability?: number): boolean;
  pick<T>(items: readonly T[]): T;
}

function createMulberry32(seed: number): Prng {
  let state = seed >>> 0;
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int(maxExclusive: number): number {
      return Math.floor(next() * maxExclusive);
    },
    bool(probability = 0.5): boolean {
      return next() < probability;
    },
    pick<T>(items: readonly T[]): T {
      const idx = Math.floor(next() * items.length);
      return items[idx];
    },
  };
}

async function withTempDir(
  prefix: string,
  run: (dir: string) => Promise<void>,
): Promise<void> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  try {
    await run(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}

function makeBaseProject(id: string, overrides: Partial<ProjectRecord> = {}): ProjectRecord {
  return {
    id,
    name: `Project ${id}`,
    goal: `Goal for ${id}`,
    directory: `/workspace/${id}`,
    coordinatorSessionID: `ses_coord_${id}`,
    instructions: "Follow strict checks.",
    pinned: false,
    paused: false,
    contextItems: [],
    memory: [],
    artifacts: [],
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides,
  };
}

function makeBaseThread(
  id: string,
  projectID: string,
  overrides: Partial<ThreadRecord> = {},
): ThreadRecord {
  return {
    id,
    projectID,
    sessionID: `ses_${id}`,
    title: `Thread ${id}`,
    goal: `Goal for ${id}`,
    status: "working",
    subtitle: "Running",
    directory: `/workspace/${projectID}`,
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides,
  };
}

test("1. rpc-sanitize: stripUndefinedJson y assertStrictJsonValue manejan undefined, no finitos, DAGs y ciclos", () => {
  const sharedModel = { providerID: "google", modelID: "neon", variant: undefined };
  const dirty = {
    id: "thr_dirty",
    waitingReason: undefined,
    worktreeDirectory: undefined,
    negZero: -0,
    badNan: Number.NaN,
    badInf: Number.POSITIVE_INFINITY,
    badNegInf: Number.NEGATIVE_INFINITY,
    prInfo: {
      state: "OPEN",
      checkStatus: "passing",
      reviewDecision: undefined,
      failingChecks: [undefined, "lint", "test"],
      checkedAt: 1234,
    },
    tiers: {
      fast: sharedModel,
      standard: sharedModel,
      heavy: undefined,
    },
  };

  assert.throws(
    () => assertStrictJsonValue(dirty, "$"),
    /undefined at \$\.waitingReason/,
  );

  const cleaned = stripUndefinedJson(dirty);
  assertStrictJsonValue(cleaned, "$");

  assert.equal(Object.hasOwn(cleaned, "waitingReason"), false);
  assert.equal(Object.hasOwn(cleaned, "worktreeDirectory"), false);
  assert.equal(Object.hasOwn(cleaned.prInfo, "reviewDecision"), false);
  assert.equal(Object.hasOwn(cleaned.tiers, "heavy"), false);
  assert.equal(Object.hasOwn(cleaned.tiers.fast, "variant"), false);
  assert.equal(Object.is(cleaned.negZero, 0), true);
  assert.equal(cleaned.badNan, 0);
  assert.equal(cleaned.badInf, 0);
  assert.equal(cleaned.badNegInf, 0);
  assert.deepStrictEqual(cleaned.prInfo.failingChecks, [null, "lint", "test"]);
  assert.notEqual(cleaned.tiers.fast, cleaned.tiers.standard);

  // Undefined at root is preserved as undefined.
  assert.equal(stripUndefinedJson(undefined), undefined);

  // Exact path checks in assertStrictJsonValue for every non-JSON type.
  assert.throws(
    () => assertStrictJsonValue({ snapshot: { threads: [{ waitingReason: undefined }] } }),
    /undefined at \$\.snapshot\.threads\[0\]\.waitingReason/,
  );
  assert.throws(
    () => assertStrictJsonValue({ usage: { costUsd: Number.NaN } }),
    /NaN.*at \$\.usage\.costUsd/,
  );
  assert.throws(
    () => assertStrictJsonValue({ metrics: [1, Number.POSITIVE_INFINITY] }),
    /Infinity.*at \$\.metrics\[1\]/,
  );
  assert.throws(
    () => assertStrictJsonValue({ count: 42n }),
    /bigint at \$\.count/,
  );
  assert.throws(
    () => assertStrictJsonValue({ fn: () => 1 }),
    /function at \$\.fn/,
  );
  assert.throws(
    () => assertStrictJsonValue({ tag: Symbol("x") }),
    /symbol at \$\.tag/,
  );
  assert.throws(
    () => assertStrictJsonValue({ created: new Date(0) }),
    /Date at \$\.created/,
  );

  const symKey = Symbol("hidden");
  const withSymKey: Record<PropertyKey, unknown> = { ok: true, [symKey]: 1 };
  assert.throws(
    () => assertStrictJsonValue(withSymKey),
    /symbol keys.*Symbol\(hidden\)/,
  );

  const cyclic: Record<string, unknown> = { name: "root" };
  cyclic.self = cyclic;
  assert.throws(
    () => assertStrictJsonValue(cyclic),
    /Circular reference.*at \$\.self/,
  );
  assert.throws(
    () => stripUndefinedJson(cyclic),
    TypeError,
  );

  // Non-cyclic shared references (DAG) are valid strict JSON.
  const leaf = { ok: true };
  assertStrictJsonValue({ left: leaf, right: leaf });
});

test("2. ProjectStore: aislamiento de caché frente a mutaciones externas y escrituras rápidas <1ms del mismo tamaño", async () => {
  await withTempDir("opencode-projects-prop-iso-", async (dir) => {
    const filePath = path.join(dir, "state.json");
    const storeA = new ProjectStore(filePath);
    const storeB = new ProjectStore(filePath);

    const inputProject = makeBaseProject("proj_iso", {
      verifyCommand: undefined,
      maxConcurrentThreads: undefined,
      memory: [{ key: "k1", content: "v1", updatedAt: 10, updatedBySessionID: undefined }],
    });
    await storeA.saveProject(inputProject);

    // Mutating the caller's input object after save must not corrupt cache.
    Reflect.set(inputProject, "name", "MUTATED_INPUT");
    const loadedProj = await storeA.getProject("proj_iso");
    assert.ok(loadedProj);
    assertStrictJsonValue(loadedProj);
    assert.equal(loadedProj.name, "Project proj_iso");
    assert.equal(Object.hasOwn(loadedProj, "verifyCommand"), false);
    assert.equal(Object.hasOwn(loadedProj.memory[0], "updatedBySessionID"), false);

    // Mutating returned objects from read/mutate methods must not corrupt cache.
    Reflect.set(loadedProj, "name", "MUTATED_RETURN");
    const afterReadMut = await storeA.getProject("proj_iso");
    assert.equal(afterReadMut?.name, "Project proj_iso");

    await storeA.saveThread(
      makeBaseThread("thr_iso", "proj_iso", {
        waitingReason: "needs approval",
        worktreeDirectory: undefined,
      }),
    );
    const mutatedThread = await storeA.mutateThread("thr_iso", (current) => {
      Reflect.set(current, "title", "IN_PLACE_MUTATION");
      return {
        ...current,
        title: "Clean Update",
        waitingReason: undefined,
      };
    });
    assert.ok(mutatedThread);
    assertStrictJsonValue(mutatedThread);
    assert.equal(Object.hasOwn(mutatedThread, "waitingReason"), false);
    Reflect.set(mutatedThread, "title", "MUTATED_AFTER_RETURN");

    const cachedSnap = await storeA.getSnapshot("proj_iso");
    assert.ok(cachedSnap);
    assertStrictJsonValue(cachedSnap);
    assert.equal(cachedSnap.threads[0].title, "Clean Update");
    assert.equal(Object.hasOwn(cachedSnap.threads[0], "waitingReason"), false);

    // Rapid <1ms same-byte-size writes between two ProjectStore instances.
    await storeB.getProject("proj_iso");
    for (let i = 0; i < 40; i += 1) {
      const tag = String(i).padStart(4, "0");
      await storeA.mutateThread("thr_iso", (current) => ({
        ...current,
        title: `Task ${tag}`,
        updatedAt: 2000 + i,
      }));
      const seenByB = await storeB.findThreadBySession("ses_thr_iso");
      assert.ok(seenByB);
      assert.equal(seenByB.title, `Task ${tag}`);
      assertStrictJsonValue(seenByB);
    }

    // Rapid <1ms same-byte-size atomic-rename external writes (bypassing ProjectStore epoch).
    const baseStateRaw = await fs.readFile(filePath, "utf8");
    const baseState: unknown = JSON.parse(baseStateRaw);
    assert.ok(typeof baseState === "object" && baseState !== null);
    for (let i = 0; i < 30; i += 1) {
      const tag = String(i).padStart(4, "0");
      const nextState = stripUndefinedJson(baseState);
      const threadsObj = Reflect.get(nextState, "threads");
      assert.ok(typeof threadsObj === "object" && threadsObj !== null);
      const thrObj = Reflect.get(threadsObj, "thr_iso");
      assert.ok(typeof thrObj === "object" && thrObj !== null);
      Reflect.set(thrObj, "title", `Ext  ${tag}`);
      Reflect.set(thrObj, "updatedAt", 3000 + i);
      const tmp = path.join(dir, `ext-${i}.tmp`);
      await fs.writeFile(tmp, JSON.stringify(nextState, null, 2), "utf8");
      await fs.rename(tmp, filePath);

      const seenByA = await storeA.findThreadBySession("ses_thr_iso");
      assert.ok(seenByA);
      assert.equal(seenByA.title, `Ext  ${tag}`);
    }

    // Concurrent reads + writes stay linearizable and strict JSON.
    const concurrentOps: Promise<unknown>[] = [];
    for (let i = 0; i < 30; i += 1) {
      concurrentOps.push(
        storeA.mutateThread("thr_iso", (current) => ({
          ...current,
          subtitle: `Step ${i}`,
          waitingReason: i % 2 === 0 ? undefined : `Wait ${i}`,
          updatedAt: 4000 + i,
        })),
      );
      concurrentOps.push(
        storeA.getSnapshot("proj_iso").then((snap) => {
          if (snap) assertStrictJsonValue(snap);
        }),
      );
      concurrentOps.push(
        storeB.findThreadBySession("ses_thr_iso").then((thr) => {
          if (thr) assertStrictJsonValue(thr);
        }),
      );
    }
    await Promise.all(concurrentOps);

    const fresh = new ProjectStore(filePath);
    assert.deepStrictEqual(await storeA.getSnapshot("proj_iso"), await fresh.getSnapshot("proj_iso"));
    assert.deepStrictEqual(await storeB.getSnapshot("proj_iso"), await fresh.getSnapshot("proj_iso"));
  });
});

test("3. Property-based testing determinista (Mulberry32, 450 operaciones): JSON estricto, equivalencia caché/disco e índices O(1)", async () => {
  await withTempDir("opencode-projects-prop-fuzz-", async (dir) => {
    const filePath = path.join(dir, "state.json");
    const store = new ProjectStore(filePath);
    const rng = createMulberry32(0x5eed2026);

    const projectPool = Array.from({ length: 8 }, (_, idx) => `proj_${idx}`);
    const threadPool = Array.from({ length: 36 }, (_, idx) => `thr_${idx}`);
    const coordSessionPool = Array.from({ length: 10 }, (_, idx) => `ses_coord_${idx}`);
    const workerSessionPool = Array.from({ length: 40 }, (_, idx) => `ses_worker_${idx}`);
    const memoryKeyPool = ["alpha", "beta", "gamma", "delta", "epsilon", "zeta"];
    const artifactPool = ["art_0", "art_1", "art_2", "art_3", "art_4"];
    const contextPool = ["ctx_0", "ctx_1", "ctx_2", "ctx_3", "ctx_4"];

    const opCounts = new Map<string, number>();
    const bumpOp = (name: string) => {
      opCounts.set(name, (opCounts.get(name) ?? 0) + 1);
    };

    let logicalTime = 10_000;
    const nextTimestamp = (): number => {
      logicalTime += rng.int(5);
      return logicalTime;
    };

    const makeRandomPrInfo = (): ThreadPrInfo | undefined => {
      if (rng.bool(0.4)) return undefined;
      return {
        state: rng.pick(PR_STATES),
        checkStatus: rng.pick(PR_CHECK_STATUSES),
        reviewDecision: rng.bool() ? undefined : rng.pick(["APPROVED", "CHANGES_REQUESTED"]),
        mergeQueue: rng.bool() ? undefined : rng.bool(),
        title: rng.bool() ? undefined : `PR #${rng.int(999)}`,
        headSha: rng.bool() ? undefined : `sha_${rng.int(99999)}`,
        failingChecks: rng.bool() ? undefined : ["typecheck"],
        checkedAt: nextTimestamp(),
      };
    };

    const verifyInvariants = async (step: number): Promise<void> => {
      const fresh = new ProjectStore(filePath);

      const cachedProjects = await store.listProjects();
      const freshProjects = await fresh.listProjects();
      const cachedAllThreads = await store.listAllThreads();
      const freshAllThreads = await fresh.listAllThreads();
      const cachedSummaries = await store.listSummaries();
      const freshSummaries = await fresh.listSummaries();

      // (a) Strict JSON validation on all primary read outputs.
      assertStrictJsonValue(cachedProjects, `step[${step}].listProjects`);
      assertStrictJsonValue(cachedAllThreads, `step[${step}].listAllThreads`);
      assertStrictJsonValue(cachedSummaries, `step[${step}].listSummaries`);

      // (b) Cached instance matches fresh instance reading from disk 100%.
      assert.deepStrictEqual(cachedProjects, freshProjects, `listProjects mismatch at step ${step}`);
      assert.deepStrictEqual(cachedAllThreads, freshAllThreads, `listAllThreads mismatch at step ${step}`);
      assert.deepStrictEqual(cachedSummaries, freshSummaries, `listSummaries mismatch at step ${step}`);

      for (const project of cachedProjects) {
        const cachedSnap = await store.getSnapshot(project.id);
        const freshSnap = await fresh.getSnapshot(project.id);
        assert.ok(cachedSnap, `missing snapshot for ${project.id} at step ${step}`);
        assertStrictJsonValue(cachedSnap, `step[${step}].getSnapshot(${project.id})`);
        assert.deepStrictEqual(cachedSnap, freshSnap, `getSnapshot mismatch for ${project.id} at step ${step}`);

        // (c) O(1) listThreads matches full scan.
        const indexedThreads = await store.listThreads(project.id);
        const scannedThreads = cachedAllThreads.filter((t) => t.projectID === project.id);
        assert.deepStrictEqual(indexedThreads, scannedThreads, `listThreads mismatch for ${project.id} at step ${step}`);
      }

      assert.deepStrictEqual(await store.listThreads("proj_missing_sentinel"), []);
      assert.equal(await store.getSnapshot("proj_missing_sentinel"), undefined);

      // (c) O(1) findThreadBySession and findProjectBySession match full scan.
      const candidateSessions = new Set<string>(["", "ses_unknown_sentinel"]);
      for (const p of cachedProjects) {
        if (p.coordinatorSessionID) candidateSessions.add(p.coordinatorSessionID);
      }
      for (const t of cachedAllThreads) {
        if (t.sessionID) candidateSessions.add(t.sessionID);
      }

      const projectByID = new Map(cachedProjects.map((p) => [p.id, p]));
      for (const sid of candidateSessions) {
        const expectedThread =
          sid.length === 0 ? undefined : cachedAllThreads.find((t) => t.sessionID === sid);
        const actualThread = await store.findThreadBySession(sid);
        if (actualThread !== undefined) {
          assertStrictJsonValue(actualThread, `step[${step}].findThreadBySession(${sid})`);
        }
        assert.deepStrictEqual(
          actualThread,
          expectedThread,
          `findThreadBySession mismatch for "${sid}" at step ${step}`,
        );

        let expectedProject: ProjectRecord | undefined;
        if (sid.length > 0) {
          const coordProj = cachedProjects.find((p) => p.coordinatorSessionID === sid);
          if (coordProj) {
            expectedProject = coordProj;
          } else if (expectedThread) {
            expectedProject = projectByID.get(expectedThread.projectID);
          }
        }
        const actualProject = await store.findProjectBySession(sid);
        if (actualProject !== undefined) {
          assertStrictJsonValue(actualProject, `step[${step}].findProjectBySession(${sid})`);
        }
        assert.deepStrictEqual(
          actualProject,
          expectedProject,
          `findProjectBySession mismatch for "${sid}" at step ${step}`,
        );
      }
    };

    const totalSteps = 450;
    for (let step = 1; step <= totalSteps; step += 1) {
      const opIndex = step <= 11 ? step - 1 : rng.int(11);

      if (opIndex === 0) {
        bumpOp("saveProject");
        const id = rng.pick(projectPool);
        const project = makeBaseProject(id, {
          name: `Proj ${id} #${step}`,
          coordinatorSessionID: rng.pick(coordSessionPool),
          pinned: rng.bool(0.35),
          paused: rng.bool(0.25),
          maxConcurrentThreads: rng.bool() ? undefined : 1 + rng.int(6),
          verifyCommand: rng.bool() ? undefined : "pnpm test",
          verifyTimeoutMs: rng.bool(0.2) ? Number.NaN : rng.bool() ? undefined : 30_000,
          autoFixCi: rng.bool() ? undefined : rng.bool(),
          autoEscalateTier: rng.bool() ? undefined : rng.bool(),
          modelTiers: rng.bool()
            ? undefined
            : {
                fast: rng.bool()
                  ? undefined
                  : { providerID: "google", modelID: "fast", variant: rng.bool() ? undefined : "low" },
                standard: { providerID: "google", modelID: "std", variant: undefined },
                heavy: undefined,
              },
          createdAt: 1000,
          updatedAt: nextTimestamp(),
        });
        await store.saveProject(project);
      } else if (opIndex === 1) {
        bumpOp("mutateProject");
        const id = rng.pick(projectPool);
        const res = await store.mutateProject(id, (current) => {
          if (rng.bool(0.15)) return undefined;
          return {
            ...current,
            pinned: rng.bool() ? !current.pinned : current.pinned,
            paused: rng.bool() ? !current.paused : current.paused,
            verifyCommand: rng.bool() ? undefined : `cmd_${step}`,
            maxConcurrentThreads: rng.bool() ? undefined : 2 + rng.int(4),
            coordinatorModel: rng.bool()
              ? undefined
              : { providerID: "openai", modelID: "gpt-5", variant: rng.bool() ? undefined : "high" },
            updatedAt: nextTimestamp(),
          };
        });
        if (res !== undefined) assertStrictJsonValue(res, `step[${step}].mutateProject`);
      } else if (opIndex === 2) {
        bumpOp("deleteProject");
        const id = rng.pick(projectPool);
        await store.deleteProject(id);
      } else if (opIndex === 3) {
        bumpOp("saveThread");
        const id = rng.pick(threadPool);
        const projectID = rng.pick(projectPool);
        const thread = makeBaseThread(id, projectID, {
          sessionID: rng.bool(0.1) ? "" : rng.pick(workerSessionPool),
          title: `Thread ${id} s${step}`,
          status: rng.pick(THREAD_STATUSES),
          subtitle: `Sub ${step}`,
          waitingReason: rng.bool(0.6) ? undefined : `Waiting reason ${step}`,
          worktreeDirectory: rng.bool(0.5) ? undefined : `/wt/${id}`,
          branch: rng.bool(0.5) ? undefined : `feat/${id}`,
          prUrl: rng.bool(0.6) ? undefined : `https://example.test/pr/${step}`,
          prNumber: rng.bool(0.6) ? undefined : step,
          prInfo: makeRandomPrInfo(),
          tier: rng.bool(0.5) ? undefined : rng.pick(MODEL_TIERS),
          isolate: rng.bool(0.5) ? undefined : rng.bool(),
          dependsOn: rng.bool(0.6) ? undefined : [rng.pick(threadPool)],
          snoozedUntil: rng.bool(0.7) ? undefined : nextTimestamp() + 60_000,
          snoozeNote: rng.bool(0.7) ? undefined : `Note ${step}`,
          touchedFiles: rng.bool(0.5) ? undefined : [`src/f_${rng.int(10)}.ts`],
          collisions: rng.bool(0.7)
            ? undefined
            : [
                {
                  filePath: `src/f_${rng.int(5)}.ts`,
                  otherThreadID: rng.pick(threadPool),
                  otherThreadTitle: "Sibling",
                  detectedAt: nextTimestamp(),
                },
              ],
          rateLimitedUntil: rng.bool(0.8) ? undefined : nextTimestamp() + 5000,
          verifyAttempts: rng.bool(0.5) ? undefined : rng.int(3),
          usage: rng.bool(0.5)
            ? undefined
            : {
                inputTokens: rng.int(5000),
                outputTokens: rng.int(2000),
                costUsd: rng.bool(0.15) ? Number.POSITIVE_INFINITY : rng.int(100) / 100,
              },
          lastReportedSummary: rng.bool(0.5) ? undefined : `Summary ${step}`,
          updatedAt: nextTimestamp(),
        });
        await store.saveThread(thread);
      } else if (opIndex === 4) {
        bumpOp("mutateThread");
        const id = rng.pick(threadPool);
        const res = await store.mutateThread(id, (current) => {
          if (rng.bool(0.15)) return undefined;
          return {
            ...current,
            status: rng.pick(THREAD_STATUSES),
            sessionID: rng.bool(0.25) ? rng.pick(workerSessionPool) : current.sessionID,
            waitingReason: undefined,
            worktreeDirectory: undefined,
            collisions: undefined,
            rateLimitedUntil: undefined,
            verifyAttempts: rng.bool() ? undefined : (current.verifyAttempts ?? 0) + 1,
            prInfo: makeRandomPrInfo(),
            updatedAt: nextTimestamp(),
          };
        });
        if (res !== undefined) assertStrictJsonValue(res, `step[${step}].mutateThread`);
      } else if (opIndex === 5) {
        bumpOp("deleteThreads");
        const count = 1 + rng.int(4);
        const ids: string[] = [];
        for (let k = 0; k < count; k += 1) {
          ids.push(rng.bool(0.2) ? `thr_missing_${k}` : rng.pick(threadPool));
        }
        const deleted = await store.deleteThreads(ids);
        assertStrictJsonValue(deleted, `step[${step}].deleteThreads`);
      } else if (opIndex === 6) {
        bumpOp("upsertMemory");
        const projectID = rng.pick(projectPool);
        const entry: MemoryEntry = {
          key: rng.pick(memoryKeyPool),
          content: `Memory content ${step}`,
          updatedAt: nextTimestamp(),
          updatedBySessionID: rng.bool() ? undefined : rng.pick(workerSessionPool),
        };
        const res = await store.upsertMemory(projectID, entry);
        if (res !== undefined) assertStrictJsonValue(res, `step[${step}].upsertMemory`);
      } else if (opIndex === 7) {
        bumpOp("removeMemory");
        const projectID = rng.pick(projectPool);
        const res = await store.removeMemory(projectID, rng.pick(memoryKeyPool));
        if (res !== undefined) assertStrictJsonValue(res, `step[${step}].removeMemory`);
      } else if (opIndex === 8) {
        bumpOp("addArtifact");
        const projectID = rng.pick(projectPool);
        const artID = rng.pick(artifactPool);
        const artifact: ArtifactRecord = {
          id: artID,
          title: `Artifact ${artID} #${step}`,
          path: `docs/${artID}.md`,
          summary: `Summary ${step}`,
          threadSessionID: rng.bool() ? undefined : rng.pick(workerSessionPool),
          createdAt: 1000,
          updatedAt: nextTimestamp(),
        };
        const res = await store.addArtifact(projectID, artifact);
        if (res !== undefined) assertStrictJsonValue(res, `step[${step}].addArtifact`);
      } else if (opIndex === 9) {
        bumpOp("addContextItem");
        const projectID = rng.pick(projectPool);
        const ctxID = rng.pick(contextPool);
        const item: ContextItem = {
          id: ctxID,
          kind: rng.pick(CONTEXT_KINDS),
          label: `Context ${ctxID}`,
          target: `/ctx/${ctxID}`,
          addedAt: nextTimestamp(),
        };
        const res = await store.addContextItem(projectID, item);
        if (res !== undefined) assertStrictJsonValue(res, `step[${step}].addContextItem`);
      } else {
        bumpOp("removeContextItem");
        const projectID = rng.pick(projectPool);
        const res = await store.removeContextItem(projectID, rng.pick(contextPool));
        if (res !== undefined) assertStrictJsonValue(res, `step[${step}].removeContextItem`);
      }

      if (step % 15 === 0 || step === totalSteps) {
        await verifyInvariants(step);
      }
    }

    assert.equal(opCounts.size, 11, "All 11 store mutation operations must be exercised");
    let totalOps = 0;
    for (const count of opCounts.values()) {
      assert.ok(count > 0);
      totalOps += count;
    }
    assert.equal(totalOps, totalSteps);
  });
});

test("4. Escalabilidad: 20 proyectos x 100 hilos (2.000 hilos) con búsquedas cacheadas O(1) y sanitizado JSON <50ms", async () => {
  await withTempDir("opencode-projects-scale-", async (dir) => {
    const filePath = path.join(dir, "state.json");
    const projects: Record<string, ProjectRecord> = {};
    const threads: Record<string, ThreadRecord> = {};
    const dirtyThreadsForSanitizeBench: ThreadRecord[] = [];

    const projectCount = 20;
    const threadsPerProject = 100;

    for (let p = 0; p < projectCount; p += 1) {
      const projectID = `proj_${String(p).padStart(2, "0")}`;
      projects[projectID] = makeBaseProject(projectID, {
        name: `Scale Project ${p}`,
        pinned: p < 4,
        paused: p % 5 === 0,
        updatedAt: 100_000 + p,
        memory: [
          { key: "rule-a", content: "Keep strict JSON", updatedAt: 100_000 + p },
          { key: "rule-b", content: "No casts", updatedAt: 100_000 + p },
        ],
        artifacts: [
          {
            id: `art_${p}`,
            title: `Plan ${p}`,
            path: `docs/plan-${p}.md`,
            summary: `Summary for ${p}`,
            createdAt: 100_000,
            updatedAt: 100_000 + p,
          },
        ],
      });

      for (let t = 0; t < threadsPerProject; t += 1) {
        const threadID = `thr_${String(p).padStart(2, "0")}_${String(t).padStart(3, "0")}`;
        const sessionID = `ses_${threadID}`;
        const status = THREAD_STATUSES[(p * threadsPerProject + t) % THREAD_STATUSES.length];
        const cleanThread = makeBaseThread(threadID, projectID, {
          sessionID,
          title: `Worker ${p}-${t}`,
          status,
          subtitle: `Step ${t}`,
          branch: `feat/${threadID}`,
          prInfo: {
            state: "OPEN",
            checkStatus: "passing",
            checkedAt: 200_000 + t,
          },
          usage: {
            inputTokens: 1000 + t,
            outputTokens: 500 + t,
            costUsd: 0.05,
          },
          updatedAt: 200_000 + p * 1000 + t,
        });
        threads[threadID] = cleanThread;
        dirtyThreadsForSanitizeBench.push({
          ...cleanThread,
          waitingReason: undefined,
          worktreeDirectory: undefined,
          collisions: undefined,
        });
      }
    }

    await fs.writeFile(
      filePath,
      JSON.stringify({ version: 1, projects, threads }, null, 2),
      "utf8",
    );

    const store = new ProjectStore(filePath);
    // Warm the cache with one read.
    const initialSummaries = await store.listSummaries();
    assert.equal(initialSummaries.length, projectCount);
    assert.equal(
      initialSummaries.reduce((acc, item) => acc + item.totalThreads, 0),
      projectCount * threadsPerProject,
    );

    // Measure cached O(1) batch: 50 findThreadBySession + listSummaries + 5 getSnapshot.
    const lookupSessions: string[] = [];
    for (let i = 0; i < 50; i += 1) {
      const p = i % projectCount;
      const t = (i * 17) % threadsPerProject;
      lookupSessions.push(`ses_thr_${String(p).padStart(2, "0")}_${String(t).padStart(3, "0")}`);
    }

    const batchStart = performance.now();
    const foundThreads: (ThreadRecord | undefined)[] = [];
    for (const sid of lookupSessions) {
      foundThreads.push(await store.findThreadBySession(sid));
    }
    const summaries = await store.listSummaries();
    const snapshots: (ProjectSnapshot | undefined)[] = [];
    for (let p = 0; p < 5; p += 1) {
      snapshots.push(await store.getSnapshot(`proj_${String(p).padStart(2, "0")}`));
    }
    const batchElapsedMs = performance.now() - batchStart;

    assert.ok(
      batchElapsedMs < 50,
      `Expected cached O(1) batch (50 findThreadBySession + listSummaries + 5 getSnapshot) < 50ms, got ${batchElapsedMs.toFixed(2)}ms`,
    );

    // Validate correctness and strict JSON of batch outputs.
    assert.equal(summaries.length, projectCount);
    assertStrictJsonValue(summaries, "scale.summaries");
    for (let i = 0; i < foundThreads.length; i += 1) {
      const thread = foundThreads[i];
      assert.ok(thread, `Expected thread for ${lookupSessions[i]}`);
      assert.equal(thread.sessionID, lookupSessions[i]);
      assertStrictJsonValue(thread, `scale.foundThreads[${i}]`);
    }
    for (let p = 0; p < snapshots.length; p += 1) {
      const snap = snapshots[p];
      assert.ok(snap);
      assert.equal(snap.threads.length, threadsPerProject);
      assertStrictJsonValue(snap, `scale.snapshots[${p}]`);
    }

    // Measure stripUndefinedJson across all 2,000 dirty threads.
    const sanitizeStart = performance.now();
    const sanitizedThreads = stripUndefinedJson(dirtyThreadsForSanitizeBench);
    const sanitizeElapsedMs = performance.now() - sanitizeStart;

    assert.ok(
      sanitizeElapsedMs < 50,
      `Expected stripUndefinedJson on 2,000 threads < 50ms, got ${sanitizeElapsedMs.toFixed(2)}ms`,
    );
    assert.equal(sanitizedThreads.length, projectCount * threadsPerProject);
    assertStrictJsonValue(sanitizedThreads, "scale.sanitizedThreads");
    assert.equal(Object.hasOwn(sanitizedThreads[0], "waitingReason"), false);
  });
});
