import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { buildProjectHandoffMarkdown } from "./handoff.ts";
import { deriveThreadTransitionFromPr, fetchPrInfo, parseGhPrViewOutput } from "./pr-watcher.ts";
import {
  buildFanInContext,
  findFileCollision,
  normalizeRepoFilePath,
  pickRunnableQueuedThreads,
} from "./queue.ts";
import {
  CrossProjectLoopGuard,
  NotifyCooldownGuard,
  redactSensitiveText,
  resolveSafeArtifactPath,
} from "./security.ts";
import type { ArtifactRecord, ProjectRecord, ThreadPrInfo, ThreadRecord } from "./types.ts";

function makeProject(overrides: Partial<ProjectRecord> = {}): ProjectRecord {
  return {
    id: "proj_mut",
    name: "Mutation Hardening",
    goal: "Verify pure core invariants",
    directory: "C:\\Repos\\Alpha",
    coordinatorSessionID: "ses_coord_mut",
    instructions: "Keep pure modules hardened.",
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

function makeThread(overrides: Partial<ThreadRecord> = {}): ThreadRecord {
  return {
    id: "thr_mut_1",
    projectID: "proj_mut",
    sessionID: "ses_mut_1",
    title: "Worker",
    goal: "Execute task",
    status: "working",
    subtitle: "Working",
    directory: "C:\\Repos\\Alpha",
    createdAt: 1000,
    updatedAt: 2000,
    ...overrides,
  };
}

function makePrInfo(overrides: Partial<ThreadPrInfo> = {}): ThreadPrInfo {
  return {
    state: "OPEN",
    checkStatus: "unknown",
    mergeQueue: false,
    checkedAt: 1000,
    ...overrides,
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
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

test("[security] resolveSafeArtifactPath: containment, symlinks, dangling symlinks, nested ancestors, null bytes, case normalization", async (t) => {
  await withTempDir("opencode-projects-mut-sec-", async (dir) => {
    const projectDir = path.join(dir, "repo");
    const outsideDir = path.join(dir, "outside");
    await fs.mkdir(path.join(projectDir, "docs"), { recursive: true });
    await fs.mkdir(outsideDir, { recursive: true });
    await fs.writeFile(path.join(projectDir, "docs", "plan.md"), "ok\n", "utf8");
    await fs.writeFile(path.join(outsideDir, "secret.txt"), "secret\n", "utf8");

    // 1. Exact project root "." is allowed (rel === "").
    const rootRes = await resolveSafeArtifactPath(projectDir, ".");
    assert.ok("resolvedPath" in rootRes);
    assert.equal(
      rootRes.resolvedPath.toLowerCase(),
      (await fs.realpath(projectDir)).toLowerCase(),
    );

    // 2. Deep non-existent nested directory preserves all trailingSegments.
    const deepNested = await resolveSafeArtifactPath(projectDir, "docs/deep/nested/report.md");
    assert.ok("resolvedPath" in deepNested);
    assert.ok(
      deepNested.resolvedPath.endsWith(path.join("docs", "deep", "nested", "report.md")),
      `Expected deep nested path, got ${deepNested.resolvedPath}`,
    );

    // 3. In-project ".." segment is explicitly rejected with traversal message.
    const inProjectDotDot = await resolveSafeArtifactPath(projectDir, "docs/../docs/plan.md");
    assert.ok("error" in inProjectDotDot);
    assert.match(inProjectDotDot.error, /\.\./);

    // 4. Null byte in projectDir OR rawPath is rejected with explicit null-byte error (not fs.realpath).
    const nullInDir = await resolveSafeArtifactPath(`${projectDir}\0bad`, "docs/plan.md");
    assert.ok("error" in nullInDir);
    assert.equal(nullInDir.error, "Artifact path cannot contain null bytes.");

    const nullInRaw = await resolveSafeArtifactPath(projectDir, "docs/plan\0.md");
    assert.ok("error" in nullInRaw);
    assert.equal(nullInRaw.error, "Artifact path cannot contain null bytes.");

    // 5. External absolute path is rejected BEFORE symlink phase (baseDir containment).
    const externalAbs = await resolveSafeArtifactPath(
      projectDir,
      path.join(outsideDir, "secret.txt"),
    );
    assert.ok("error" in externalAbs);
    assert.match(externalAbs.error, /resolves outside the project directory/i);

    // 6. UNC / backslash-rooted absolute path outside project is rejected.
    const uncOutside = await resolveSafeArtifactPath(projectDir, "\\\\server\\share\\secret.txt");
    assert.ok("error" in uncOutside);

    // 7. Mixed-case Windows path inside project resolves cleanly.
    if (process.platform === "win32") {
      const upperProject = projectDir.toUpperCase();
      const lowerFile = path.join(projectDir.toLowerCase(), "docs", "plan.md");
      const mixedCase = await resolveSafeArtifactPath(upperProject, lowerFile);
      assert.ok("resolvedPath" in mixedCase, "Mixed-case Windows path inside repo must be allowed");
    }

    // 8. Live directory symlink / junction escaping projectDir is blocked by realBase symlink check.
    const linkType = process.platform === "win32" ? "junction" : "dir";
    const escapeLink = path.join(projectDir, "escape-link");
    await fs.symlink(outsideDir, escapeLink, linkType);

    const escapedExisting = await resolveSafeArtifactPath(projectDir, "escape-link/secret.txt");
    assert.ok("error" in escapedExisting);
    assert.match(escapedExisting.error, /symlink/i);

    const escapedFuture = await resolveSafeArtifactPath(projectDir, "escape-link/new-file.txt");
    assert.ok("error" in escapedFuture);
    assert.match(escapedFuture.error, /symlink/i);

    // 9. Dangling symlink directory pointing outside projectDir MUST be blocked (hardened fix).
    const danglingOutsideDir = path.join(outsideDir, "nonexistent-sub");
    const danglingLink = path.join(projectDir, "dangling-escape");
    await fs.symlink(danglingOutsideDir, danglingLink, linkType);

    const danglingDirect = await resolveSafeArtifactPath(projectDir, "dangling-escape");
    assert.ok("error" in danglingDirect, "Dangling symlink outside project must be rejected");
    assert.match(danglingDirect.error, /symlink/i);

    const danglingNested = await resolveSafeArtifactPath(projectDir, "dangling-escape/future/out.md");
    assert.ok("error" in danglingNested, "Path under dangling symlink outside project must be rejected");
    assert.match(danglingNested.error, /symlink/i);

    // 10. Dangling symlink pointing INSIDE projectDir resolves safely inside projectDir.
    const danglingInsideTarget = path.join(projectDir, "docs", "future-dir");
    const danglingInsideLink = path.join(projectDir, "inside-alias");
    await fs.symlink(danglingInsideTarget, danglingInsideLink, linkType);

    const insideAliasRes = await resolveSafeArtifactPath(projectDir, "inside-alias/plan.md");
    assert.ok("resolvedPath" in insideAliasRes, "Dangling symlink staying inside project must be allowed");
    assert.ok(
      insideAliasRes.resolvedPath.endsWith(path.join("docs", "future-dir", "plan.md")),
    );

    // 11. Non-ENOENT fs error (e.g., EACCES or non-object error) surfaces cleanly as error result.
    const realpathMock = t.mock.method(fs, "realpath", async () => {
      throw Object.assign(new Error("permission denied"), { code: "EACCES" });
    });
    try {
      const eaccesRes = await resolveSafeArtifactPath(projectDir, "docs/plan.md");
      assert.ok("error" in eaccesRes);
      assert.match(eaccesRes.error, /permission denied/i);
    } finally {
      realpathMock.mock.restore();
    }

    const nullThrowMock = t.mock.method(fs, "realpath", async () => {
      throw null;
    });
    try {
      const nullErrRes = await resolveSafeArtifactPath(projectDir, "docs/plan.md");
      assert.ok("error" in nullErrRes);
      assert.match(nullErrRes.error, /Failed to resolve/i);
    } finally {
      nullThrowMock.mock.restore();
    }
  });
});

test("[security] redactSensitiveText covers Google API keys and Slack tokens", () => {
  const sample = [
    "Google: AIzaSyD-1234567890abcdef",
    "Slack bot: xoxb-1234567890-abcdef",
    "Slack user: xoxp-999999-zzzzzz",
    "Normal: AIza short stays",
  ].join("\n");

  const redacted = redactSensitiveText(sample);
  assert.equal(redacted.includes("AIzaSyD-1234567890abcdef"), false);
  assert.equal(redacted.includes("xoxb-1234567890-abcdef"), false);
  assert.equal(redacted.includes("xoxp-999999-zzzzzz"), false);
  assert.ok(redacted.includes("Google: [REDACTED]"));
  assert.ok(redacted.includes("Slack bot: [REDACTED]"));
  assert.ok(redacted.includes("Slack user: [REDACTED]"));
});

test("[security] CrossProjectLoopGuard and NotifyCooldownGuard exact boundary semantics and clear()", () => {
  const loopGuard = new CrossProjectLoopGuard({
    maxHops: 2,
    windowMs: 10_000,
    bounceWindowMs: 5_000,
  });

  // Hop 1 at t=1000
  assert.equal(loopGuard.checkAndRecord("proj_a", "proj_b", 1000).allowed, true);

  // Exact t=1000 (now - timestamp === 0) MUST still be treated as immediate bounce!
  assert.equal(loopGuard.checkAndRecord("proj_b", "proj_a", 1000).allowed, false);

  // Clock skew (now < timestamp) does NOT trigger immediate bounce.
  assert.equal(loopGuard.checkAndRecord("proj_b", "proj_a", 500).allowed, true);

  // Reset for exact bounceWindowMs and windowMs boundary checks.
  loopGuard.clear();
  assert.equal(loopGuard.checkAndRecord("proj_a", "proj_b", 1000).allowed, true);

  // At t = 1000 + 5000 - 1 = 5999 -> still inside bounceWindowMs -> blocked
  assert.equal(loopGuard.checkAndRecord("proj_b", "proj_a", 5999).allowed, false);

  // At exact boundary t = 1000 + 5000 = 6000 (now - ts === bounceWindowMs) -> ALLOWED (not < bounceWindowMs)
  assert.equal(loopGuard.checkAndRecord("proj_b", "proj_a", 6000).allowed, true);

  // Now 2 hops recorded (t=1000, t=6000). At t=10999 (diff from 1000 is 9999 < 10000) -> blocked by maxHops=2
  assert.equal(loopGuard.checkAndRecord("proj_a", "proj_b", 10999).allowed, false);

  // At exact window boundary t=11000 (11000 - 1000 === 10000, not < windowMs), hop 1 expires -> ALLOWED!
  assert.equal(loopGuard.checkAndRecord("proj_a", "proj_b", 11000).allowed, true);

  // NotifyCooldownGuard exact boundaries and selective vs global clear()
  const notifyGuard = new NotifyCooldownGuard({
    cooldownMs: 5_000,
    maxPerWindow: 2,
    windowMs: 10_000,
  });

  assert.equal(notifyGuard.checkAndRecord("thr_1", "idle", 1000).allowed, true);

  // Exact t=1000 (now - lastNotifiedAt === 0) MUST be blocked by cooldown!
  assert.equal(notifyGuard.checkAndRecord("thr_1", "idle", 1000).allowed, false);

  // At t = 5999 (diff 4999 < 5000) -> still in cooldown
  assert.equal(notifyGuard.checkAndRecord("thr_1", "idle", 5999).allowed, false);

  // At exact boundary t = 6000 (diff === cooldownMs) -> cooldown expired -> ALLOWED (2nd in window)
  assert.equal(notifyGuard.checkAndRecord("thr_1", "idle", 6000).allowed, true);

  // At t = 10999 (diff from 1000 is 9999 < 10000) -> blocked by maxPerWindow=2
  assert.equal(notifyGuard.checkAndRecord("thr_1", "working", 10999).allowed, false);

  // At exact window boundary t = 11000 (11000 - 1000 === 10000), 1st expires & cooldown from 6000 expired -> ALLOWED!
  assert.equal(notifyGuard.checkAndRecord("thr_1", "working", 11000).allowed, true);

  // Selective clear(" thr_1 ") trims ID and does NOT clear thr_2; clear() clears all.
  assert.equal(notifyGuard.checkAndRecord("thr_2", "idle", 11000).allowed, true);
  assert.equal(notifyGuard.checkAndRecord("thr_2", "idle", 11500).allowed, false);

  notifyGuard.clear(" thr_1 ");
  assert.equal(notifyGuard.checkAndRecord("thr_1", "idle", 11500).allowed, true);
  assert.equal(notifyGuard.checkAndRecord("thr_2", "idle", 11500).allowed, false);

  notifyGuard.clear();
  assert.equal(notifyGuard.checkAndRecord("thr_2", "idle", 11500).allowed, true);
});

test("[queue] normalizeRepoFilePath covers POSIX, Windows drive, UNC, root slashes, relative resolution and empty paths", () => {
  assert.equal(normalizeRepoFilePath(""), "");
  assert.equal(normalizeRepoFilePath("   ", "/repo"), "");
  assert.equal(normalizeRepoFilePath("/"), "/");
  assert.equal(normalizeRepoFilePath("C:\\"), "c:/");
  assert.equal(normalizeRepoFilePath("src/foo/"), "src/foo");
  assert.equal(normalizeRepoFilePath("src/index.ts", "/repos/alpha"), "/repos/alpha/src/index.ts");
  assert.equal(
    normalizeRepoFilePath("src/index.ts", "C:\\Repos\\Alpha"),
    "c:/repos/alpha/src/index.ts",
  );
  assert.equal(
    normalizeRepoFilePath("src\\nested\\file.ts", "/repos/alpha"),
    "/repos/alpha/src/nested/file.ts",
  );
  // Absolute paths ignore baseDir (including cross-OS baseDir combinations)
  assert.equal(normalizeRepoFilePath("/etc/hosts", "/repos/alpha"), "/etc/hosts");
  assert.equal(normalizeRepoFilePath("/etc/hosts", "C:\\Repos\\Alpha"), "/etc/hosts");
  assert.equal(
    normalizeRepoFilePath("D:\\Other\\File.ts", "/repos/alpha"),
    "d:/other/file.ts",
  );
  assert.equal(
    normalizeRepoFilePath("\\\\server\\share\\file.ts", "/repos/alpha"),
    "//server/share/file.ts",
  );
  // Whitespace-only baseDir does not prepend anything
  assert.equal(normalizeRepoFilePath("src/index.ts", "   "), "src/index.ts");
});

test("[queue] pickRunnableQueuedThreads: fan-out priority, duplicate/self/non-queued deps, and fractional maxConcurrentThreads", () => {
  // Fan-out ordering: thr_hub unblocks 2 queued dependents so it runs BEFORE older thr_solo!
  const solo = makeThread({ id: "thr_solo", status: "queued", createdAt: 10 });
  const hub = makeThread({ id: "thr_hub", status: "queued", createdAt: 20 });
  const dep1 = makeThread({
    id: "thr_dep1",
    status: "queued",
    createdAt: 30,
    // Duplicate depID, empty depID, and self-dep must not inflate counts
    dependsOn: ["thr_hub", "thr_hub", "", "thr_dep1"],
  });
  const dep2 = makeThread({
    id: "thr_dep2",
    status: "queued",
    createdAt: 40,
    dependsOn: ["thr_hub"],
  });
  // Non-queued thread depending on thr_solo must NOT count toward solo's fan-out!
  const idleDependent = makeThread({
    id: "thr_idle_dep",
    status: "idle",
    createdAt: 5,
    dependsOn: ["thr_solo", "thr_solo"],
  });
  const workingDependent = makeThread({
    id: "thr_work_dep",
    status: "working",
    createdAt: 6,
    dependsOn: ["thr_solo"],
  });

  const picked = pickRunnableQueuedThreads(
    makeProject({ maxConcurrentThreads: 2 }),
    [solo, hub, dep1, dep2, idleDependent, workingDependent],
  );
  // 1 working thread + maxConcurrentThreads=2 -> 1 slot left -> hub wins over older solo!
  assert.deepEqual(
    picked.map((t) => t.id),
    ["thr_hub"],
  );

  // Verify duplicate depID on dep1 didn't give thr_hub count=2 over a thread with 2 distinct queued dependents:
  const hubA = makeThread({ id: "thr_hub_a", status: "queued", createdAt: 10 });
  const hubB = makeThread({ id: "thr_hub_b", status: "queued", createdAt: 20 });
  const dupChild = makeThread({
    id: "thr_dup_child",
    status: "queued",
    createdAt: 30,
    dependsOn: ["thr_hub_a", "thr_hub_a", "thr_hub_a"],
  });
  const bChild1 = makeThread({
    id: "thr_b_child1",
    status: "queued",
    createdAt: 40,
    dependsOn: ["thr_hub_b"],
  });
  const bChild2 = makeThread({
    id: "thr_b_child2",
    status: "queued",
    createdAt: 50,
    dependsOn: ["thr_hub_b"],
  });
  const pickedFanOutDedup = pickRunnableQueuedThreads(
    makeProject({ maxConcurrentThreads: 1 }),
    [hubA, hubB, dupChild, bChild1, bChild2],
  );
  assert.deepEqual(
    pickedFanOutDedup.map((t) => t.id),
    ["thr_hub_b"],
  );

  // Self-dependency must NOT inflate a thread's own fan-out count over an older queued thread.
  const olderPlain = makeThread({ id: "thr_older", status: "queued", createdAt: 10 });
  const newerSelfDep = makeThread({
    id: "thr_self_dep",
    status: "queued",
    createdAt: 20,
    dependsOn: ["thr_self_dep"],
  });
  const pickedNoSelfBoost = pickRunnableQueuedThreads(
    makeProject({ maxConcurrentThreads: 1 }),
    [olderPlain, newerSelfDep],
  );
  assert.deepEqual(
    pickedNoSelfBoost.map((t) => t.id),
    ["thr_older"],
  );

  // maxConcurrentThreads = 0 or fractional 0.5 must NOT deadlock queue (treated as unlimited).
  const zeroLimit = pickRunnableQueuedThreads(
    makeProject({ maxConcurrentThreads: 0 }),
    [solo, hub],
  );
  assert.equal(zeroLimit.length, 2);

  const fractionalLimit = pickRunnableQueuedThreads(
    makeProject({ maxConcurrentThreads: 0.5 }),
    [solo, hub],
  );
  assert.equal(fractionalLimit.length, 2);

  // Exact boundary maxConcurrentThreads = 1 limits to 1 slot.
  const exactOne = pickRunnableQueuedThreads(
    makeProject({ maxConcurrentThreads: 1 }),
    [solo, hub],
  );
  assert.equal(exactOne.length, 1);
});

test("[queue] buildFanInContext skips empty/self deps even when target has details, and handles empty artifact summary", () => {
  const dep = makeThread({
    id: "thr_dep",
    sessionID: "ses_dep",
    title: "Dep",
    status: "resolved",
    prUrl: "https://github.com/rechedev9/opencode-loom/pull/5",
    prInfo: undefined,
  });
  const target = makeThread({
    id: "thr_self",
    sessionID: "ses_self",
    title: "Self With Details",
    status: "queued",
    lastReportedSummary: "Should never appear in own fan-in",
    dependsOn: ["", "thr_self", "thr_dep", "thr_dep"],
  });
  const artifacts: readonly ArtifactRecord[] = [
    {
      id: "art_no_sum",
      title: "Spec",
      path: "docs/spec.md",
      summary: "   ",
      threadSessionID: "ses_dep",
      createdAt: 1000,
      updatedAt: 1000,
    },
  ];
  const ctx = buildFanInContext(target, [dep, target], artifacts);
  assert.equal(ctx.includes("Self With Details"), false);
  assert.ok(ctx.includes("PR: https://github.com/rechedev9/opencode-loom/pull/5"));
  assert.ok(ctx.includes("Artefacto: **Spec** (`docs/spec.md`)"));
  assert.equal(ctx.includes("`docs/spec.md`) —"), false);
});

test("[queue] findFileCollision: self-skip with touchedFiles, empty directory, whitespace worktreeDirectory, and relative path matching", () => {
  const selfWithTouched = makeThread({
    id: "thr_self",
    status: "working",
    directory: "C:\\Repos\\Alpha",
    touchedFiles: ["C:\\Repos\\Alpha\\src\\index.ts"],
  });
  // Self must NEVER collide with itself even when it has the same touched file!
  assert.equal(
    findFileCollision(selfWithTouched, "C:\\Repos\\Alpha\\src\\index.ts", [selfWithTouched]),
    undefined,
  );

  // Empty effective directory must return undefined even if sibling also has empty directory.
  const emptyDirTarget = makeThread({ id: "thr_e1", status: "working", directory: "   " });
  const emptyDirSibling = makeThread({
    id: "thr_e2",
    status: "working",
    directory: "   ",
    touchedFiles: ["src/index.ts"],
  });
  assert.equal(findFileCollision(emptyDirTarget, "src/index.ts", [emptyDirSibling]), undefined);

  // Whitespace worktreeDirectory falls back to thread.directory, and relative file matches absolute touchedFile.
  const targetBlankWt = makeThread({
    id: "thr_wt_blank",
    status: "working",
    directory: "C:\\Repos\\Alpha",
    worktreeDirectory: "   ",
  });
  const siblingAbs = makeThread({
    id: "thr_sib_abs",
    status: "working",
    directory: "C:\\Repos\\Alpha",
    worktreeDirectory: "  ",
    touchedFiles: ["C:\\Repos\\Alpha\\src\\queue.ts"],
  });
  const hit = findFileCollision(targetBlankWt, "src/queue.ts", [siblingAbs]);
  assert.ok(hit);
  assert.equal(hit.id, "thr_sib_abs");
});

test("[pr-watcher] parseGhPrViewOutput extracts failingChecks (conclusion/state/fallbacks/dedup), headSha, non-COMPLETED status, and null rollup", () => {
  // Rollup with failing conclusion, failing state, duplicates, whitespace name fallback, non-object entries, and passing check
  const parsed = parseGhPrViewOutput(
    JSON.stringify({
      state: "OPEN",
      headRefOid: "  abc123def  ",
      statusCheckRollup: [
        null,
        "invalid-entry",
        { conclusion: "SUCCESS", status: "COMPLETED", name: "lint" },
        { state: "SUCCESS", name: "status-ok" },
        { conclusion: "FAILURE", status: "COMPLETED", name: "unit-tests" },
        { conclusion: "TIMED_OUT", status: "COMPLETED", name: "unit-tests" },
        { conclusion: "CANCELLED", status: "COMPLETED", name: "   ", context: "ci/build" },
        { state: "ERROR", title: "deploy-preview" },
      ],
    }),
    999,
  );
  assert.ok(parsed);
  assert.equal(parsed.checkStatus, "failing");
  assert.equal(parsed.headSha, "abc123def");
  assert.deepEqual(parsed.failingChecks, ["unit-tests", "ci/build", "deploy-preview"]);

  // When no checks fail, failingChecks property must be omitted (not []).
  const passing = parseGhPrViewOutput(
    JSON.stringify({
      state: "OPEN",
      statusCheckRollup: [
        null,
        { conclusion: "SUCCESS", status: "COMPLETED", name: "lint" },
      ],
    }),
  );
  assert.ok(passing);
  assert.equal(passing.checkStatus, "passing");
  assert.equal(passing.failingChecks, undefined);
  assert.equal("failingChecks" in passing, false);

  // Non-COMPLETED custom status without conclusion -> pending; COMPLETED without conclusion -> unknown
  const customInProgress = parseGhPrViewOutput(
    JSON.stringify({
      state: "OPEN",
      statusCheckRollup: [{ status: "PREPARING" }],
    }),
  );
  assert.ok(customInProgress);
  assert.equal(customInProgress.checkStatus, "pending");

  const completedNoConclusion = parseGhPrViewOutput(
    JSON.stringify({
      state: "OPEN",
      statusCheckRollup: [{ status: "COMPLETED" }],
    }),
  );
  assert.ok(completedNoConclusion);
  assert.equal(completedNoConclusion.checkStatus, "unknown");

  // Explicit null statusCheckRollup must not throw and yields unknown.
  const nullRollup = parseGhPrViewOutput(
    JSON.stringify({ state: "OPEN", statusCheckRollup: null }),
  );
  assert.ok(nullRollup);
  assert.equal(nullRollup.checkStatus, "unknown");
});

test("[pr-watcher] deriveThreadTransitionFromPr handles NaN/non-positive prNumber and fetchPrInfo rejects blank args", async () => {
  const nanNum = deriveThreadTransitionFromPr(
    "working",
    makePrInfo({ state: "MERGED" }),
    Number.NaN,
  );
  assert.equal(nanNum.notifyHeadline, "PR fusionada");

  const zeroNum = deriveThreadTransitionFromPr(
    "working",
    makePrInfo({ state: "MERGED" }),
    0,
  );
  assert.equal(zeroNum.notifyHeadline, "PR fusionada");

  const negNum = deriveThreadTransitionFromPr(
    "working",
    makePrInfo({ state: "OPEN", checkStatus: "failing" }),
    -3,
  );
  assert.equal(negNum.waitingReason, "CI fallando en PR");

  // fetchPrInfo early returns undefined when either repoDir or prRef is blank
  assert.equal(await fetchPrInfo("   ", "42"), undefined);
  assert.equal(await fetchPrInfo("C:\\Repos\\Alpha", "   "), undefined);
});

test("[handoff] buildProjectHandoffMarkdown: empty group omission, empty details/dependsOn, snooze guards, landing/resolved, invalid timestamps", () => {
  const project = makeProject({
    id: "proj_h_edge",
    name: "Edge Handoff",
    goal: "Check handoff edges",
    instructions: "",
  });

  const threads: readonly ThreadRecord[] = [
    // Minimal active thread (landing): empty subtitle, empty dependsOn, stale snooze fields, PR without prInfo
    makeThread({
      id: "thr_land",
      title: "Landing PR",
      status: "landing",
      subtitle: "   ",
      dependsOn: [],
      snoozeNote: "Stale note must not render",
      snoozedUntil: Date.UTC(2026, 5, 1),
    }),
    // Snoozed thread with non-finite snoozedUntil (NaN) must NOT throw RangeError!
    makeThread({
      id: "thr_bad_snooze",
      title: "Bad Snooze Timestamp",
      status: "snoozed",
      subtitle: "   ",
      snoozeNote: "   ",
      snoozedUntil: Number.NaN,
    }),
    // Resolved thread with PR URL but no prInfo
    makeThread({
      id: "thr_res",
      title: "Resolved Thread",
      status: "resolved",
      subtitle: "Done",
      prUrl: "https://github.com/rechedev9/opencode-loom/pull/99",
      prInfo: undefined,
    }),
  ];

  // Even with invalid `now = Number.NaN`, buildProjectHandoffMarkdown must not crash!
  const md = buildProjectHandoffMarkdown(project, threads, Number.NaN);

  // Empty groups (Bloqueados, En revisión) MUST NOT render headings.
  assert.equal(md.includes("### Bloqueados / Esperando respuesta"), false);
  assert.equal(md.includes("### En revisión (PR)"), false);

  // Populated groups render with accurate counts.
  assert.ok(md.includes("### Activos (1)"));
  assert.ok(md.includes("### En cola / Pospuestos (1)"));
  assert.ok(md.includes("### Inactivos / Resueltos (1)"));

  // Minimal thread has no trailing " — ", no "Depende de:", no stale "Recordatorio:" or "Despierta:".
  assert.ok(md.includes("- **[landing] Landing PR** (`thr_land`)\n"));
  assert.equal(md.includes("Depende de:"), false);
  assert.equal(md.includes("Recordatorio:"), false);
  assert.equal(md.includes("Despierta:"), false);
  assert.equal(md.includes("Stale note must not render"), false);

  // Snoozed thread with NaN snoozedUntil renders cleanly without " — " or "Despierta:".
  assert.ok(md.includes("- **[snoozed] Bad Snooze Timestamp** (`thr_bad_snooze`)\n"));

  // Resolved thread with PR URL and no prInfo renders PR without parenthetical metadata.
  assert.ok(md.includes("PR: https://github.com/rechedev9/opencode-loom/pull/99\n"));
});
