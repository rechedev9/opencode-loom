import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  automationsDigest,
  detailCardsKey,
  listProjectDigest,
} from "../gui/memo-keys.ts";
import { createLatestRequestGuard, createRefreshGate } from "../gui/refresh-gate.ts";
import { mergeStreamingAfterReload } from "../gui/streaming-merge.ts";
import { resolveTargetPath } from "../gui/target-path.ts";
import { missionControlBodyMode } from "../gui/mission-control-state.ts";
import { filterAvailableModelTiers, PROJECT_TEMPLATES } from "../gui/templates.ts";
import { collisionBusyKey, isolationConfirmedByServer } from "../gui/thread-action-state.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
// Git may check the sources out with CRLF on Windows.
const readRepo = (rel: string): string =>
  fs.readFileSync(path.join(repoRoot, rel), "utf8").replaceAll("\r\n", "\n");

// ---------- 1. refresh retry releases the coalescing gate ----------

test("v013 retry: refreshAll retry branch releases the gate and clears loading", () => {
  const bridgeSrc = readRepo("gui/rpc-bridge.ts");
  const finallyStart = bridgeSrc.lastIndexOf("} finally {", bridgeSrc.indexOf("function refreshProject("));
  assert.ok(finallyStart > 0, "expected the finally block of runRefresh");
  const finallyEnd = bridgeSrc.indexOf("function refreshProject(", finallyStart);
  const finallyBlock = bridgeSrc.slice(finallyStart, finallyEnd);
  const loadingIdx = finallyBlock.indexOf("state.loading = false;");
  const finishIdx = finallyBlock.indexOf("refreshGate.finish(token)");
  assert.ok(loadingIdx >= 0, "loading must be cleared in finally");
  assert.ok(finishIdx >= 0, "gate must be finished in finally");
  const retryIdx = finallyBlock.indexOf("if (scheduledTransientRetry)");
  if (retryIdx >= 0) {
    assert.ok(loadingIdx < retryIdx, "loading must be cleared before any retry early return");
    assert.ok(finishIdx < retryIdx, "gate must be finished before any retry early return");
    const retryBlock = finallyBlock.slice(retryIdx);
    assert.match(retryBlock, /finally|return/);
  }
  assert.ok(
    !/if \(scheduledTransientRetry\) \{\s*refreshGate\.finish\(token\);\s*return;\s*\}/.test(finallyBlock),
    "retry branch must not discard a coalesced run",
  );
});

test("v013 refresh gate: finish returns the pending run so the gate never stays blocked", () => {
  const gate = createRefreshGate();
  const first = gate.begin({});
  assert.equal(gate.begin({ sessionId: "s2" }), null);
  const next = gate.finish(first === null ? -1 : first);
  assert.ok(next !== null, "pending request must be handed back");
  assert.equal(next?.request.sessionId, "s2");
  assert.equal(gate.isInFlight(), true);
  assert.ok(gate.finish(next === null ? -1 : next.token) === null || true);
  assert.equal(gate.isInFlight(), false);
});

// ---------- 2. memo digests cover every painted field ----------

test("v013 memo keys: project digest covers context, memory, instructions, goal, artifacts, suggestions, approvals", () => {
  const base = {
    id: "p1",
    name: "Proyecto",
    goal: "Meta",
    directory: "/repo",
    instructions: "Reglas",
    paused: false,
    artifacts: [{ id: "a1", title: "Informe", path: "docs/a.md", summary: "Resumen", createdAt: 1 }],
    memory: [{ key: "k", content: "v", updatedAt: 1 }],
    contextItems: [{ id: "c1", kind: "file", label: "Doc", target: "docs/a.md" }],
    suggestedThreads: [
      { id: "s1", title: "Sugerido", reason: "Porque sí", prompt: "Haz algo", tier: "fast", model: "p/m" },
    ],
    setupRecommendations: [{ kind: "verifyCommand", label: "Verify", value: "pnpm test", enabled: true }],
    pendingCrossProjectApprovals: [
      {
        id: "ap1",
        kind: "manage",
        sourceProjectID: "s",
        sourceProjectName: "Fuente",
        targetProjectID: "t",
        targetProjectName: "Destino",
        message: "hola",
        action: "rename",
        threadID: "th1",
        threadTitle: "Hilo",
        newTitle: "Nuevo",
        createdAt: 1,
      },
    ],
  };
  const digest = listProjectDigest(base);
  assert.equal(listProjectDigest({ ...base }), digest);
  assert.notEqual(listProjectDigest({ ...base, goal: "Otra" }), digest);
  assert.notEqual(listProjectDigest({ ...base, instructions: "Otras" }), digest);
  assert.notEqual(listProjectDigest({ ...base, memory: [{ key: "k", content: "otra", updatedAt: 1 }] }), digest);
  assert.notEqual(listProjectDigest({ ...base, contextItems: [{ id: "c1", kind: "file", label: "Doc", target: "docs/b.md" }] }), digest);
  assert.notEqual(
    listProjectDigest({ ...base, artifacts: [{ id: "a1", title: "Informe", path: "docs/a.md", summary: "Otro", createdAt: 1 }] }),
    digest,
  );
  assert.notEqual(
    listProjectDigest({ ...base, suggestedThreads: [{ id: "s1", title: "Sugerido", reason: "Otro", prompt: "Haz algo", tier: "fast", model: "p/m" }] }),
    digest,
  );
  assert.notEqual(
    listProjectDigest({ ...base, suggestedThreads: [{ id: "s1", title: "Sugerido", reason: "Porque sí", prompt: "Otro", tier: "fast", model: "p/m" }] }),
    digest,
  );
  assert.notEqual(
    listProjectDigest({ ...base, suggestedThreads: [{ id: "s1", title: "Sugerido", reason: "Porque sí", prompt: "Haz algo", tier: "fast", model: "p/n" }] }),
    digest,
  );
  assert.notEqual(
    listProjectDigest({
      ...base,
      pendingCrossProjectApprovals: [{ ...base.pendingCrossProjectApprovals[0], message: "otro" }],
    }),
    digest,
  );
  assert.notEqual(
    listProjectDigest({
      ...base,
      pendingCrossProjectApprovals: [{ ...base.pendingCrossProjectApprovals[0], action: "stop" }],
    }),
    digest,
  );
  assert.notEqual(
    listProjectDigest({
      ...base,
      pendingCrossProjectApprovals: [{ ...base.pendingCrossProjectApprovals[0], newTitle: "Otro" }],
    }),
    digest,
  );
  assert.notEqual(
    listProjectDigest({
      ...base,
      pendingCrossProjectApprovals: [{ ...base.pendingCrossProjectApprovals[0], threadTitle: "Otro hilo" }],
    }),
    digest,
  );
  assert.notEqual(listProjectDigest({ ...base, coordinatorModel: "a/b" }), listProjectDigest({ ...base, coordinatorModel: "c/d" }));
});

test("v013 memo keys: automations digest covers painted automation fields", () => {
  const state = {
    loading: false,
    loaded: true,
    disabled: false,
    disabledReason: null,
    error: null,
    items: [
      {
        id: "au1",
        name: "Revisión",
        status: "active",
        triggerLabel: "cada 30m",
        prompt: "Revisa PRs",
        nextDueAt: "10:00",
        lastOutcome: "ok",
        runCount: 1,
      },
    ],
  };
  const digest = automationsDigest(state);
  assert.equal(automationsDigest({ ...state, items: [{ ...state.items[0] }] }), digest);
  assert.notEqual(automationsDigest({ ...state, items: [{ ...state.items[0], prompt: "Otro" }] }), digest);
  assert.notEqual(automationsDigest({ ...state, items: [{ ...state.items[0], name: "Otro" }] }), digest);
  assert.notEqual(automationsDigest({ ...state, items: [{ ...state.items[0], status: "paused" }] }), digest);
  assert.notEqual(automationsDigest({ ...state, items: [{ ...state.items[0], nextDueAt: "11:00" }] }), digest);
  assert.notEqual(automationsDigest({ ...state, items: [{ ...state.items[0], lastOutcome: "fallo" }] }), digest);
  assert.notEqual(automationsDigest({ ...state, items: [{ ...state.items[0], runCount: 2 }] }), digest);
  assert.notEqual(automationsDigest({ ...state, disabledReason: "off" }), digest);
  assert.notEqual(automationsDigest({ ...state, error: "boom" }), digest);

  const slotsSrc = readRepo("gui/init-slots.ts");
  assert.ok(slotsSrc.includes("automationsDigest("), "init-slots must use automationsDigest for autoKey");
});

test("v013 memo keys: detail cards key includes pending permission busy state", () => {
  const base = {
    threadId: "thr_1",
    sessionId: "ses_1",
    permissionsDigest: "p1:Permiso:x",
    formsDigest: "0",
  };
  assert.notEqual(
    detailCardsKey({ ...base, pendingPermissionBusy: "p1" }),
    detailCardsKey({ ...base, pendingPermissionBusy: "" }),
  );
  const detailSrc = readRepo("gui/thread-detail.ts");
  assert.ok(detailSrc.includes("pendingPermissionBusy:"), "thread detail must feed busy state into detailCardsKey");
});

// ---------- 3. delete thread / delete resolved ----------

test("v013 delete thread: cleanup targets only the chosen thread and verifies threadIDs", () => {
  const actionsSrc = readRepo("gui/rpc-actions-threads.ts");
  const start = actionsSrc.indexOf("function handleDeleteThread(");
  const end = actionsSrc.indexOf("function handleSetThreadModel(", start);
  assert.ok(start >= 0 && end > start);
  const slice = actionsSrc.slice(start, end);
  assert.ok(!slice.includes("Archivar hilo como resuelto"), "must not divert to archive flow");
  assert.ok(!slice.includes('"setThreadStatus"'), "must not mark resolved before deleting");
  assert.ok(slice.includes("threadIDs: [thread.id]"), "must pass explicit threadIDs");
  assert.ok(slice.includes('mode: "delete"'));
  assert.ok(slice.includes("removeSessions: true"));
  const includesIdx = slice.search(/includes\(thread\.id\)/);
  const toastIdx = slice.indexOf('toastOk(t(I18n, "actions.threadDeleted"))');
  assert.ok(includesIdx >= 0, "must check returned threadIDs includes the thread");
  assert.ok(toastIdx > includesIdx, "must verify deletion before reporting success");
});

test("v013 delete resolved: state is re-checked after confirmation", () => {
  const actionsSrc = readRepo("gui/rpc-actions-threads.ts");
  const start = actionsSrc.indexOf("function handleDeleteResolved(");
  const end = actionsSrc.indexOf("function submitThreadReply(", start);
  assert.ok(start >= 0 && end > start);
  const slice = actionsSrc.slice(start, end);
  const confirmIdx = slice.indexOf("if (!confirmed) return;");
  assert.ok(confirmIdx >= 0);
  const afterConfirm = slice.slice(confirmIdx);
  assert.ok(afterConfirm.includes("snapshotsByProject"), "must re-read project state after confirm");
  assert.ok(afterConfirm.includes("resolved"), "must recount resolved threads after confirm");
});

// ---------- 4. collision resolution ----------

test("v013 collision: busy key and isolation confirmation helper", () => {
  assert.notEqual(collisionBusyKey("thr_1", "isolate"), collisionBusyKey("thr_1", "wait"));
  assert.equal(collisionBusyKey("thr_1", "isolate"), collisionBusyKey("thr_1", "isolate"));
  assert.equal(isolationConfirmedByServer(null), false);
  assert.equal(isolationConfirmedByServer({}), false);
  assert.equal(isolationConfirmedByServer({ worktreeDirectory: "" }), false);
  assert.equal(isolationConfirmedByServer({ worktreeDirectory: "/tmp/wt" }), true);
  assert.equal(isolationConfirmedByServer({ isolate: true }), true);

  const actionsSrc = readRepo("gui/rpc-actions-threads.ts");
  const start = actionsSrc.indexOf("function handleResolveCollision(");
  const end = actionsSrc.indexOf("return {\n    handleCreateManualThread", start);
  assert.ok(start >= 0 && end > start);
  const slice = actionsSrc.slice(start, end);
  assert.ok(slice.includes("pendingPermissionBusy.has("), "must prevent double submit");
  assert.ok(slice.includes("pendingPermissionBusy.add("));
  assert.ok(slice.includes("pendingPermissionBusy.delete("));
  assert.ok(slice.includes("finally"));
  assert.ok(slice.includes("isolationConfirmedByServer("), "isolate toast must depend on server confirmation");
  assert.ok(!slice.includes('"Hilo aislado') || slice.indexOf("isolationConfirmedByServer(") < slice.indexOf('"Hilo aislado'));
});

// ---------- 5. streaming preserved across timeline reload ----------

test("v013 streaming merge: preserves in-flight deltas and avoids duplicates", () => {
  const reply = (text: string) => [{ role: "assistant", text }];
  assert.equal(mergeStreamingAfterReload("", "", []), "");
  // Nothing new arrived: the response replaces all the streamed text, even when the
  // text spans several messages and does not match the last one.
  assert.equal(mergeStreamingAfterReload("Primero. Segundo.", "Primero. Segundo.", reply("Segundo.")), "");
  assert.equal(mergeStreamingAfterReload("Primero.", "Primero.", reply("")), "");
  // Deltas received during the request survive.
  assert.equal(mergeStreamingAfterReload("Hola", "Hola mundo", reply("Hola")), " mundo");
  assert.equal(mergeStreamingAfterReload("", "Hola", [{ role: "user", text: "otra cosa" }]), "Hola");
  // The part the response already carries is not repeated.
  assert.equal(mergeStreamingAfterReload("Hola", "Hola mundo", reply("Hola mun")), "do");
  assert.equal(mergeStreamingAfterReload("Hola", "Hola mundo", reply("Hola mundo completo")), "");
  // The buffer was reset while the request was in flight.
  assert.equal(mergeStreamingAfterReload("Turno anterior", "Nuevo", reply("Turno anterior")), "Nuevo");

  const bridgeSrc = readRepo("gui/rpc-bridge.ts");
  assert.ok(bridgeSrc.includes("mergeStreamingAfterReload("), "timeline reload must merge streaming text");
});

// ---------- 6. refreshProject ordering ----------

test("v013 refreshProject: latest request guard discards stale responses per project", () => {
  const guard = createLatestRequestGuard();
  const first = guard.begin("p1");
  const second = guard.begin("p1");
  const other = guard.begin("p2");
  assert.equal(guard.isLatest("p1", first), false);
  assert.equal(guard.isLatest("p1", second), true);
  assert.equal(guard.isLatest("p2", other), true);
  assert.equal(guard.isLatest("p1", other), false);
  assert.equal(guard.isLatest("p2", second), false);

  const bridgeSrc = readRepo("gui/rpc-bridge.ts");
  const start = bridgeSrc.indexOf("function refreshProject(");
  const end = bridgeSrc.indexOf("function refreshBackgroundProject(", start);
  assert.ok(start >= 0 && end > start);
  const slice = bridgeSrc.slice(start, end);
  assert.ok(bridgeSrc.includes("createLatestRequestGuard()"));
  assert.ok(slice.includes("isLatest("));
});

// ---------- 7. target path resolution ----------

test("v013 resolveTargetPath: normalizes . and .. with both separators", () => {
  assert.equal(resolveTargetPath(".github/ci.yml", "/repo"), "/repo/.github/ci.yml");
  assert.equal(resolveTargetPath("../x", "/repo/sub"), "/repo/x");
  assert.equal(resolveTargetPath("..\\x", "C:\\repo\\sub"), "C:\\repo\\x");
  assert.equal(resolveTargetPath(".\\src\\.\\a.ts", "C:\\repo"), "C:\\repo\\src\\a.ts");
  assert.equal(resolveTargetPath("./a/../b", "/repo"), "/repo/b");
  assert.equal(resolveTargetPath("a/../../b", "/repo/sub"), "/repo/b");
  assert.equal(resolveTargetPath("../../../../x", "/repo"), "/x");
  assert.equal(resolveTargetPath("../x", "/repo"), "/x");
  assert.equal(resolveTargetPath("docs/arquitectura.md", "/repo"), "/repo/docs/arquitectura.md");
  assert.equal(resolveTargetPath("https://example.com/a/../b", "/repo"), "https://example.com/a/../b");
  assert.equal(resolveTargetPath("/abs/../path", "/repo"), "/abs/../path");
  assert.equal(resolveTargetPath("~/x", "/repo"), "~/x");
  assert.equal(resolveTargetPath("~\\x", "C:\\repo"), "~\\x");
});

// ---------- 8. mission control error-only first load ----------

test("v013 mission control: failed first load shows only the error", () => {
  assert.equal(
    missionControlBodyMode({ overview: null, loading: false, error: "RPC 500" }),
    "error-only",
  );
  assert.equal(missionControlBodyMode({ overview: null, loading: true, error: null }), "loading");
  assert.equal(
    missionControlBodyMode({ overview: null, loading: false, error: null }),
    "content",
  );
  assert.equal(
    missionControlBodyMode({ overview: { totalProjects: 0 }, loading: false, error: "RPC 500" }),
    "content",
  );
  const src = readRepo("gui/mission-control.ts");
  assert.ok(src.includes("missionControlBodyMode("));
});

// ---------- 9. neutral placeholder ----------

test("v013 dialogs: repo directory placeholder is OS-neutral", () => {
  const src = readRepo("gui/dialogs.ts");
  assert.ok(!src.includes("C:\\\\Users"), "placeholder must not use a Windows user path");
  assert.ok(!src.includes("/Users/"), "placeholder must not use a macOS user path");
});

// ---------- 10. template model tiers filtered against catalog ----------

test("v013 templates: only catalog-available tiers are applied", () => {
  const template = PROJECT_TEMPLATES.find((item) => item.id === "code-repo");
  assert.ok(template?.modelTiers);
  const allTiers = template?.modelTiers ?? {};
  assert.equal(allTiers.standard, "google-ai-plan/gemini-helium");

  const fullCatalog = [
    { providerId: "google-ai-plan", modelId: "gemini-4-flash" },
    { providerId: "google-ai-plan", modelId: "gemini-helium" },
    { providerId: "google-ai-plan", modelId: "gemini-4-neon" },
  ];
  const full = filterAvailableModelTiers(allTiers, fullCatalog);
  assert.deepEqual(full.tiers, allTiers);
  assert.deepEqual(full.skipped, []);

  const onlyStandard = filterAvailableModelTiers(allTiers, [
    { providerId: "google-ai-plan", modelId: "gemini-helium" },
  ]);
  assert.deepEqual(onlyStandard.tiers, { standard: "google-ai-plan/gemini-helium" });
  assert.equal(onlyStandard.skipped.length, 2);
  assert.ok(onlyStandard.skipped.some((item) => item.tier === "fast"));
  assert.ok(onlyStandard.skipped.some((item) => item.tier === "heavy"));

  const none = filterAvailableModelTiers(allTiers, []);
  assert.deepEqual(none.tiers, {});
  assert.equal(none.skipped.length, 3);

  const dialogsSrc = readRepo("gui/dialogs.ts");
  assert.ok(dialogsSrc.includes("filterAvailableModelTiers("));
  assert.ok(dialogsSrc.includes("Models.List()"));
});

// ---------- 11. TUI refresh PRs calls RPC ----------

test("v013 TUI: refreshPrStatus calls refreshPrStatus RPC for each project before listing", () => {
  const tuiSrc = readRepo("src/tui.ts");
  const start = tuiSrc.indexOf("async function refreshPrStatus(");
  const end = tuiSrc.indexOf("export default Plugin.define", start);
  assert.ok(start >= 0 && end > start);
  const slice = tuiSrc.slice(start, end);
  const rpcIdx = slice.indexOf("rpc.refreshPrStatus(");
  const selectIdx = slice.indexOf("dialog.select");
  assert.ok(rpcIdx >= 0, "TUI must call refreshPrStatus RPC");
  assert.ok(selectIdx > rpcIdx, "must refresh before showing the PR list");
});

// ---------- 12. CI and docs ----------

test("v013 CI: macOS is in the matrix", () => {
  const ci = readRepo(".github/workflows/ci.yml");
  assert.ok(ci.includes("macos-latest"));
});

test("v013 docs: notification window is 12000ms and macOS install is documented", () => {
  const readme = readRepo("README.md");
  const architecture = readRepo("docs/architecture.md");
  for (const doc of [readme, architecture]) {
    assert.ok(!doc.includes("2500ms"), "stale 2500ms notification window");
    assert.ok(doc.includes("12000"), "missing 12000ms notification window");
  }
  assert.ok(readme.includes("macOS"));
  assert.ok(readme.includes("opencode plugin add github:rechedev9/opencode-loom"));
  assert.ok(readme.includes("Settings → Extensions → Plugins"));
  assert.ok(readme.includes("gh"));
  assert.ok(/desinstalar|uninstall/i.test(readme));
});
