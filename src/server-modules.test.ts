import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import type { Plugin } from "@opencode/plugin";
import {
  createGitWorktree,
  extractPrUrlFromText,
  extractSessionID,
  formatModelRef,
  isSameDir,
  makeId,
  normalizeDir,
  parseModelRef,
  parseModelTier,
  parseThreadStatus,
  prop,
  readBool,
  readNumber,
  readString,
  readStringArray,
  removeCleanGitWorktree,
  runVerifyCommand,
  shortPath,
  slugify,
  summarizeToolActivity,
} from "./server-helpers.ts";
import {
  buildActiveStep,
  extractSessionTokenUsage,
  extractTimelineAndTodos,
} from "./server-timeline.ts";
import {
  aggregateProjectUsage,
  formatBatchedCoordinatorNotification,
  ThreadNotificationBatcher,
} from "./server-usage.ts";

const execFileAsync = promisify(execFile);

test("server-helpers: prop y lectores tipados manejan objetos, nulos y tipos mixtos", () => {
  const sample: unknown = {
    name: "loom",
    enabled: true,
    count: 42,
    tags: ["a", 123, "b", null, "c"],
    nested: { ok: false },
  };

  assert.equal(prop(null, "name"), undefined);
  assert.equal(prop("str", "length"), undefined);
  assert.equal(readString(sample, "name"), "loom");
  assert.equal(readString(sample, "count"), undefined);
  assert.equal(readBool(sample, "enabled"), true);
  assert.equal(readBool(sample, "name"), undefined);
  assert.equal(readNumber(sample, "count"), 42);
  assert.equal(readNumber(sample, "enabled"), undefined);
  assert.deepEqual(readStringArray(sample, "tags"), ["a", "b", "c"]);
  assert.equal(readStringArray(sample, "name"), undefined);
});

test("server-helpers: rutas, slugs, ids, modelos y parsing de estados/tiers", () => {
  assert.equal(normalizeDir("  C:\\Users\\Dev\\Repo\\  ", "win32"), "c:/users/dev/repo");
  assert.equal(normalizeDir("C:\\", "win32"), "c:/");
  assert.equal(normalizeDir("/home/dev/repo/", "linux"), "/home/dev/repo");
  assert.equal(normalizeDir("   "), "");
  assert.equal(isSameDir("C:\\Repos\\App\\", "c:/repos/app", "win32"), true);
  assert.equal(isSameDir("/Repos/App", "/repos/app", "linux"), false);
  assert.equal(isSameDir(undefined, "/repos/app"), false);

  assert.equal(shortPath("C:\\Repos\\opencode-loom\\src\\index.ts"), "src/index.ts");
  assert.equal(shortPath("/"), "/");
  assert.equal(slugify("Loop 1B: Extraer Módulos!"), "loop-1b-extraer-m-dulos");
  assert.equal(slugify("!!!"), "thread");
  assert.match(makeId("thr"), /^thr_[0-9a-f]{12}$/);

  assert.deepEqual(parseModelRef("anthropic/claude-sonnet-4#high"), {
    providerID: "anthropic",
    id: "claude-sonnet-4",
    variant: "high",
  });
  assert.deepEqual(parseModelRef("openai/gpt-5"), {
    providerID: "openai",
    id: "gpt-5",
  });
  assert.equal(parseModelRef("invalid"), undefined);
  assert.equal(parseModelRef("provider/"), undefined);
  assert.equal(parseModelRef("/model"), undefined);
  assert.equal(
    formatModelRef({ providerID: "google-ai-plan", id: "gemini-4-hydrogen", variant: "fast" }),
    "google-ai-plan/gemini-4-hydrogen#fast",
  );
  assert.equal(formatModelRef(undefined), undefined);

  assert.equal(parseThreadStatus("ready_for_review"), "ready_for_review");
  assert.equal(parseThreadStatus("unknown"), undefined);
  assert.equal(parseModelTier(" heavy "), "heavy");
  assert.equal(parseModelTier("ultra"), undefined);
});

test("server-helpers: summarizeToolActivity, extractPrUrlFromText y extractSessionID", () => {
  assert.equal(summarizeToolActivity("read", { path: "src/server-helpers.ts" }), "Leyendo src/server-helpers.ts");
  assert.equal(summarizeToolActivity("edit", { filePath: "a/b/c.ts" }), "Editando b/c.ts");
  assert.equal(summarizeToolActivity("grep", { pattern: "ThreadStatus" }), 'Buscando "ThreadStatus"');
  assert.equal(summarizeToolActivity("shell", { command: "pnpm run check" }), "Ejecutando pnpm run check");
  assert.equal(summarizeToolActivity("bash", { command: "git status" }), "Ejecutando git status");
  assert.equal(summarizeToolActivity("websearch", { query: "opencode plugin" }), "Buscando en web: opencode plugin");
  assert.equal(summarizeToolActivity("unknown", {}), undefined);

  assert.deepEqual(
    extractPrUrlFromText("Opened PR at https://github.com/rechedev9/opencode-loom/pull/42 ok"),
    {
      prUrl: "https://github.com/rechedev9/opencode-loom/pull/42",
      prNumber: 42,
    },
  );
  assert.equal(extractPrUrlFromText("No PR link here"), undefined);

  assert.equal(extractSessionID({ sessionID: "ses_1" }), "ses_1");
  assert.equal(extractSessionID({ data: { sessionID: "ses_2" } }), "ses_2");
  assert.equal(extractSessionID({}), undefined);
});

test("server-helpers: createGitWorktree y removeCleanGitWorktree gestionan worktrees reales", async () => {
  const baseDir = await fs.mkdtemp(path.join(os.tmpdir(), "loom-worktree-test-"));
  const repoDir = path.join(baseDir, "repo");
  const worktreesRoot = path.join(baseDir, "worktrees");
  try {
    await fs.mkdir(repoDir, { recursive: true });
    await execFileAsync("git", ["init"], { cwd: repoDir });
    await execFileAsync("git", ["config", "user.email", "test@example.com"], { cwd: repoDir });
    await execFileAsync("git", ["config", "user.name", "Test User"], { cwd: repoDir });
    await fs.writeFile(path.join(repoDir, "README.md"), "init\n", "utf8");
    await execFileAsync("git", ["add", "README.md"], { cwd: repoDir });
    await execFileAsync("git", ["commit", "-m", "init"], { cwd: repoDir });

    const wtDir = await createGitWorktree(repoDir, "wt-clean", "thread/wt-clean", worktreesRoot);
    const readme = await fs.readFile(path.join(wtDir, "README.md"), "utf8");
    assert.equal(readme.trim(), "init");

    await fs.writeFile(path.join(wtDir, "dirty.txt"), "untracked", "utf8");
    const dirtyRemoved = await removeCleanGitWorktree(repoDir, wtDir);
    assert.equal(dirtyRemoved, false);

    await fs.rm(path.join(wtDir, "dirty.txt"));
    const cleanRemoved = await removeCleanGitWorktree(repoDir, wtDir);
    assert.equal(cleanRemoved, true);
  } finally {
    await fs.rm(baseDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("server-helpers: runVerifyCommand acota salida, redacta secretos y aplica timeout", async () => {
  const cwd = process.cwd();
  const pass = await runVerifyCommand("node -e \"process.exit(0)\"", cwd, 5000);
  assert.deepEqual(pass, { ok: true });

  const noisyFail = await runVerifyCommand(
    "node -e \"console.error('API_KEY=secret123 ' + 'x'.repeat(500)); process.exit(1)\"",
    cwd,
    5000,
    120,
  );
  assert.equal(noisyFail.ok, false);
  if (!noisyFail.ok) {
    assert.ok(noisyFail.output.length <= 120);
    assert.ok(!noisyFail.output.includes("secret123"));
    assert.match(noisyFail.output, /\[REDACTED\]/);
    assert.match(noisyFail.output, /\.\.\.\[truncado\]$/);
  }

  const timedOut = await runVerifyCommand(
    "node -e \"setTimeout(() => {}, 5000)\"",
    cwd,
    80,
    500,
  );
  assert.equal(timedOut.ok, false);
  if (!timedOut.ok) {
    assert.ok(timedOut.output.length > 0);
  }
});

test("server-timeline: extractTimelineAndTodos filtra ruido, extrae todos y respeta tipos del plugin", () => {
  const messages: Awaited<ReturnType<Plugin.Context["session"]["context"]>> = [
    { id: "u1", type: "user", text: "   ", time: { created: 100 } },
    { id: "u2", type: "user", text: "Instructions updated for worker", time: { created: 101 } },
    { id: "u3", type: "user", text: "Implementa los módulos", time: { created: 102 } },
    { id: "s1", type: "system", text: "system notice", time: { created: 103 } },
    {
      id: "a1",
      type: "assistant",
      agent: "project-worker",
      model: { providerID: "google-ai-plan", id: "gemini-4-hydrogen" },
      time: { created: 104 },
      content: [
        {
          type: "tool",
          id: "t1",
          name: "todowrite",
          state: {
            status: "completed",
            input: {
              todos: [
                { id: "1", content: "Crear helpers", status: "completed" },
                { id: "2", content: "Crear tests", status: "in_progress" },
              ],
            },
            content: [{ type: "text", text: "ok" }],
          },
          time: { created: 104 },
        },
        { type: "text", text: "Primer bloque" },
        { type: "text", text: "Segundo bloque" },
      ],
    },
    {
      id: "m1",
      type: "model-switched",
      model: { providerID: "anthropic", id: "claude-sonnet-4", variant: "high" },
      time: { created: 105 },
    },
    {
      id: "a2",
      type: "assistant",
      agent: "project-worker",
      model: { providerID: "anthropic", id: "claude-sonnet-4", variant: "high" },
      time: { created: 106 },
      content: [
        {
          type: "tool",
          id: "t2",
          name: "mcp.todo_write",
          state: {
            status: "completed",
            input: {},
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  items: [{ content: "Todo final", completed: true }],
                }),
              },
            ],
          },
          time: { created: 106 },
        },
        { type: "text", text: "Herramientas: oculto" },
      ],
    },
  ];

  const extracted = extractTimelineAndTodos(messages);
  assert.equal(extracted.latestModel, "anthropic/claude-sonnet-4#high");
  assert.deepEqual(extracted.messages, [
    { id: "u3", role: "user", text: "Implementa los módulos", createdAt: 102 },
    {
      id: "a1",
      role: "assistant",
      text: "Primer bloque\n\nSegundo bloque",
      createdAt: 104,
    },
  ]);
  assert.deepEqual(extracted.todos, [
    { id: "todo_1", content: "Todo final", status: "completed" },
  ]);
});

test("server-timeline: buildActiveStep y extractSessionTokenUsage suman input/output/reasoning/cache/cost", () => {
  assert.equal(
    buildActiveStep({ status: "idle", subtitle: "Turno terminado", updatedAt: 5000 }),
    null,
  );
  assert.deepEqual(
    buildActiveStep({ status: "working", subtitle: "  ", updatedAt: 5000 }, 4200),
    { label: "Trabajando...", startedAt: 4200 },
  );

  const usage = extractSessionTokenUsage([
    { id: "u1", type: "user", text: "Hola", time: { created: 1 } },
    {
      id: "a1",
      type: "assistant",
      time: { created: 2 },
      content: [],
      tokens: {
        input: 1000,
        output: 200,
        reasoning: 150,
        cache: { read: 400, write: 50 },
      },
      cost: 0.125,
    },
    {
      id: "a2",
      type: "assistant",
      time: { created: 3 },
      content: [],
      tokens: {
        input: 500,
        output: Number.NaN,
        reasoning: 75,
        cache: { read: 100, write: -10 },
      },
      cost: 0.075,
    },
  ]);

  assert.equal(usage.inputTokens, 1500);
  assert.equal(usage.outputTokens, 200);
  assert.equal(usage.reasoningTokens, 225);
  assert.equal(usage.cacheReadTokens, 500);
  assert.equal(usage.cacheWriteTokens, 50);
  assert.ok(Math.abs(usage.costUsd - 0.2) < 1e-9);
});

test("server-usage: aggregateProjectUsage calcula totales y mantiene contrato exacto", () => {
  const breakdown = aggregateProjectUsage({
    projectID: "proj_1",
    coordinator: { inputTokens: 1500, outputTokens: 350, costUsd: 0.2 },
    threads: [
      {
        threadID: "thr_1",
        title: "Worker 1",
        model: "anthropic/claude-sonnet-4",
        usage: { inputTokens: 2000, outputTokens: 400, costUsd: 0.25 },
      },
      {
        threadID: "thr_2",
        title: "Worker 2",
      },
    ],
  });

  assert.equal(breakdown.projectID, "proj_1");
  assert.deepEqual(breakdown.coordinator, {
    inputTokens: 1500,
    outputTokens: 350,
    costUsd: 0.2,
  });
  assert.equal(breakdown.totalInputTokens, 3500);
  assert.equal(breakdown.totalOutputTokens, 750);
  assert.ok(Math.abs(breakdown.totalCostUsd - 0.45) < 1e-9);
  assert.deepEqual(breakdown.threads, [
    {
      threadID: "thr_1",
      title: "Worker 1",
      model: "anthropic/claude-sonnet-4",
      inputTokens: 2000,
      outputTokens: 400,
      costUsd: 0.25,
    },
    {
      threadID: "thr_2",
      title: "Worker 2",
      model: null,
      inputTokens: 0,
      outputTokens: 0,
      costUsd: 0,
    },
  ]);
});

test("server-usage: ThreadNotificationBatcher agrupa reportes dentro de ventana, coalesce por hilo y redacta secretos", async () => {
  const flushed: Array<ReturnType<typeof formatBatchedCoordinatorNotification>> = [];
  const errors: unknown[] = [];

  const batcher = new ThreadNotificationBatcher({
    windowMs: 60,
    maxBatchSize: 10,
    onFlush: (batch) => {
      flushed.push(batch);
    },
    onError: (err) => {
      errors.push(err);
    },
  });

  try {
    batcher.enqueue({
      projectID: "proj_a",
      coordinatorSessionID: "ses_coord_a",
      threadID: "thr_1",
      threadTitle: "Helpers",
      status: "working",
      headline: "Creando archivo",
      branch: "feat/helpers",
    });
    batcher.enqueue({
      projectID: "proj_a",
      coordinatorSessionID: "ses_coord_a",
      threadID: "thr_1",
      threadTitle: "Helpers",
      status: "ready_for_review",
      headline: "Listo con TOKEN=secret_xyz",
      prUrl: "https://github.com/rechedev9/opencode-loom/pull/10",
      details: "Pasaron todos los tests",
    });
    batcher.enqueue({
      projectID: "proj_a",
      coordinatorSessionID: "ses_coord_a",
      threadID: "thr_2",
      threadTitle: "Timeline",
      status: "idle",
      headline: "Turno terminado",
    });
    batcher.enqueue({
      projectID: "proj_b",
      coordinatorSessionID: "ses_coord_b",
      threadID: "thr_3",
      threadTitle: "Otro proyecto",
      status: "waiting_on_you",
      headline: "Necesita decisión",
    });

    assert.equal(batcher.pendingCount("proj_a"), 2);
    assert.equal(batcher.pendingCount("proj_b"), 1);
    assert.equal(batcher.pendingCount(), 3);

    await new Promise((resolve) => setTimeout(resolve, 140));

    assert.equal(errors.length, 0);
    assert.equal(batcher.pendingCount(), 0);
    assert.equal(flushed.length, 2);

    const batchA = flushed.find((item) => item.projectID === "proj_a");
    assert.ok(batchA);
    assert.equal(batchA.items.length, 2);
    assert.equal(batchA.description, "↩ 2 thread updates");
    assert.match(batchA.text, /^↩ Thread updates \(2\):/);
    assert.match(batchA.text, /"Helpers" \(thr_1\) \[ready_for_review\]/);
    assert.match(batchA.text, /Branch: feat\/helpers/);
    assert.match(batchA.text, /PR: https:\/\/github\.com\/rechedev9\/opencode-loom\/pull\/10/);
    assert.match(batchA.text, /TOKEN=\[REDACTED\]/);
    assert.ok(!batchA.text.includes("secret_xyz"));

    const batchB = flushed.find((item) => item.projectID === "proj_b");
    assert.ok(batchB);
    assert.equal(batchB.items.length, 1);
    assert.equal(batchB.description, "↩ Otro proyecto");
    assert.match(batchB.text, /^↩ Thread update: "Otro proyecto" \(thr_3\)/);
  } finally {
    await batcher.dispose();
  }
});

test("server-usage: ThreadNotificationBatcher dispara flush inmediato al alcanzar maxBatchSize y tolera errores", async () => {
  const flushedCounts: number[] = [];
  const errors: unknown[] = [];

  const batcher = new ThreadNotificationBatcher({
    windowMs: 5000,
    maxBatchSize: 2,
    onFlush: (batch) => {
      flushedCounts.push(batch.items.length);
      throw new Error("synthetic delivery failed");
    },
    onError: (err) => {
      errors.push(err);
    },
  });

  batcher.enqueue({
    projectID: "proj_cap",
    coordinatorSessionID: "ses_coord_cap",
    threadID: "thr_1",
    threadTitle: "T1",
    status: "idle",
    headline: "Done 1",
  });
  assert.equal(batcher.pendingCount("proj_cap"), 1);

  batcher.enqueue({
    projectID: "proj_cap",
    coordinatorSessionID: "ses_coord_cap",
    threadID: "thr_2",
    threadTitle: "T2",
    status: "idle",
    headline: "Done 2",
  });

  await batcher.dispose();
  assert.deepEqual(flushedCounts, [2]);
  assert.equal(errors.length, 1);
  assert.equal(batcher.pendingCount(), 0);
});
