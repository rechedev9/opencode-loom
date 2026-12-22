import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { buildCoordinatorContextBlock, buildWorkerContextBlock } from "./prompts.ts";
import { ProjectStore } from "./store.ts";
import type { ProjectRecord, ThreadRecord } from "./types.ts";

test("ProjectStore persists projects, threads, memory, artifacts, and summaries", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "opencode-projects-test-"));
  const store = new ProjectStore(path.join(dir, "state.json"));
  try {
    const now = Date.now();
    const project: ProjectRecord = {
      id: "proj_1",
      name: "ClipHub",
      goal: "Coordinar PRs e issues",
      directory: "C:\\repos\\tickcut",
      coordinatorSessionID: "ses_coord",
      instructions: "Usa worktrees para cambios de código.",
      pinned: true,
      paused: false,
      contextItems: [],
      memory: [],
      artifacts: [],
      createdAt: now,
      updatedAt: now,
    };

    await store.saveProject(project);

    const thread: ThreadRecord = {
      id: "thr_1",
      projectID: "proj_1",
      sessionID: "ses_worker_1",
      title: "Revisar exportación de tiempos",
      goal: "Comprobar PR #767",
      status: "waiting_on_you",
      subtitle: "Esperando confirmación",
      waitingReason: "¿Subo los dos arreglos a la PR #767?",
      directory: project.directory,
      branch: "thread/export-times",
      prNumber: 767,
      prUrl: "https://github.com/rechedev9/cliphub/pull/767",
      createdAt: now,
      updatedAt: now,
    };
    await store.saveThread(thread);

    await store.upsertMemory("proj_1", {
      key: "max-threads",
      content: "Ejecutar como máximo 4 hilos a la vez",
      updatedAt: now,
    });

    await store.addArtifact("proj_1", {
      id: "art_1",
      title: "Plan de release",
      path: "docs/release.md",
      summary: "Checklist previo al tag",
      createdAt: now,
      updatedAt: now,
    });

    const summaries = await store.listSummaries();
    assert.equal(summaries.length, 1);
    assert.equal(summaries[0].waitingCount, 1);
    assert.equal(summaries[0].totalThreads, 1);

    const foundByWorker = await store.findProjectBySession("ses_worker_1");
    assert.equal(foundByWorker?.id, "proj_1");

    const snap = await store.getSnapshot("proj_1");
    assert.ok(snap);
    const coordContext = buildCoordinatorContextBlock(snap.project, snap.threads);
    assert.match(coordContext, /ClipHub/);
    assert.match(coordContext, /max-threads/);
    assert.match(coordContext, /Revisar exportación de tiempos/);

    const workerContext = buildWorkerContextBlock(snap.project, thread);
    assert.match(workerContext, /thread\/export-times/);
    assert.match(workerContext, /Usa worktrees/);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
