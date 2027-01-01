import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  automationsTabKey,
  collisionsDigest,
  contextTabKey,
  detailBannersKey,
  detailCardsKey,
  detailChangesKey,
  detailComposerKey,
  detailErrorKey,
  detailHeaderKey,
  detailLiveKey,
  detailMessagesKey,
  detailStreamingKey,
  formsDigest,
  hashText,
  homeProjectsDigest,
  listProjectDigest,
  messagesSignature,
  missionControlKey,
  overviewShellKey,
  panelHeaderKey,
  permissionsDigest,
  prDigest,
  threadFilterKey,
  threadListRegionKey,
  threadPatchIsVisible,
  threadsDigest,
  timelinePendingDigest,
  todosSignature,
} from "../gui/memo-keys.ts";
import { createRefreshGate, refreshPlanForEvents } from "../gui/refresh-gate.ts";
import { createStreamCoalescer, type CancelableTask } from "../gui/stream-buffer.ts";
import { timelineChanged } from "../gui/timeline-diff.ts";

interface ThreadFixture {
  id: string;
  projectID: string;
  sessionID: string;
  title: string;
  goal: string;
  status: string;
  subtitle: string;
  directory: string;
  createdAt: number;
  updatedAt: number;
  branch?: string;
  tier?: string;
  model?: string;
  [key: string]: unknown;
}

interface TimelineFixture {
  loading: boolean;
  loaded: boolean;
  error: string | null;
  sessionMissing: boolean;
  messages: Array<{ id: string; role: "user" | "assistant"; text: string; tools: string[]; createdAt?: number }>;
  todos: Array<{ id: string; content: string; status: string }>;
  activeStep: { label: string; tool?: string; startedAt?: number } | null;
  pendingPermissions: Array<{ requestID: string; title: string; detail: string }>;
  pendingForms?: Array<{ formID: string; title: string; question?: string; options?: string[]; fieldKey?: string }>;
  model: string;
  updatedAt: number;
  streamingText?: string;
  activeToolLabel?: string;
  streamingStartedAt?: number;
  [key: string]: unknown;
}

interface ProjectFixture {
  id: string;
  name: string;
  goal: string;
  directory: string;
  coordinatorSessionID: string;
  instructions: string;
  pinned: boolean;
  paused: boolean;
  contextItems: unknown[];
  memory: unknown[];
  artifacts: Array<{ id: string; title: string; path: string; summary: string; createdAt: number }>;
  [key: string]: unknown;
}

interface SummaryFixture {
  id: string;
  name: string;
  goal: string;
  directory: string;
  coordinatorSessionID: string;
  pinned: boolean;
  paused: boolean;
  waitingCount: number;
  workingCount: number;
  reviewCount: number;
  totalThreads: number;
  updatedAt: number;
  archived?: boolean;
  [key: string]: unknown;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const readGui = (name: string): string => fs.readFileSync(path.join(repoRoot, "gui", name), "utf8");

function makeThread(overrides: Partial<ThreadFixture> = {}): ThreadFixture {
  return {
    id: "thr_1",
    projectID: "proj_1",
    sessionID: "ses_1",
    title: "Hilo de prueba",
    goal: "Objetivo",
    status: "working",
    subtitle: "Trabajando",
    directory: "C:/repo",
    branch: "thread/x",
    tier: "standard",
    model: "deepseek/deepseek-flash",
    createdAt: 1000,
    updatedAt: 60000,
    ...overrides,
  };
}

function makeTimeline(overrides: Partial<TimelineFixture> = {}): TimelineFixture {
  return {
    loading: false,
    loaded: true,
    error: null,
    sessionMissing: false,
    messages: [
      { id: "m1", role: "user", text: "hola", tools: [], createdAt: 1000 },
      { id: "m2", role: "assistant", text: "respuesta", tools: ["read"], createdAt: 2000 },
    ],
    todos: [{ id: "t1", content: "hacer algo", status: "in_progress" }],
    activeStep: { label: "Leer", tool: "read", startedAt: 3000 },
    pendingPermissions: [{ requestID: "p1", title: "Permiso", detail: "detalle" }],
    pendingForms: [{ formID: "f1", title: "Formulario", question: "¿Sí?", options: ["Sí", "No"] }],
    model: "deepseek/deepseek-flash",
    updatedAt: 5000,
    streamingText: "",
    activeToolLabel: "read",
    streamingStartedAt: 3000,
    ...overrides,
  };
}

function makeProjectRecord(overrides: Partial<ProjectFixture> = {}): ProjectFixture {
  return {
    id: "proj_1",
    name: "Proyecto",
    goal: "Meta",
    directory: "C:/repo",
    coordinatorSessionID: "ses_coord",
    instructions: "",
    pinned: false,
    paused: false,
    contextItems: [],
    memory: [],
    artifacts: [],
    ...overrides,
  };
}

function makeProjectSummary(overrides: Partial<SummaryFixture> = {}): SummaryFixture {
  return {
    id: "proj_1",
    name: "Proyecto",
    goal: "Meta",
    directory: "C:/repo",
    coordinatorSessionID: "ses_coord",
    pinned: false,
    paused: false,
    waitingCount: 0,
    workingCount: 1,
    reviewCount: 0,
    totalThreads: 2,
    updatedAt: 1000,
    ...overrides,
  };
}

// ---------- P1: region memo keys are independent from other regions' signals ----------

test("P1 memo keys: streaming/text/tick/diff/filter signals only invalidate their own region", () => {
  const thread = makeThread();
  const timeline = makeTimeline();
  const messagesSig = messagesSignature(timeline.messages);

  const headerBase = {
    threadId: thread.id,
    sessionId: thread.sessionID,
    title: thread.title,
    status: thread.status,
    tier: thread.tier ?? "",
    threadSubTab: "chat",
    changesLabel: "Cambios",
    busyDeleting: false,
    prDigest: prDigest(thread),
    actionBusy: "00000",
  };
  const messagesBase = {
    threadId: thread.id,
    messagesSignature: messagesSig,
    loading: false,
    loaded: true,
    error: "",
    hasStreamingText: false,
    lastReportedSummary: "",
    goal: thread.goal,
    dayTimeLabel: "Hoy 10:00",
  };
  const streamingBase = { threadId: thread.id, streamingText: "" };
  const liveBase = {
    threadId: thread.id,
    status: "working",
    activeLabel: "Trabajando",
    elapsedSince: 3000,
    liveElapsedTick: 0,
  };
  const composerBase = {
    threadId: thread.id,
    sessionId: thread.sessionID,
    status: thread.status,
    hasReplyText: false,
    sendingReply: false,
    branch: thread.branch ?? "",
    activeModelRef: "deepseek/deepseek-flash",
    projectDefaultModel: "deepseek/deepseek-flash",
    shortModelLabel: "DeepSeek Flash",
    busyModel: false,
    prDigest: prDigest(thread),
    actionBusy: "00000",
  };
  const bannersBase = {
    threadId: thread.id,
    sessionId: thread.sessionID,
    status: thread.status,
    waitingReason: "",
    collisionsDigest: collisionsDigest(thread),
    rateLimitedUntil: 0,
    snoozedUntil: 0,
    snoozeNote: "",
    queuedLabel: "",
    todosDigest: todosSignature(timeline.todos),
    permissionsCount: 0,
    formsCount: 0,
    actionBusy: "00000",
  };
  const cardsBase = {
    threadId: thread.id,
    sessionId: thread.sessionID,
    permissionsDigest: "0",
    formsDigest: "0",
  };
  const changesBase = {
    threadId: thread.id,
    sessionId: thread.sessionID,
    diffRevision: 0,
    diffMode: "split",
    sessionMissing: false,
  };
  const listBase = {
    projectId: "proj_1",
    sessionId: "ses_coord",
    threadsDigest: threadsDigest([thread]),
    timelinePendingDigest: timelinePendingDigest([thread], new Map([[thread.id, timeline]])),
    projectDigest: "proj",
    filterText: "",
    filterMode: "all",
    sortMode: "recent",
    density: "comfortable",
    cleaningMode: "",
    pendingPermissionBusy: 0,
    openGroupsDigest: "working:1",
    localUiRevision: 0,
  };

  const keys = (): Record<string, string> => ({
    header: detailHeaderKey(headerBase),
    messages: detailMessagesKey(messagesBase),
    streaming: detailStreamingKey(streamingBase),
    live: detailLiveKey(liveBase),
    composer: detailComposerKey(composerBase),
    banners: detailBannersKey(bannersBase),
    cards: detailCardsKey(cardsBase),
    changes: detailChangesKey(changesBase),
    list: threadListRegionKey(listBase),
  });
  const baseline = keys();

  // Streaming delta: only the streaming block key changes.
  const streamingOnly = keys();
  streamingOnly.streaming = detailStreamingKey({ threadId: thread.id, streamingText: "abc" });
  assert.notEqual(streamingOnly.streaming, baseline.streaming);
  for (const name of ["header", "messages", "live", "composer", "banners", "cards", "changes", "list"]) {
    assert.equal(streamingOnly[name], baseline[name], `streaming delta must not change ${name} key`);
  }

  // Typing in the composer (hasReplyText / sendingReply): only composer key changes.
  const composerTyped = {
    ...composerBase,
    hasReplyText: true,
    sendingReply: true,
  };
  assert.notEqual(detailComposerKey(composerTyped), baseline.composer);
  const afterTyping = keys();
  afterTyping.composer = detailComposerKey(composerTyped);
  for (const name of ["header", "messages", "streaming", "live", "banners", "cards", "changes", "list"]) {
    assert.equal(afterTyping[name], baseline[name], `composer typing must not change ${name} key`);
  }

  // 1s elapsed tick: only live key changes (and only while the thread is working).
  assert.notEqual(detailLiveKey({ ...liveBase, liveElapsedTick: 1 }), baseline.live);
  assert.equal(
    detailLiveKey({ ...liveBase, status: "ready_for_review", liveElapsedTick: 99 }),
    detailLiveKey({ ...liveBase, status: "ready_for_review", liveElapsedTick: 0 }),
    "tick must not affect a non-working thread's live key",
  );
  const afterTick = keys();
  afterTick.live = detailLiveKey({ ...liveBase, liveElapsedTick: 42 });
  for (const name of ["header", "messages", "streaming", "composer", "banners", "cards", "changes", "list"]) {
    assert.equal(afterTick[name], baseline[name], `tick must not change ${name} key`);
  }

  // Diff change: only the changes view key changes (plus the header label when files count changes).
  assert.notEqual(detailChangesKey({ ...changesBase, diffRevision: 7 }), baseline.changes);
  assert.notEqual(detailChangesKey({ ...changesBase, diffMode: "unified" }), baseline.changes);
  const afterDiff = keys();
  afterDiff.changes = detailChangesKey({ ...changesBase, diffRevision: 7, diffMode: "unified" });
  for (const name of ["messages", "streaming", "live", "composer", "banners", "cards", "list"]) {
    assert.equal(afterDiff[name], baseline[name], `diff change must not change ${name} key`);
  }

  // Confirmed messages / hasStreamingText flip: only messages key changes.
  const nextMessages = [...timeline.messages, { id: "m3", role: "assistant", text: "fin", tools: [], createdAt: 4000 }];
  assert.notEqual(
    detailMessagesKey({ ...messagesBase, messagesSignature: messagesSignature(nextMessages) }),
    baseline.messages,
  );
  assert.notEqual(detailMessagesKey({ ...messagesBase, hasStreamingText: true }), baseline.messages);
  const afterMessages = keys();
  afterMessages.messages = detailMessagesKey({ ...messagesBase, hasStreamingText: true });
  for (const name of ["header", "streaming", "live", "composer", "banners", "cards", "changes", "list"]) {
    assert.equal(afterMessages[name], baseline[name], `messages change must not change ${name} key`);
  }

  // Banners (todos / waiting / collisions) only affect banners key.
  assert.notEqual(
    detailBannersKey({ ...bannersBase, todosDigest: todosSignature([{ id: "t2", content: "otra", status: "completed" }]) }),
    baseline.banners,
  );
  assert.notEqual(detailBannersKey({ ...bannersBase, waitingReason: "esperando" }), baseline.banners);
  assert.notEqual(detailBannersKey({ ...bannersBase, collisionsDigest: "a:b:c" }), baseline.banners);

  // Filter typing and list changes only affect the list region key.
  assert.notEqual(threadListRegionKey({ ...listBase, filterText: "abc" }), baseline.list);
  assert.notEqual(threadListRegionKey({ ...listBase, threadsDigest: threadsDigest([makeThread({ subtitle: "otro" })]) }), baseline.list);
  assert.notEqual(threadListRegionKey({ ...listBase, localUiRevision: 1 }), baseline.list);
  assert.notEqual(threadListRegionKey({ ...listBase, openGroupsDigest: "working:0" }), baseline.list);
  // Detail keys never depend on filter/list inputs.
  for (const name of ["header", "messages", "streaming", "live", "composer", "banners", "cards", "changes"]) {
    assert.equal(keys()[name], baseline[name]);
  }

  // Busy action state (F's thread-action-state) only invalidates header/composer/banners.
  assert.notEqual(detailHeaderKey({ ...headerBase, actionBusy: "10000" }), baseline.header);
  assert.notEqual(detailComposerKey({ ...composerBase, actionBusy: "10000" }), baseline.composer);
  assert.notEqual(detailBannersKey({ ...bannersBase, actionBusy: "00001" }), baseline.banners);
  // timeline.error only invalidates the messages/error region, never streaming/composer/header/list.
  assert.notEqual(detailMessagesKey({ ...messagesBase, error: "RPC 500" }), baseline.messages);
  assert.notEqual(
    detailErrorKey({ threadId: thread.id, error: "RPC 500", loading: false, hasMessages: false }),
    detailErrorKey({ threadId: thread.id, error: "", loading: false, hasMessages: false }),
  );
  for (const name of ["header", "streaming", "live", "composer", "banners", "cards", "changes", "list"]) {
    assert.equal(keys()[name], baseline[name], `timeline error must not change ${name} key`);
  }

  // No detail key embeds raw signal versions that would rebuild everything.
  assert.ok(!baseline.messages.includes("timeline"), "messages key must not embed timeline signal versions");
  assert.equal(
    detailComposerKey({ ...composerBase, hasReplyText: false }),
    detailComposerKey({ ...composerBase, hasReplyText: false }),
  );
});

test("P1 memo keys: shell/home/mission/header/context keys separate their inputs", () => {
  const shellBase = {
    sessionId: "ses_1",
    projectId: "proj_1",
    activeTab: "threads",
    threadSubTab: "chat",
    selectedThreadId: "",
    previewKey: "none",
    panelVersion: 1,
    sidebarVersion: 1,
    timelineVersion: 1,
    streamingVersion: 1,
    liveVersion: 1,
    modelsCatalogVersion: 1,
    diffRevision: 0,
    diffMode: "split",
    filterEditorVersion: 1,
    replyEditorVersion: 1,
    loading: false,
    sendingReply: false,
    cleaningMode: "",
    settingModelThreadId: "",
    deletingThreadId: "",
    removingContextId: "",
    deletingAutomationId: "",
    memoryBusyKey: "",
    autoKey: "",
    pendingPermissionBusy: 0,
    rpcBlocked: false,
    lastError: "",
    projectsCount: 1,
  };
  const base = overviewShellKey(shellBase);
  assert.notEqual(overviewShellKey({ ...shellBase, panelVersion: 2 }), base, "panelVersion must invalidate the shell");
  assert.notEqual(overviewShellKey({ ...shellBase, sidebarVersion: 2 }), base, "sidebarVersion must invalidate the shell");
  assert.notEqual(overviewShellKey({ ...shellBase, timelineVersion: 2 }), base, "timelineVersion must invalidate the shell");
  assert.notEqual(overviewShellKey({ ...shellBase, streamingVersion: 2 }), base, "streamingVersion must invalidate the shell");
  assert.notEqual(overviewShellKey({ ...shellBase, liveVersion: 2 }), base, "liveVersion must invalidate the shell");
  assert.notEqual(overviewShellKey({ ...shellBase, filterEditorVersion: 2 }), base, "filterEditorVersion must invalidate the shell");
  assert.notEqual(overviewShellKey({ ...shellBase, replyEditorVersion: 2 }), base, "replyEditorVersion must invalidate the shell");
  assert.equal(overviewShellKey({ ...shellBase }), base);

  const headerBase = {
    projectId: "proj_1",
    sessionId: "ses_coord",
    activeTab: "threads",
    threadsLabel: "Hilos (2)",
    idleCount: 0,
    resolvedCount: 0,
    loading: false,
    cleaningMode: "",
    listDensity: "comfortable",
  };
  assert.equal(panelHeaderKey({ ...headerBase }), panelHeaderKey({ ...headerBase }));
  assert.notEqual(panelHeaderKey({ ...headerBase, loading: true }), panelHeaderKey(headerBase));
  assert.notEqual(panelHeaderKey({ ...headerBase, activeTab: "context" }), panelHeaderKey(headerBase));
  assert.equal(threadFilterKey({ projectId: "p", clearable: false }), "p:0");
  assert.notEqual(threadFilterKey({ projectId: "p", clearable: true }), threadFilterKey({ projectId: "p", clearable: false }));

  assert.notEqual(
    homeProjectsDigest([makeProjectSummary({ archived: true })]),
    homeProjectsDigest([makeProjectSummary({ archived: false })]),
  );
  assert.equal(
    homeProjectsDigest([makeProjectSummary({ updatedAt: 1 })]),
    homeProjectsDigest([makeProjectSummary({ updatedAt: 999 })]),
    "home digest should not depend on unrelated timestamps",
  );

  const mcBase = { mcVersion: 1, revision: 1, loading: false, error: "", activeProjectId: "proj_1" };
  assert.notEqual(missionControlKey({ ...mcBase, mcVersion: 2 }), missionControlKey(mcBase));
  assert.notEqual(missionControlKey({ ...mcBase, activeProjectId: "proj_2" }), missionControlKey(mcBase));

  const ctxBase = {
    projectId: "proj_1",
    sessionId: "ses_coord",
    projectDigest: "d",
    removingContextId: "",
    memoryBusyKey: "",
    modelsCatalogVersion: 0,
    localUiRevision: 0,
  };
  assert.notEqual(contextTabKey({ ...ctxBase, memoryBusyKey: "k" }), contextTabKey(ctxBase));
  const autoBase = { projectId: "proj_1", autoKey: "a", deletingAutomationId: "", localUiRevision: 0 };
  assert.notEqual(automationsTabKey({ ...autoBase, autoKey: "b" }), automationsTabKey(autoBase));
});

test("P1/P6 digests: thread rows, permissions, forms and project digests are stable and sensitive", () => {
  const thread = makeThread();
  assert.equal(threadsDigest([thread]), threadsDigest([{ ...thread }]));
  assert.notEqual(threadsDigest([thread]), threadsDigest([{ ...thread, subtitle: "cambió" }]));
  assert.equal(threadsDigest([]), hashText(""));

  const perms = [{ requestID: "p1", title: "Permiso", detail: "x" }];
  assert.equal(permissionsDigest(perms), permissionsDigest([{ requestID: "p1", title: "Permiso", detail: "x" }]));
  assert.notEqual(permissionsDigest(perms), permissionsDigest([{ requestID: "p1", title: "Permiso", detail: "y" }]));
  assert.equal(permissionsDigest([]), "0");

  const forms = [{ formID: "f1", title: "F", question: "q", options: ["a", "b"] }];
  assert.equal(formsDigest(forms), formsDigest([{ formID: "f1", title: "F", question: "q", options: ["a", "b"] }]));
  assert.notEqual(formsDigest(forms), formsDigest([{ formID: "f1", title: "F", question: "q", options: ["a", "c"] }]));
  assert.equal(formsDigest([]), "0");

  const timeline = makeTimeline();
  const withTimeline = timelinePendingDigest([thread], new Map([[thread.id, timeline]]));
  const otherTimeline = makeTimeline({ pendingPermissions: [{ requestID: "p2", title: "Otro", detail: "z" }] });
  assert.notEqual(timelinePendingDigest([thread], new Map([[thread.id, otherTimeline]])), withTimeline);
  assert.equal(timelinePendingDigest([thread], new Map()), hashText(""));

  const project = makeProjectRecord({ artifacts: [{ id: "a1", title: "Informe", path: "HANDOFF.md", summary: "", createdAt: 1 }] });
  assert.notEqual(
    listProjectDigest({ ...project, artifacts: [{ id: "a2", title: "Otro", path: "x.md", summary: "", createdAt: 2 }] }),
    listProjectDigest(project),
  );
  assert.equal(listProjectDigest(project), listProjectDigest({ ...project }));
  assert.notEqual(hashText("a"), hashText("b"));
  assert.equal(messagesSignature([]), "0");
  assert.notEqual(messagesSignature(timeline.messages), messagesSignature([{ id: "m1", role: "user", text: "cambio", tools: [] }]));
  assert.equal(todosSignature([]), "0");
  assert.notEqual(todosSignature(timeline.todos), todosSignature([{ id: "t1", content: "hacer algo", status: "completed" }]));
  assert.notEqual(prDigest(makeThread({ prNumber: 1 })), prDigest(makeThread({ prNumber: 2 })));
  assert.notEqual(collisionsDigest(makeThread({ collisions: [] })), collisionsDigest(makeThread({
    collisions: [{ filePath: "a.ts", otherThreadID: "thr_2", otherThreadTitle: "Otro", detectedAt: 1 }],
  })));
});

// ---------- P2: stream coalescing ----------

function createFakeScheduler() {
  const tasks: Array<{ callback: () => void; canceled: boolean }> = [];
  const schedule = (callback: () => void): CancelableTask => {
    const task = { callback, canceled: false };
    tasks.push(task);
    return { cancel: () => { task.canceled = true; } };
  };
  return {
    schedule,
    pendingCount: () => tasks.filter((t) => !t.canceled).length,
    runNext: () => {
      const next = tasks.shift();
      if (next && !next.canceled) next.callback();
    },
  };
}

test("P2 stream coalescer: many deltas in one frame produce a single flush with preserved text", () => {
  const scheduler = createFakeScheduler();
  const flushes: Array<{ threadID: string; text: string; startedAt: number }> = [];
  const coalescer = createStreamCoalescer({
    schedule: scheduler.schedule,
    onFlush: (threadID, text, startedAt) => flushes.push({ threadID, text, startedAt }),
    now: () => 1000,
  });

  assert.equal(coalescer.hasPending(), false);
  coalescer.enqueue("thr_1", "Hola ");
  coalescer.enqueue("thr_1", "mundo");
  coalescer.enqueue("thr_1", "!");
  assert.equal(flushes.length, 0, "no flush before the scheduled frame");
  assert.equal(coalescer.pendingChunkCount("thr_1"), 3);
  assert.equal(coalescer.hasPending("thr_1"), true);
  assert.equal(scheduler.pendingCount(), 1, "a single scheduled flush for the frame");

  scheduler.runNext();
  assert.deepEqual(flushes, [{ threadID: "thr_1", text: "Hola mundo!", startedAt: 1000 }]);
  assert.equal(coalescer.hasPending(), false);

  // Next frame produces a new scheduled flush.
  coalescer.enqueue("thr_1", " más", 2000);
  assert.equal(scheduler.pendingCount(), 1);
  scheduler.runNext();
  assert.equal(flushes.length, 2);
  assert.equal(flushes[1]?.text, " más");
  assert.equal(flushes[1]?.startedAt, 2000);
});

test("P2 stream coalescer: empty deltas ignored, multiple threads isolated, clear cancels", () => {
  const scheduler = createFakeScheduler();
  const flushes: Array<{ threadID: string; text: string }> = [];
  const coalescer = createStreamCoalescer({
    schedule: scheduler.schedule,
    onFlush: (threadID, text) => flushes.push({ threadID, text }),
    now: () => 10,
  });

  coalescer.enqueue("thr_1", "");
  assert.equal(coalescer.hasPending(), false);
  assert.equal(scheduler.pendingCount(), 0);

  coalescer.enqueue("thr_1", "a");
  coalescer.enqueue("thr_2", "b");
  coalescer.enqueue("thr_1", "c");
  scheduler.runNext();
  assert.deepEqual(flushes, [
    { threadID: "thr_1", text: "ac" },
    { threadID: "thr_2", text: "b" },
  ]);

  coalescer.enqueue("thr_1", "x");
  coalescer.clear();
  assert.equal(coalescer.hasPending(), false);
  scheduler.runNext();
  assert.equal(flushes.length, 2, "clear must cancel the scheduled flush");
});

test("P2 stream coalescer: 5000 deltas buffer as chunks without quadratic concatenation", () => {
  const scheduler = createFakeScheduler();
  let flushed = "";
  let flushCount = 0;
  const coalescer = createStreamCoalescer({
    schedule: scheduler.schedule,
    onFlush: (_threadID, text) => { flushed = text; flushCount += 1; },
    now: () => 0,
  });
  const chunk = "0123456789";
  for (let i = 0; i < 5000; i += 1) coalescer.enqueue("thr_1", chunk);
  assert.equal(flushCount, 0);
  assert.equal(coalescer.pendingChunkCount("thr_1"), 5000);
  assert.equal(scheduler.pendingCount(), 1);
  scheduler.runNext();
  assert.equal(flushCount, 1);
  assert.equal(flushed.length, 50000);
  assert.equal(flushed.slice(0, 10), chunk);
  assert.equal(flushed.slice(-10), chunk);
});

// ---------- P4: timeline payload diffing ----------

test("P4 timelineChanged: identical payloads (new refs) are equal; any visible change differs", () => {
  const base = makeTimeline();
  const clone = makeTimeline({
    messages: base.messages.map((m) => ({ ...m, tools: [...m.tools] })),
    todos: base.todos.map((t) => ({ ...t })),
    activeStep: base.activeStep ? { ...base.activeStep } : null,
    pendingPermissions: base.pendingPermissions.map((p) => ({ ...p })),
    pendingForms: (base.pendingForms ?? []).map((f) => ({ ...f, options: f.options ? [...f.options] : undefined })),
    updatedAt: 999999,
  });
  assert.equal(timelineChanged(undefined, base), true);
  assert.equal(timelineChanged(base, clone), false);

  const firstMessage = base.messages[0];
  const secondMessage = base.messages[1];
  assert.ok(firstMessage && secondMessage);
  assert.equal(timelineChanged(base, makeTimeline({ messages: [{ ...firstMessage, text: "otro" }] })), true);
  assert.equal(timelineChanged(base, makeTimeline({ messages: [firstMessage] })), true);
  assert.equal(
    timelineChanged(base, makeTimeline({ messages: [{ ...firstMessage, tools: ["x"] }, secondMessage] })),
    true,
  );
  assert.equal(timelineChanged(base, makeTimeline({ todos: [{ id: "t1", content: "hacer algo", status: "completed" }] })), true);
  assert.equal(timelineChanged(base, makeTimeline({ pendingPermissions: [] })), true);
  assert.equal(timelineChanged(base, makeTimeline({ pendingForms: [] })), true);
  assert.equal(timelineChanged(base, makeTimeline({ model: "otro/modelo" })), true);
  assert.equal(timelineChanged(base, makeTimeline({ sessionMissing: true })), true);
  assert.equal(timelineChanged(base, makeTimeline({ streamingText: "nuevo" })), true);
  assert.equal(timelineChanged(base, makeTimeline({ activeStep: { label: "Otro" } })), true);
  assert.equal(timelineChanged(base, makeTimeline({ activeToolLabel: "bash" })), true);
  assert.equal(timelineChanged(base, makeTimeline({ error: "fallo" })), true);
  assert.equal(timelineChanged(base, makeTimeline({ loading: true })), true);
  assert.equal(timelineChanged(base, makeTimeline({ loaded: false })), true);
  assert.equal(timelineChanged(base, makeTimeline({ activeStep: null })), true);
});

// ---------- P5: refresh coalescing, sequence token and refresh plan ----------

test("P5 refresh gate: coalesces concurrent refreshes, serializes runs and guards stale tokens", () => {
  const gate = createRefreshGate();
  assert.equal(gate.isInFlight(), false);
  const first = gate.begin({ sessionId: "s1" });
  assert.notEqual(first, null);
  assert.equal(gate.isInFlight(), true);
  assert.equal(gate.activeToken(), first);
  // Second and third concurrent calls are coalesced into a single pending request.
  assert.equal(gate.begin({ sessionId: "s2" }), null);
  assert.equal(gate.begin({ retryAttempt: 1 }), null);
  assert.equal(gate.isInFlight(), true);
  assert.deepEqual(gate.pendingRequest(), { sessionId: "s2", retryAttempt: 1 });

  // Sequence guard: token applies in order; older tokens are rejected after a newer apply.
  assert.equal(gate.apply(Number(first)), true);
  assert.equal(gate.apply(Number(first)), true, "re-applying the current token is allowed");

  const next = gate.finish(Number(first));
  assert.ok(next, "pending request becomes the next run");
  assert.notEqual(next?.token, first);
  assert.deepEqual(next?.request, { sessionId: "s2", retryAttempt: 1 });
  assert.equal(gate.isInFlight(), true);
  assert.equal(gate.pendingRequest(), null);

  // Stale finish is ignored and does not clear the in-flight run.
  assert.equal(gate.finish(Number(first)), null);
  assert.equal(gate.isInFlight(), true);
  assert.equal(gate.activeToken(), next?.token);

  assert.equal(gate.apply(Number(first)), false, "old token must not overwrite newer state");
  assert.equal(gate.apply(Number(next?.token)), true);

  const done = gate.finish(Number(next?.token));
  assert.equal(done, null);
  assert.equal(gate.isInFlight(), false);
  assert.equal(gate.apply(Number(first)), false);
});

test("P5 refresh gate: first request without explicit session keeps routed session", () => {
  const gate = createRefreshGate();
  const token = gate.begin({});
  assert.notEqual(token, null);
  assert.equal(gate.begin({ sessionId: "explicit" }), null);
  const next = gate.finish(Number(token));
  assert.deepEqual(next?.request, { sessionId: "explicit" });
  gate.finish(Number(next?.token));
});

test("P5 refreshPlanForEvents: project-scoped events avoid listProjects; creation/deletion go full", () => {
  const known = new Set(["proj_1", "proj_2"]);
  assert.deepEqual(refreshPlanForEvents(["project_updated"], ["proj_1"], known), {
    kind: "projects",
    projectIds: ["proj_1"],
  });
  assert.deepEqual(refreshPlanForEvents(["memory_updated", "context_item_added"], ["proj_1", "proj_2"], known), {
    kind: "projects",
    projectIds: ["proj_1", "proj_2"],
  });
  assert.deepEqual(refreshPlanForEvents(["project_created"], ["proj_3"], known), {
    kind: "all",
    projectIds: ["proj_3"],
  });
  assert.deepEqual(refreshPlanForEvents(["project_deleted"], ["proj_1"], known), {
    kind: "all",
    projectIds: ["proj_1"],
  });
  assert.deepEqual(refreshPlanForEvents(["thread_moved_out"], ["proj_1"], known), {
    kind: "all",
    projectIds: ["proj_1"],
  });
  assert.deepEqual(refreshPlanForEvents(["project_updated"], [], known), {
    kind: "all",
    projectIds: [],
  });
  assert.deepEqual(refreshPlanForEvents(["project_updated"], ["desconocido"], known), {
    kind: "all",
    projectIds: ["desconocido"],
  });
  assert.deepEqual(refreshPlanForEvents([], [], known), { kind: "none" });
});

// ---------- P6: incremental thread patch visibility ----------

test("P6 threadPatchIsVisible: touchedFiles/updatedAt-only patches are invisible; visible fields are", () => {
  const base = makeThread();
  assert.equal(threadPatchIsVisible(base, { ...base }), false);
  assert.equal(
    threadPatchIsVisible(base, { ...base, touchedFiles: ["a.ts"], worktreeDirectory: "C:/wt" }),
    false,
    "touchedFiles/worktreeDirectory are not painted",
  );
  assert.equal(
    threadPatchIsVisible(base, { ...base, updatedAt: base.updatedAt + 1000 }),
    false,
    "same minute updatedAt keeps relative time and sort stable",
  );
  assert.equal(threadPatchIsVisible(base, { ...base, updatedAt: base.updatedAt + 60000 }), true);
  assert.equal(threadPatchIsVisible(base, { ...base, status: "waiting_on_you" }), true);
  assert.equal(threadPatchIsVisible(base, { ...base, title: "Nuevo" }), true);
  assert.equal(threadPatchIsVisible(base, { ...base, subtitle: "leyendo" }), true);
  assert.equal(threadPatchIsVisible(base, { ...base, waitingReason: "¿Sigo?" }), true);
  assert.equal(threadPatchIsVisible(base, { ...base, prNumber: 12 }), true);
  assert.equal(threadPatchIsVisible(base, { ...base, prUrl: "https://github.com/x/y/pull/1" }), true);
  assert.equal(
    threadPatchIsVisible(base, { ...base, prInfo: { state: "OPEN", checkStatus: "failing", checkedAt: 1 } }),
    true,
  );
  assert.equal(threadPatchIsVisible(base, { ...base, branch: "thread/y" }), true);
  assert.equal(threadPatchIsVisible(base, { ...base, tier: "heavy" }), true);
  assert.equal(threadPatchIsVisible(base, { ...base, model: "otro/modelo" }), true);
  assert.equal(threadPatchIsVisible(base, { ...base, snoozedUntil: Date.now() }), true);
  assert.equal(threadPatchIsVisible(base, { ...base, snoozeNote: "luego" }), true);
  assert.equal(threadPatchIsVisible(base, { ...base, rateLimitedUntil: Date.now() }), true);
  assert.equal(
    threadPatchIsVisible(base, {
      ...base,
      collisions: [{ filePath: "a.ts", otherThreadID: "thr_2", otherThreadTitle: "Otro", detectedAt: 1 }],
    }),
    true,
  );
  assert.equal(threadPatchIsVisible(base, { ...base, pendingPermission: { requestID: "p1" } }), true);
  assert.equal(threadPatchIsVisible(base, { ...base, lastReportedSummary: "resumen" }), true);
  assert.equal(threadPatchIsVisible(base, { ...base, goal: "otra meta" }), true);
});

// ---------- Wiring gates (static source checks, no Rune runtime) ----------

test("P3 wiring: fireSidebar no longer fires `changed`; sidebar/header/footer follow sidebarSignal", () => {
  const initSrc = readGui("init.ts");
  assert.ok(!initSrc.includes("sidebarSignal.Fire(); changed.Fire();"), "fireSidebar must not fire changed");
  assert.ok(initSrc.includes("const fireSidebar = () => { sidebarSignal.Fire(); };"), "fireSidebar only fires sidebarSignal");
  assert.ok(initSrc.includes("const fireStreaming = () => { streamingSignal.Fire(); };"));
  assert.ok(initSrc.includes("const fireLive = () => { liveSignal.Fire(); };"));
  assert.ok(initSrc.includes("getSidebarVersion: () => sidebarSignal.Version()"));

  const sidebarSrc = readGui("sidebar.ts");
  assert.ok(!sidebarSrc.includes("app.changed.Version()"), "sidebar and project header must not read changed");
  assert.ok(sidebarSrc.includes("app.getSidebarVersion?.()"));
  const footerSrc = readGui("footer.ts");
  assert.ok(!footerSrc.includes("app.changed.Version()"), "footer must not read changed");
  assert.ok(footerSrc.includes("app.getSidebarVersion?.()"));
});

test("P1 wiring: overview panel uses region memos with dedicated keys", () => {
  const slotsSrc = readGui("init-slots.ts");
  assert.ok(slotsSrc.includes("overviewShellKey({"));
  for (const region of ["panel-header-", "thread-filter-", "thread-list-", "context-tab-", "automations-tab-"]) {
    assert.ok(slotsSrc.includes(region), `missing region memo ${region}`);
  }
  assert.ok(slotsSrc.includes("panelHeaderKey("));
  assert.ok(slotsSrc.includes("threadListRegionKey("));
  assert.ok(slotsSrc.includes("threadFilterKey("));

  const detailSrc = readGui("thread-detail.ts");
  for (const region of [
    "thread-header-",
    "thread-banners-",
    "thread-messages-",
    "thread-streaming-",
    "thread-cards-",
    "thread-live-",
    "thread-changes-",
    "thread-composer-",
  ]) {
    assert.ok(detailSrc.includes(region), `missing detail region memo ${region}`);
  }
  for (const keyFn of [
    "detailHeaderKey(",
    "detailBannersKey(",
    "detailMessagesKey(",
    "detailStreamingKey(",
    "detailCardsKey(",
    "detailLiveKey(",
    "detailChangesKey(",
    "detailComposerKey(",
  ]) {
    assert.ok(detailSrc.includes(keyFn), `missing region key ${keyFn}`);
  }
  // The streaming block is its own memo and only depends on detailStreamingKey.
  assert.ok(!detailSrc.includes("streamingText: (existing.streamingText"));
});

test("P2 wiring: session.text.delta is coalesced and never bumps timelineRevision/fireTimeline", () => {
  const eventsSrc = readGui("init-events.ts");
  const deltaStart = eventsSrc.indexOf('Server.OnEvent("session.text.delta"');
  const deltaEnd = eventsSrc.indexOf('Server.OnEvent("session.step."');
  assert.ok(deltaStart > 0 && deltaEnd > deltaStart);
  const deltaHandler = eventsSrc.slice(deltaStart, deltaEnd);
  assert.ok(deltaHandler.includes("streamCoalescer.enqueue("), "delta handler must enqueue into the coalescer");
  assert.ok(!deltaHandler.includes("fireTimeline"), "delta handler must not call fireTimeline");
  assert.ok(!deltaHandler.includes("timelineRevision"), "delta handler must not bump timelineRevision");
  assert.ok(eventsSrc.includes("fireStreaming()"), "coalesced flush fires only the streaming signal");
  assert.ok(eventsSrc.includes("createStreamCoalescer("));
  assert.ok(eventsSrc.includes("STREAM_FLUSH_INTERVAL_SEC"));

  // Step start/end only fires the live signal and schedules the diffed reload.
  const stepStart = eventsSrc.indexOf('Server.OnEvent("session.step."');
  const stepEnd = eventsSrc.indexOf('Server.OnEvent("session.",');
  const stepHandler = eventsSrc.slice(stepStart, stepEnd);
  assert.ok(stepHandler.includes("fireLive()"));
  assert.ok(!stepHandler.includes("fireTimeline"));
  assert.ok(!stepHandler.includes("timelineRevision"));
});

test("P4/P5 wiring: rpc-bridge diffs timelines, bills only the open thread and coalesces refreshAll", () => {
  const bridgeSrc = readGui("rpc-bridge.ts");
  assert.ok(bridgeSrc.includes("timelineChanged(current,"), "silent reloads must diff the payload");
  assert.ok(bridgeSrc.includes("if (changed && isThreadOpen(threadID))"), "only the open thread gets the timeline signal");
  const refreshSlice = bridgeSrc.slice(bridgeSrc.indexOf("function refreshAll("), bridgeSrc.indexOf("function refreshProject("));
  assert.ok(refreshSlice.length > 0, "expected refreshAll/runRefresh slice");
  assert.ok(!refreshSlice.includes("signals.all()"), "refreshAll must not fire signals.all()");
  // F's revoked-permission handling still escalates with signals.all().
  assert.ok(bridgeSrc.includes("if (isRpcPermissionRevoked(res))"), "revoked permission handling must stay");
  assert.ok(bridgeSrc.includes("formatRpcBlockedMessage(res, I18n)"));
  assert.ok(bridgeSrc.includes("signals.all()"));
  assert.ok(!bridgeSrc.includes('thread.status === "waiting_on_you"'), "refreshAll must not sweep waiting timelines");
  assert.ok(bridgeSrc.includes("createRefreshGate()"));
  assert.ok(bridgeSrc.includes("refreshGate.begin("));
  assert.ok(bridgeSrc.includes("refreshGate.finish("));
  assert.ok(bridgeSrc.includes("refreshGate.apply("));
  assert.ok(bridgeSrc.includes("deferredSilentTimeline"), "redundant refreshAll+loadThreadTimeline is absorbed");
  assert.ok(bridgeSrc.includes("function refreshProject("));
  assert.ok(bridgeSrc.includes("isThreadOpen(targetId)"), "throttled reload must target the open thread");

  // The unconditional finally bump is gone: timelineRevision only inside the changed+open guard.
  const bumpMatches = bridgeSrc.match(/state\.timelineRevision \+= 1/g) ?? [];
  assert.equal(bumpMatches.length, 2, "one bump for non-silent open load, one for changed open reload");

  const eventsSrc = readGui("init-events.ts");
  assert.ok(eventsSrc.includes("refreshPlanForEvents("));
  assert.ok(eventsSrc.includes("rpc.refreshProject("));
  assert.ok(eventsSrc.includes("rpc.refreshAll()"));

  const initSrc = readGui("init.ts");
  assert.ok(initSrc.includes("createDesktopNotifier("), "notifications live in desktop-notifications.ts");
  assert.ok(initSrc.includes("notifyThreadTransition: desktopNotifier.notifyThreadTransition"));
  assert.ok(initSrc.includes("desktopNotifier.notifyCoordinatorPublished(sessionId)"));
  assert.ok(!initSrc.includes("maybeNotifyThreadTransition"), "old notification helpers removed");

  const patchesSrc = readGui("snapshot-patches.ts");
  assert.ok(patchesSrc.includes("fireLive()"), "1s ticker fires only the live signal");
  assert.ok(!patchesSrc.includes("fireTimeline"), "ticker must not fire the timeline signal");
  assert.ok(patchesSrc.includes("threadPatchIsVisible(prev, patchedThread)"), "patch fires signals only on visible fields");
  assert.ok(patchesSrc.includes("if (visibleChange)"));
});
