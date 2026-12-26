import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { isCoordinatorOnlyTool } from "./security.ts";
import { ProjectStore } from "./store.ts";
import {
  applySetupRecommendationsToProject,
  parseSetupRecommendations,
  parseSuggestedThreads,
  selectEnabledRecommendationIndices,
} from "./suggestions.ts";
import { createSuggestionRuntime } from "./suggestions-runtime.ts";
import type { ProjectRecord, SetupRecommendation, ThreadRecord } from "./types.ts";

function makeProject(overrides: Partial<ProjectRecord> = {}): ProjectRecord {
  return {
    id: "proj_1",
    name: "Alpha",
    goal: "",
    directory: "C:\\Repos\\Alpha",
    coordinatorSessionID: "ses_coord_1",
    instructions: "",
    pinned: true,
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
    id: "thr_1",
    projectID: "proj_1",
    sessionID: "ses_worker_1",
    title: "Worker",
    goal: "Goal",
    status: "working",
    subtitle: "Iniciando",
    directory: "C:\\Repos\\Alpha",
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides,
  };
}

test("suggestions: parseSuggestedThreads validates and normalizes input", () => {
  const ok = parseSuggestedThreads([
    { title: " T ", prompt: " P ", reason: " R ", tier: "fast", isolate: true, model: " m ", dependsOn: ["thr_1", ""] },
    { title: "Second", prompt: "Second prompt" },
  ]);
  assert.equal(ok.ok, true);
  if (!ok.ok) return;
  assert.equal(ok.value.length, 2);
  assert.equal(ok.value[0]?.title, "T");
  assert.equal(ok.value[0]?.reason, "R");
  assert.equal(ok.value[0]?.tier, "fast");
  assert.equal(ok.value[0]?.isolate, true);
  assert.equal(ok.value[0]?.model, "m");
  assert.deepEqual(ok.value[0]?.dependsOn, ["thr_1"]);
  assert.equal(ok.value[1]?.tier, undefined);

  assert.equal(parseSuggestedThreads({}).ok, false);
  assert.equal(parseSuggestedThreads([{ title: "only title" }]).ok, false);
});

test("suggestions: parseSetupRecommendations rejects unknown kinds", () => {
  const ok = parseSetupRecommendations([
    { kind: "verifyCommand", label: "Check", value: "pnpm run check" },
    { kind: "threadStartMode", label: "Mode", value: "propose", enabled: false },
  ]);
  assert.equal(ok.ok, true);
  if (!ok.ok) return;
  assert.equal(ok.value.length, 2);
  assert.equal(ok.value[1]?.enabled, false);

  assert.equal(parseSetupRecommendations({}).ok, false);
  assert.equal(parseSetupRecommendations([{ kind: "bogus", label: "x", value: "y" }]).ok, false);
  assert.equal(parseSetupRecommendations([{ kind: "verifyCommand", label: "", value: "x" }]).ok, false);
});

test("suggestions: applySetupRecommendationsToProject applies enabled recommendations and clears the list", () => {
  const recommendations: SetupRecommendation[] = [
    { kind: "verifyCommand", label: "Check", value: "pnpm run check" },
    { kind: "threadStartMode", label: "Mode", value: "propose" },
    { kind: "maxConcurrentThreads", label: "Max", value: "3" },
    { kind: "autoFixCi", label: "CI", value: "true" },
    { kind: "allowCrossProjectMessaging", label: "Cross", value: "no" },
    { kind: "instructions", label: "Instructions", value: "Always run tests." },
    { kind: "autoEscalateTier", label: "Escalate", value: "false" },
  ];
  const project = makeProject({ instructions: "Base instructions." });
  const applied = applySetupRecommendationsToProject(project, recommendations);
  assert.equal(applied.verifyCommand, "pnpm run check");
  assert.equal(applied.threadStartMode, "propose");
  assert.equal(applied.maxConcurrentThreads, 3);
  assert.equal(applied.autoFixCi, true);
  assert.equal(applied.allowCrossProjectMessaging, false);
  assert.equal(applied.autoEscalateTier, false);
  assert.match(applied.instructions, /Base instructions\./);
  assert.match(applied.instructions, /Always run tests\./);
  assert.equal(applied.setupRecommendations, undefined);
});

test("suggestions: selectEnabledRecommendationIndices respects explicit indices", () => {
  const recommendations: SetupRecommendation[] = [
    { kind: "verifyCommand", label: "a", value: "x", enabled: false },
    { kind: "threadStartMode", label: "b", value: "auto" },
  ];
  assert.deepEqual(selectEnabledRecommendationIndices(recommendations, undefined), [1]);
  assert.deepEqual(selectEnabledRecommendationIndices(recommendations, [0]), [0]);
  assert.deepEqual(selectEnabledRecommendationIndices(recommendations, []), []);
});

test("suggestions: coordinator-only tools include the new tools", () => {
  assert.equal(isCoordinatorOnlyTool("project_suggest_threads"), true);
  assert.equal(isCoordinatorOnlyTool("project_propose_setup"), true);
});

test("suggestion runtime: propose/apply/dismiss setup and suggest/dismiss/start threads", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "loom-v011-suggestions-"));
  try {
    const store = new ProjectStore(path.join(dir, "state.json"));
    await store.saveProject(makeProject({ directory: dir }));

    const spawned: Array<{ title: string; prompt: string; tier?: string }> = [];
    const events: string[] = [];
    const runtime = createSuggestionRuntime({
      store,
      nowMs: () => 2000,
      spawnThread: async (input) => {
        spawned.push({ title: input.title, prompt: input.prompt, tier: input.tier });
        const thread = makeThread({
          id: `thr_spawned_${spawned.length}`,
          title: input.title,
          goal: input.prompt,
          status: "working",
        });
        await store.saveThread(thread);
        return thread;
      },
      syncCoordinatorContext: async () => undefined,
      emitChange: async (_projectID, reason) => {
        events.push(reason);
      },
    });

    // propose setup
    const proposed = await runtime.proposeSetup("proj_1", [
      { kind: "verifyCommand", label: "Check", value: "pnpm run check" },
      { kind: "threadStartMode", label: "Mode", value: "propose" },
    ]);
    assert.ok(proposed);
    assert.equal(proposed.setupRecommendations?.length, 2);

    // apply only index 0
    const applied = await runtime.applySetupRecommendations("proj_1", [0]);
    assert.ok(applied);
    assert.equal(applied.verifyCommand, "pnpm run check");
    assert.equal(applied.threadStartMode, undefined);
    assert.equal(applied.setupRecommendations, undefined);
    assert.ok(events.includes("setup_proposed"));
    assert.ok(events.includes("setup_applied"));

    // dismiss setup after re-proposing
    await runtime.proposeSetup("proj_1", [{ kind: "autoFixCi", label: "CI", value: "true" }]);
    const dismissed = await runtime.dismissSetupRecommendations("proj_1");
    assert.ok(dismissed);
    assert.equal(dismissed.setupRecommendations, undefined);

    // suggest threads (replace)
    const suggested = await runtime.suggestThreads("proj_1", [
      { title: "Task A", prompt: "Do A", tier: "fast" },
      { title: "Task B", prompt: "Do B" },
    ]);
    assert.ok(suggested);
    assert.equal(suggested.suggestedThreads?.length, 2);

    const suggestionID = suggested.suggestedThreads?.[0]?.id ?? "";

    // start one suggestion removes it and spawns the thread
    const started = await runtime.startSuggestedThread("proj_1", suggestionID);
    assert.ok(started);
    assert.ok(started.thread);
    assert.equal(started.thread.title, "Task A");
    const afterStart = await store.getProject("proj_1");
    assert.equal(afterStart?.suggestedThreads?.length, 1);
    assert.equal(spawned.length, 1);
    assert.equal(spawned[0]?.tier, "fast");

    // dismiss the remaining suggestion
    const remainingID = afterStart?.suggestedThreads?.[0]?.id ?? "";
    await runtime.dismissSuggestedThreads("proj_1", remainingID);
    const afterDismiss = await store.getProject("proj_1");
    assert.equal(afterDismiss?.suggestedThreads?.length, 0);

    // start-all with a fresh set
    await runtime.suggestThreads("proj_1", [
      { title: "Task C", prompt: "Do C" },
      { title: "Task D", prompt: "Do D" },
    ]);
    const all = await runtime.startAllSuggestedThreads("proj_1");
    assert.ok(all);
    assert.equal(all.startedCount, 2);
    const afterAll = await store.getProject("proj_1");
    assert.equal(afterAll?.suggestedThreads?.length, 0);
    assert.equal(spawned.length, 3);
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
