import assert from "node:assert/strict";
import test from "node:test";
import { buildCoordinatorContextBlock, buildWorkerContextBlock } from "./prompts.ts";
import type { ProjectRecord, ThreadRecord } from "./types.ts";

function makeProject(overrides: Partial<ProjectRecord> = {}): ProjectRecord {
  const base: ProjectRecord = {
    id: "proj_1",
    name: "ClipHub",
    goal: "Coordinar PRs e issues",
    directory: "C:\\repos\\cliphub",
    coordinatorSessionID: "ses_coord",
    instructions: "Usa worktrees para cambios de código.",
    pinned: false,
    paused: false,
    contextItems: [],
    memory: [],
    artifacts: [],
    createdAt: 1,
    updatedAt: 1,
  };
  return { ...base, ...overrides };
}

function makeThread(overrides: Partial<ThreadRecord> = {}): ThreadRecord {
  const base: ThreadRecord = {
    id: "thr_1",
    projectID: "proj_1",
    sessionID: "ses_worker_1",
    title: "Revisar exportación de tiempos",
    goal: "Comprobar PR #767",
    status: "working",
    subtitle: "Revisando cambios",
    directory: "C:\\repos\\cliphub",
    createdAt: 1,
    updatedAt: 1,
  };
  return { ...base, ...overrides };
}

test("buildCoordinatorContextBlock incluye goal, instrucciones, memoria, contexto e hilos", () => {
  const project = makeProject({
    contextItems: [
      {
        id: "ctx_repo",
        kind: "repo",
        label: "Repositorio principal",
        target: "C:\\repos\\cliphub",
        addedAt: 1,
      },
      {
        id: "ctx_style",
        kind: "url",
        label: "Guía de estilo",
        target: "https://example.com/style",
        addedAt: 2,
      },
    ],
    memory: [
      { key: "max-threads", content: "Ejecutar como máximo 4 hilos a la vez", updatedAt: 1 },
      { key: "pitfall", content: "No usar casts inseguros", updatedAt: 2 },
    ],
  });

  const threads: ThreadRecord[] = [
    makeThread({
      id: "thr_1",
      sessionID: "ses_worker_1",
      title: "Revisar exportación de tiempos",
      status: "ready_for_review",
      subtitle: "PR lista para revisión",
      branch: "thread/export-times",
      prUrl: "https://github.com/rechedev9/cliphub/pull/767",
    }),
    makeThread({
      id: "thr_2",
      sessionID: "ses_worker_2",
      title: "Actualizar documentación",
      status: "working",
      subtitle: "Escribiendo guía",
      prUrl: "https://github.com/rechedev9/cliphub/pull/768",
    }),
  ];

  const block = buildCoordinatorContextBlock(project, threads);

  assert.match(block, /^# Project: ClipHub$/m);
  assert.match(block, /^Project ID: proj_1$/m);
  assert.match(block, /^Primary directory: C:\\repos\\cliphub$/m);
  assert.match(block, /^Goal: Coordinar PRs e issues$/m);
  assert.match(block, /## Project Instructions\nUsa worktrees para cambios de código\./);
  assert.match(block, /## Shared Project Memory \(MEMORY\.md\)/);
  assert.match(block, /- \*\*max-threads\*\*: Ejecutar como máximo 4 hilos a la vez/);
  assert.match(block, /- \*\*pitfall\*\*: No usar casts inseguros/);
  assert.match(block, /## Linked Context/);
  assert.match(block, /- \[repo\] Repositorio principal: C:\\repos\\cliphub/);
  assert.match(block, /- \[url\] Guía de estilo: https:\/\/example\.com\/style/);
  assert.match(block, /## Active Threads/);
  assert.match(
    block,
    /^- \[ready_for_review\] Revisar exportación de tiempos \(threadID: thr_1, sessionID: ses_worker_1 \| branch: thread\/export-times \| PR: https:\/\/github\.com\/rechedev9\/cliphub\/pull\/767\) — PR lista para revisión$/m,
  );
  assert.match(
    block,
    /^- \[working\] Actualizar documentación \(threadID: thr_2, sessionID: ses_worker_2 \| PR: https:\/\/github\.com\/rechedev9\/cliphub\/pull\/768\) — Escribiendo guía$/m,
  );
});

test("buildCoordinatorContextBlock corta a un máximo de 30 hilos", () => {
  const project = makeProject();
  const threads = Array.from({ length: 35 }, (_, index) =>
    makeThread({
      id: `thr_${String(index).padStart(2, "0")}`,
      title: `Hilo ${String(index).padStart(2, "0")}`,
      updatedAt: 1000 - index,
    }),
  );

  const block = buildCoordinatorContextBlock(project, threads);

  assert.match(block, /Hilo 00/);
  assert.match(block, /Hilo 29/);
  assert.doesNotMatch(block, /Hilo 30/);
  assert.doesNotMatch(block, /Hilo 34/);

  const threadLines = block.split("\n").filter((line) => line.startsWith("- ["));
  assert.equal(threadLines.length, 30);
});

test("buildCoordinatorContextBlock omite hilos resolved del contexto", () => {
  const project = makeProject();
  const threads: ThreadRecord[] = [
    makeThread({ id: "thr_active", title: "Hilo activo", status: "working" }),
    makeThread({ id: "thr_done", title: "Hilo ya resuelto", status: "resolved" }),
  ];
  const block = buildCoordinatorContextBlock(project, threads);
  assert.match(block, /Hilo activo/);
  assert.doesNotMatch(block, /Hilo ya resuelto/);
});

test("buildWorkerContextBlock prefiere worktreeDirectory e incluye instrucciones y memoria", () => {
  const project = makeProject({
    contextItems: [
      {
        id: "ctx_repo",
        kind: "repo",
        label: "Repositorio principal",
        target: "C:\\repos\\cliphub",
        addedAt: 1,
      },
    ],
    memory: [
      { key: "max-threads", content: "Ejecutar como máximo 4 hilos a la vez", updatedAt: 1 },
    ],
  });

  const thread = makeThread({
    id: "thr_1",
    projectID: "proj_1",
    title: "Revisar exportación de tiempos",
    directory: "/repos/compartido",
    worktreeDirectory: "/worktrees/thread-1",
    branch: "thread/export-times",
  });

  const block = buildWorkerContextBlock(project, thread);

  assert.match(block, /^# Project: ClipHub$/m);
  assert.match(block, /^Thread: Revisar exportación de tiempos \(thr_1\)$/m);
  assert.match(block, /^Project ID: proj_1$/m);
  assert.match(block, /^Working directory: \/worktrees\/thread-1$/m);
  assert.doesNotMatch(block, /^Working directory: \/repos\/compartido$/m);
  assert.match(block, /^Branch: thread\/export-times$/m);
  assert.match(block, /^Project goal: Coordinar PRs e issues$/m);
  assert.match(block, /## Project Instructions\nUsa worktrees para cambios de código\./);
  assert.match(block, /## Shared Project Memory \(MEMORY\.md\)/);
  assert.match(block, /- \*\*max-threads\*\*: Ejecutar como máximo 4 hilos a la vez/);
  assert.match(block, /## Project Context Files & Links/);
  assert.match(block, /- \[repo\] Repositorio principal: C:\\repos\\cliphub/);

  const fallbackThread = makeThread({
    id: "thr_2",
    projectID: "proj_1",
    title: "Segundo hilo",
    directory: "/repos/compartido",
  });
  const fallbackBlock = buildWorkerContextBlock(project, fallbackThread);
  assert.match(fallbackBlock, /^Working directory: \/repos\/compartido$/m);
  assert.doesNotMatch(fallbackBlock, /^Branch:/m);
});
