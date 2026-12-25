import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { ProjectStore } from "./store.ts";
import type {
  ArtifactRecord,
  MemoryEntry,
  ProjectRecord,
  ThreadRecord,
} from "./types.ts";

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

function makeArtifact(id: string, title: string): ArtifactRecord {
  return {
    id,
    title,
    path: `docs/${id}.md`,
    summary: `Resumen de ${title}`,
    createdAt: 1,
    updatedAt: 1,
  };
}

function makeMemory(key: string, content: string, updatedAt: number): MemoryEntry {
  return { key, content, updatedAt };
}

async function listTmpFiles(dir: string): Promise<string[]> {
  const entries = await fs.readdir(dir);
  return entries.filter((entry) => entry.endsWith(".tmp"));
}

test("ProjectStore persiste y rehidrata entre dos instancias sin dejar ficheros .tmp", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "opencode-projects-test-"));
  const filePath = path.join(dir, "nested", "state.json");
  try {
    const writer = new ProjectStore(filePath);
    const project = makeProject({
      id: "proj_persist",
      name: "ClipHub",
      goal: "Coordinar PRs e issues",
    });
    await writer.saveProject(project);

    const thread = makeThread({
      id: "thr_persist",
      projectID: "proj_persist",
      sessionID: "ses_worker_persist",
      title: "Revisar exportación de tiempos",
      branch: "thread/export-times",
      status: "waiting_on_you",
    });
    await writer.saveThread(thread);

    const memory = makeMemory("max-threads", "Ejecutar como máximo 4 hilos a la vez", 1000);
    await writer.upsertMemory("proj_persist", memory);

    const artifact = makeArtifact("art_1", "Plan de release");
    await writer.addArtifact("proj_persist", artifact);

    const reader = new ProjectStore(filePath);

    const loadedProject = await reader.getProject("proj_persist");
    assert.ok(loadedProject);
    assert.equal(loadedProject.name, "ClipHub");
    assert.equal(loadedProject.goal, "Coordinar PRs e issues");
    assert.equal(loadedProject.directory, project.directory);
    assert.deepEqual(loadedProject.memory, [memory]);
    assert.deepEqual(loadedProject.artifacts, [artifact]);

    const loadedThread = await reader.getThread("thr_persist");
    assert.ok(loadedThread);
    assert.equal(loadedThread.title, "Revisar exportación de tiempos");
    assert.equal(loadedThread.branch, "thread/export-times");
    assert.equal(loadedThread.status, "waiting_on_you");

    const snapshot = await reader.getSnapshot("proj_persist");
    assert.ok(snapshot);
    assert.equal(snapshot.project.id, "proj_persist");
    assert.equal(snapshot.threads.length, 1);
    assert.equal(snapshot.threads[0].id, "thr_persist");

    const summaries = await reader.listSummaries();
    assert.equal(summaries.length, 1);
    assert.equal(summaries[0].id, "proj_persist");
    assert.equal(summaries[0].waitingCount, 1);
    assert.equal(summaries[0].totalThreads, 1);

    const stateDir = path.dirname(filePath);
    const files = await fs.readdir(stateDir);
    assert.ok(files.includes("state.json"));
    assert.deepEqual(await listTmpFiles(stateDir), []);
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("listSummaries cuenta todos los contadores y ordena pinneados primero por updatedAt", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "opencode-projects-test-"));
  const store = new ProjectStore(path.join(dir, "state.json"));
  try {
    await store.saveProject(makeProject({ id: "proj_pinned_old", pinned: true, updatedAt: 100 }));
    await store.saveProject(makeProject({ id: "proj_pinned_new", pinned: true, updatedAt: 300 }));
    await store.saveProject(makeProject({ id: "proj_unpinned_new", pinned: false, updatedAt: 500 }));
    await store.saveProject(makeProject({ id: "proj_unpinned_old", pinned: false, updatedAt: 200 }));

    await store.saveThread(
      makeThread({
        id: "thr_wait",
        projectID: "proj_pinned_new",
        status: "waiting_on_you",
        updatedAt: 11,
      }),
    );
    await store.saveThread(
      makeThread({ id: "thr_working", projectID: "proj_pinned_new", status: "working", updatedAt: 12 }),
    );
    await store.saveThread(
      makeThread({
        id: "thr_review",
        projectID: "proj_pinned_new",
        status: "ready_for_review",
        updatedAt: 13,
      }),
    );
    await store.saveThread(
      makeThread({ id: "thr_idle", projectID: "proj_pinned_new", status: "idle", updatedAt: 14 }),
    );
    await store.saveThread(
      makeThread({ id: "thr_landing", projectID: "proj_pinned_new", status: "landing", updatedAt: 15 }),
    );
    await store.saveThread(
      makeThread({ id: "thr_resolved", projectID: "proj_pinned_new", status: "resolved", updatedAt: 16 }),
    );
    await store.saveThread(
      makeThread({
        id: "thr_wait_other",
        projectID: "proj_unpinned_new",
        status: "waiting_on_you",
        updatedAt: 17,
      }),
    );

    const summaries = await store.listSummaries();
    assert.deepEqual(
      summaries.map((summary) => summary.id),
      ["proj_pinned_new", "proj_pinned_old", "proj_unpinned_new", "proj_unpinned_old"],
    );

    const byId = new Map(summaries.map((summary) => [summary.id, summary]));

    const main = byId.get("proj_pinned_new");
    assert.ok(main);
    assert.equal(main.waitingCount, 1);
    assert.equal(main.workingCount, 1);
    assert.equal(main.reviewCount, 1);
    assert.equal(main.totalThreads, 6);

    const other = byId.get("proj_unpinned_new");
    assert.ok(other);
    assert.equal(other.waitingCount, 1);
    assert.equal(other.workingCount, 0);
    assert.equal(other.reviewCount, 0);
    assert.equal(other.totalThreads, 1);

    const empty = byId.get("proj_unpinned_old");
    assert.ok(empty);
    assert.equal(empty.waitingCount, 0);
    assert.equal(empty.workingCount, 0);
    assert.equal(empty.reviewCount, 0);
    assert.equal(empty.totalThreads, 0);
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("upsertMemory reemplaza por key y ordena alfabéticamente", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "opencode-projects-test-"));
  const store = new ProjectStore(path.join(dir, "state.json"));
  try {
    await store.saveProject(makeProject({ id: "proj_mem" }));

    const afterFirst = await store.upsertMemory(
      "proj_mem",
      makeMemory("zeta", "última", 1),
    );
    assert.ok(afterFirst);
    assert.deepEqual(
      afterFirst.memory.map((entry) => entry.key),
      ["zeta"],
    );

    await store.upsertMemory("proj_mem", makeMemory("alpha", "primera", 2));
    await store.upsertMemory("proj_mem", makeMemory("middle", "media", 3));

    const replaced = await store.upsertMemory(
      "proj_mem",
      makeMemory("alpha", "primera reemplazada", 4),
    );
    assert.ok(replaced);
    assert.deepEqual(
      replaced.memory.map((entry) => entry.key),
      ["alpha", "middle", "zeta"],
    );
    assert.equal(replaced.memory.length, 3);
    const alpha = replaced.memory.find((entry) => entry.key === "alpha");
    assert.ok(alpha);
    assert.equal(alpha.content, "primera reemplazada");
    assert.equal(alpha.updatedAt, 4);

    const persisted = await store.getProject("proj_mem");
    assert.ok(persisted);
    assert.deepEqual(
      persisted.memory.map((entry) => entry.key),
      ["alpha", "middle", "zeta"],
    );
    const persistedAlpha = persisted.memory.find((entry) => entry.key === "alpha");
    assert.ok(persistedAlpha);
    assert.equal(persistedAlpha.content, "primera reemplazada");

    const missing = await store.upsertMemory(
      "proj_missing",
      makeMemory("key", "valor", 5),
    );
    assert.equal(missing, undefined);
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("removeMemory elimina la clave indicada y conserva el resto", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "opencode-projects-test-"));
  const store = new ProjectStore(path.join(dir, "state.json"));
  try {
    await store.saveProject(makeProject({ id: "proj_mem" }));
    await store.upsertMemory("proj_mem", makeMemory("alpha", "primera", 1));
    await store.upsertMemory("proj_mem", makeMemory("beta", "segunda", 2));
    await store.upsertMemory("proj_mem", makeMemory("gamma", "tercera", 3));

    const removed = await store.removeMemory("proj_mem", "beta");
    assert.ok(removed);
    assert.deepEqual(
      removed.memory.map((entry) => entry.key),
      ["alpha", "gamma"],
    );

    const persisted = await store.getProject("proj_mem");
    assert.ok(persisted);
    assert.deepEqual(
      persisted.memory.map((entry) => entry.key),
      ["alpha", "gamma"],
    );

    const afterMissingKey = await store.removeMemory("proj_mem", "no-existe");
    assert.ok(afterMissingKey);
    assert.deepEqual(
      afterMissingKey.memory.map((entry) => entry.key),
      ["alpha", "gamma"],
    );

    const missingProject = await store.removeMemory("proj_missing", "alpha");
    assert.equal(missingProject, undefined);
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("addArtifact antepone nuevos artefactos y deduplica por id", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "opencode-projects-test-"));
  const store = new ProjectStore(path.join(dir, "state.json"));
  try {
    await store.saveProject(makeProject({ id: "proj_art" }));

    await store.addArtifact("proj_art", makeArtifact("art_1", "Uno"));
    await store.addArtifact("proj_art", makeArtifact("art_2", "Dos"));
    const afterThird = await store.addArtifact("proj_art", makeArtifact("art_3", "Tres"));
    assert.ok(afterThird);
    assert.deepEqual(
      afterThird.artifacts.map((artifact) => artifact.id),
      ["art_3", "art_2", "art_1"],
    );

    const updatedArtifact: ArtifactRecord = {
      ...makeArtifact("art_2", "Dos actualizado"),
      summary: "Resumen nuevo",
      updatedAt: 9,
    };
    const deduped = await store.addArtifact("proj_art", updatedArtifact);
    assert.ok(deduped);
    assert.deepEqual(
      deduped.artifacts.map((artifact) => artifact.id),
      ["art_2", "art_3", "art_1"],
    );
    assert.equal(deduped.artifacts.length, 3);
    const art2 = deduped.artifacts.find((artifact) => artifact.id === "art_2");
    assert.ok(art2);
    assert.equal(art2.title, "Dos actualizado");
    assert.equal(art2.summary, "Resumen nuevo");

    const persisted = await store.getProject("proj_art");
    assert.ok(persisted);
    assert.deepEqual(
      persisted.artifacts.map((artifact) => artifact.id),
      ["art_2", "art_3", "art_1"],
    );

    const missing = await store.addArtifact("proj_missing", makeArtifact("art_x", "X"));
    assert.equal(missing, undefined);
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("deleteProject elimina sus hilos sin tocar otros proyectos", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "opencode-projects-test-"));
  const store = new ProjectStore(path.join(dir, "state.json"));
  try {
    await store.saveProject(makeProject({ id: "proj_a" }));
    await store.saveProject(makeProject({ id: "proj_b" }));

    await store.saveThread(makeThread({ id: "thr_a1", projectID: "proj_a", sessionID: "ses_a1" }));
    await store.saveThread(makeThread({ id: "thr_a2", projectID: "proj_a", sessionID: "ses_a2" }));
    await store.saveThread(makeThread({ id: "thr_b1", projectID: "proj_b", sessionID: "ses_b1" }));

    await store.deleteProject("proj_a");

    assert.equal(await store.getProject("proj_a"), undefined);
    assert.equal(await store.getThread("thr_a1"), undefined);
    assert.equal(await store.getThread("thr_a2"), undefined);
    assert.deepEqual(await store.listThreads("proj_a"), []);

    assert.ok(await store.getProject("proj_b"));
    assert.ok(await store.getThread("thr_b1"));
    assert.equal((await store.listThreads("proj_b")).length, 1);
    assert.equal((await store.listThreads("proj_b"))[0].id, "thr_b1");
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("operaciones concurrentes mantienen el JSON íntegro sin perder entradas", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "opencode-projects-test-"));
  const filePath = path.join(dir, "state.json");
  const store = new ProjectStore(filePath);
  try {
    await store.saveProject(makeProject({ id: "proj_concurrent" }));

    const operations: Promise<unknown>[] = [];
    for (let index = 0; index < 20; index += 1) {
      const suffix = String(index).padStart(2, "0");
      if (index % 3 === 0) {
        operations.push(
          store.saveThread(
            makeThread({
              id: `thr_${suffix}`,
              projectID: "proj_concurrent",
              sessionID: `ses_${suffix}`,
              title: `Hilo ${suffix}`,
              updatedAt: 1000 + index,
            }),
          ),
        );
      } else if (index % 3 === 1) {
        operations.push(
          store.upsertMemory(
            "proj_concurrent",
            makeMemory(`mem_${suffix}`, `Valor ${suffix}`, 1000 + index),
          ),
        );
      } else {
        operations.push(
          store.addArtifact("proj_concurrent", makeArtifact(`art_${suffix}`, `Artefacto ${suffix}`)),
        );
      }
    }
    assert.equal(operations.length, 20);

    await Promise.all(operations);

    const raw = await fs.readFile(filePath, "utf8");
    const parsed: unknown = JSON.parse(raw);
    assert.ok(typeof parsed === "object" && parsed !== null);
    const projectsRecord = Reflect.get(parsed, "projects");
    const threadsRecord = Reflect.get(parsed, "threads");
    assert.ok(typeof projectsRecord === "object" && projectsRecord !== null);
    assert.ok(typeof threadsRecord === "object" && threadsRecord !== null);
    assert.equal(Object.keys(projectsRecord).length, 1);
    assert.equal(Object.keys(threadsRecord).length, 7);

    const reader = new ProjectStore(filePath);
    const snapshot = await reader.getSnapshot("proj_concurrent");
    assert.ok(snapshot);
    assert.equal(snapshot.threads.length, 7);
    assert.equal(snapshot.project.memory.length, 7);
    assert.equal(snapshot.project.artifacts.length, 6);

    const threadIds = new Set(snapshot.threads.map((thread) => thread.id));
    for (const expectedId of ["thr_00", "thr_03", "thr_06", "thr_09", "thr_12", "thr_15", "thr_18"]) {
      assert.ok(threadIds.has(expectedId), `falta el hilo ${expectedId}`);
    }
    const memoryKeys = new Set(snapshot.project.memory.map((entry) => entry.key));
    for (const expectedKey of ["mem_01", "mem_04", "mem_07", "mem_10", "mem_13", "mem_16", "mem_19"]) {
      assert.ok(memoryKeys.has(expectedKey), `falta la memoria ${expectedKey}`);
    }
    const artifactIds = new Set(snapshot.project.artifacts.map((artifact) => artifact.id));
    for (const expectedId of ["art_02", "art_05", "art_08", "art_11", "art_14", "art_17"]) {
      assert.ok(artifactIds.has(expectedId), `falta el artefacto ${expectedId}`);
    }

    assert.deepEqual(await listTmpFiles(dir), []);
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
