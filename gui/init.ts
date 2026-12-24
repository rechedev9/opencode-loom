import plugin from "@opencode/plugin";
import ui from "@opencode/ui";
import {
  LABEL_FIELD,
  TEXT_FAINT,
  TEXT_HINT,
  deriveContextLabel,
  emptyAutomationsState,
  emptyProjectUsageState,
  emptyTimelineState,
  extractEventSessionId,
  formatModelRef,
  formatShortModelName,
  getArray,
  getBool,
  getNumber,
  getProp,
  getString,
  isProjectSnapshot,
  isProjectSummaryList,
  mergeThreadFromPayload,
  parseActiveStep,
  parseAutomationsPayload,
  parseModelTiers,
  parseProjectUsagePayload,
  parseTimelineMessages,
  parseTimelineTodos,
  parseWorkspaceOverview,
  extractPendingPermissions,
  mergePermissions,
  resolveTargetPath,
  unwrapRpc,
} from "./helpers";
import { renderArtifactPreview } from "./artifact-viewer";
import { registerMessageFooterSlot } from "./footer";
import { renderMissionControlView } from "./mission-control";
import { registerProjectHeaderSlot, registerSidebarSlot } from "./sidebar";
import { renderThreadDetail } from "./thread-detail";
import { registerNewThreadDialog, renderThreadsList } from "./thread-list";
import type { ThreadViewActions } from "./types";
import {
  registerContextDialogs,
  renderAutomationsTab,
  renderContextTab,
  type ContextViewCallbacks,
} from "./context-view";
import { registerProjectSettingsDialog } from "./settings";
import { PROJECT_TEMPLATES, type ProjectTemplateId } from "./templates";
import type {
  ArtifactPreviewState,
  ArtifactRecord,
  AutomationsState,
  ContextItem,
  ContextItemAddKind,
  DiffCacheEntry,
  ListDensity,
  ModelTier,
  PanelTab,
  ProjectSnapshot,
  ProjectSummary,
  ProjectUsageState,
  ProjectsApp,
  ThreadRecord,
  ThreadStatus,
  ThreadTimelineState,
  ThreadViewTab,
  WorkspaceOverview,
} from "./types";

export default plugin.defineWindow((ctx) => {
  const Server = ctx.GetService("Server");
  const Sessions = ctx.GetService("Sessions");
  const Tabs = ctx.GetService("Tabs");
  const Layout = ctx.GetService("Layout");
  const Dialog = ctx.GetService("Dialog");
  const Toast = ctx.GetService("Toast");
  const Menu = ctx.GetService("Menu");
  const Links = ctx.GetService("Links");
  const Models = ctx.GetService("Models");
  const App = ctx.GetService("App");
  const Notifications = ctx.GetService("Notifications");
  const Diff = ctx.GetService("Diff");
  const Workspace = ctx.GetService("Workspace");
  const System = ctx.GetService("System");

  const changed = ctx.CreateSignal<[]>();
  const sidebarSignal = ctx.CreateSignal<[]>();
  const panelSignal = ctx.CreateSignal<[]>();
  const timelineSignal = ctx.CreateSignal<[]>();
  const missionControlSignal = ctx.CreateSignal<[]>();

  function fireSidebar(): void {
    sidebarSignal.Fire();
    changed.Fire();
  }

  function firePanel(): void {
    panelSignal.Fire();
  }

  function fireTimeline(): void {
    timelineSignal.Fire();
  }

  function fireMissionControl(): void {
    missionControlSignal.Fire();
  }

  function fireAllUi(): void {
    sidebarSignal.Fire();
    panelSignal.Fire();
    changed.Fire();
  }

  const UI_PREFS_FILE = "ui-prefs.json";
  let listDensity: ListDensity = "comfortable";

  let projects: ProjectSummary[] = [];
  const snapshotsBySession = new Map<string, ProjectSnapshot>();
  const snapshotsByProject = new Map<string, ProjectSnapshot>();
  const selectedThreadByProject = new Map<string, string>();
  const timelinesByThread = new Map<string, ThreadTimelineState>();
  const timelineInFlight = new Set<string>();
  const pendingPermissionBusy = new Set<string>();
  const diffCache = new Map<string, DiffCacheEntry>();

  // Automations & usage state per project
  const automationsByProject = new Map<string, AutomationsState>();
  const usageByProject = new Map<string, ProjectUsageState>();

  // Window visibility & thread status tracking for native notifications + taskbar badge
  let windowVisible = true;
  const initializedProjects = new Set<string>();
  const lastKnownThreadStatuses = new Map<string, ThreadStatus>();

  let activeTab: PanelTab = "threads";
  let threadSubTab: ThreadViewTab = "chat";
  let selectedThreadId: string | null = null;
  let lastError: string | null = null;
  let rpcBlocked = false;
  let loading = false;
  let lastLoadedSessionId: string | null = null;
  let timelineRevision = 0;
  let modelsCatalogVersion = 0;
  let diffRevision = 0;

  // Live thread updates (throttled ~500ms) + working elapsed ticker + RPC debounce
  const LIVE_TIMELINE_THROTTLE_MS = 500;
  const RPC_PROJECTS_DEBOUNCE_SEC = 0.15;
  let lastLiveTimelineFetchAt = 0;
  let pendingLiveTimelineTask: TaskHandle | null = null;
  let pendingLiveTimelineThreadId: string | null = null;
  let rpcProjectsDebounceTask: TaskHandle | null = null;
  const pendingRpcProjectIds = new Set<string>();
  let liveElapsedTick = 0;
  let liveElapsedTask: TaskHandle | null = null;

  let cleaningMode: "idle" | "resolved" | null = null;
  let creatingProject = false;
  let selectedTemplateId: ProjectTemplateId = "blank";
  let sendingReply = false;
  let settingModelThreadId: string | null = null;
  let deletingThreadId: string | null = null;

  // New thread dialog state
  let newThreadProjectId: string | null = null;
  let newThreadTier: ModelTier = "standard";
  let newThreadIsolate = true;
  let spawningThread = false;

  // Context & automations dialog state
  let contextProjectId: string | null = null;
  let contextKind: ContextItemAddKind = "file";
  let addingContextItem = false;
  let removingContextId: string | null = null;
  let automationProjectId: string | null = null;
  let automationTriggerKind: "every" | "cron" | "at" = "every";
  let creatingAutomation = false;
  let deletingAutomationId: string | null = null;

  // Settings dialog state
  let settingsProjectId: string | null = null;
  let settingsPinned = true;
  let settingsPaused = false;
  let settingsCrossProject = false;
  let settingsAutoFixCi = false;
  let settingsAutoEscalateTier = false;
  let savingSettings = false;
  let addingMemory = false;
  let memoryBusyKey: string | null = null;

  // Mission Control & Artifact preview state
  let missionControlOverview: WorkspaceOverview | null = null;
  let missionControlLoading = false;
  let missionControlPendingRefresh = false;
  let missionControlPendingSilent = true;
  let missionControlError: string | null = null;
  let missionControlRevision = 0;
  let artifactPreview: ArtifactPreviewState | null = null;
  let artifactPreviewProjectId: string | null = null;
  let artifactPreviewSessionId: string | null = null;
  let artifactPreviewRevision = 0;

  const openGroups: Record<string, boolean> = {
    waiting_on_you: true,
    ready_for_review: true,
    working: true,
    landing: true,
    queued: true,
    idle: true,
    snoozed: false,
    resolved: false,
  };

  // Editors (created in deterministic order for hot-reload state preservation)
  const filterEditor = ctx.CreateEditor("");
  const replyEditor = ctx.CreateEditor("");

  const nameEditor = ctx.CreateEditor("");
  const goalEditor = ctx.CreateEditor("");
  const directoryEditor = ctx.CreateEditor("");
  const instructionsEditor = ctx.CreateEditor("");

  const settingsNameEditor = ctx.CreateEditor("");
  const settingsGoalEditor = ctx.CreateEditor("");
  const settingsInstructionsEditor = ctx.CreateEditor("");
  const settingsCoordinatorModelEditor = ctx.CreateEditor("");
  const settingsThreadModelEditor = ctx.CreateEditor("");
  const settingsTierFastEditor = ctx.CreateEditor("");
  const settingsTierStandardEditor = ctx.CreateEditor("");
  const settingsTierHeavyEditor = ctx.CreateEditor("");
  const settingsMaxConcurrentEditor = ctx.CreateEditor("0");
  const memoryKeyEditor = ctx.CreateEditor("");
  const memoryContentEditor = ctx.CreateEditor("");

  const newThreadTitleEditor = ctx.CreateEditor("");
  const newThreadPromptEditor = ctx.CreateEditor("");
  const contextTargetEditor = ctx.CreateEditor("");
  const contextLabelEditor = ctx.CreateEditor("");
  const automationNameEditor = ctx.CreateEditor("");
  const automationScheduleEditor = ctx.CreateEditor("");
  const automationPromptEditor = ctx.CreateEditor("");
  const settingsVerifyCommandEditor = ctx.CreateEditor("");

  async function loadUiPrefs(): Promise<void> {
    try {
      if (typeof App.ReadDataFileAsync !== "function") return;
      const raw = await App.ReadDataFileAsync(UI_PREFS_FILE);
      if (!raw) return;
      const parsed: unknown = JSON.parse(raw);
      const savedDensity = getString(parsed, "listDensity");
      if (savedDensity === "compact" || savedDensity === "comfortable") {
        if (listDensity !== savedDensity) {
          listDensity = savedDensity;
          firePanel();
        }
      }
    } catch {
      // Safe fallback to default comfortable density
    }
  }

  async function saveUiPrefs(): Promise<void> {
    try {
      if (typeof App.WriteDataFileAsync !== "function") return;
      await App.WriteDataFileAsync(
        UI_PREFS_FILE,
        JSON.stringify({ listDensity }, null, 2),
      );
    } catch {
      // Ignore persistence failures on unsupported hosts
    }
  }

  function setListDensity(next: ListDensity): void {
    if (listDensity === next) return;
    listDensity = next;
    firePanel();
    task.spawn(saveUiPrefs);
  }

  function focusReplyEditorDeferred(): void {
    task.delay(0.02, () => {
      replyEditor.Focus();
    });
  }

  function updateAppBadge(): void {
    let totalWaiting = 0;
    if (projects.length > 0) {
      for (const project of projects) {
        totalWaiting += Math.max(0, project.waitingCount);
      }
    } else {
      for (const snap of snapshotsByProject.values()) {
        for (const thread of snap.threads) {
          if (thread.status === "waiting_on_you") {
            totalWaiting += 1;
          }
        }
      }
    }
    App.SetBadge(totalWaiting > 0 ? totalWaiting : 0);
  }

  function maybeNotifyThreadTransition(
    projectName: string,
    coordinatorSessionID: string,
    prevStatus: ThreadStatus | undefined,
    thread: ThreadRecord,
    projectInitialized: boolean,
  ): void {
    if (!projectInitialized) return;
    const becameWaiting =
      thread.status === "waiting_on_you" && prevStatus !== "waiting_on_you";
    const finishedAfterWorking =
      prevStatus === "working" &&
      (thread.status === "ready_for_review" ||
        thread.status === "idle" ||
        thread.status === "resolved");

    if ((!becameWaiting && !finishedAfterWorking) || windowVisible) {
      return;
    }

    Notifications.Notify({
      id: `thread-${thread.id}-${thread.status}-${thread.updatedAt}`,
      title: becameWaiting
        ? `${projectName}: ${thread.title}`
        : `${thread.title} completado`,
      body: becameWaiting
        ? thread.waitingReason ?? thread.subtitle ?? "Esperando tu respuesta"
        : thread.subtitle || "El hilo ha terminado su tarea.",
      sessionId: coordinatorSessionID,
      variant: "default",
      sound: true,
      onClick: () => {
        openThreadInPanel(thread);
      },
    });
  }

  function applySessionOwnership(snapshot: ProjectSnapshot): void {
    Sessions.SetOwner(snapshot.project.coordinatorSessionID, {
      badge: "Proyecto",
      hideFromList: false,
    });
    for (const thread of snapshot.threads) {
      Sessions.SetOwner(thread.sessionID, {
        badge: snapshot.project.name,
        hideFromList: true,
      });
    }
  }

  function storeSnapshot(snapshot: ProjectSnapshot): void {
    const projectInitialized = initializedProjects.has(snapshot.project.id);
    for (const thread of snapshot.threads) {
      const prevStatus = lastKnownThreadStatuses.get(thread.id);
      maybeNotifyThreadTransition(
        snapshot.project.name,
        snapshot.project.coordinatorSessionID,
        prevStatus,
        thread,
        projectInitialized,
      );
      lastKnownThreadStatuses.set(thread.id, thread.status);
    }
    initializedProjects.add(snapshot.project.id);

    snapshotsByProject.set(snapshot.project.id, snapshot);
    snapshotsBySession.set(snapshot.project.coordinatorSessionID, snapshot);
    for (const thread of snapshot.threads) {
      snapshotsBySession.set(thread.sessionID, snapshot);
    }
    applySessionOwnership(snapshot);
    updateAppBadge();
  }

  function findThreadById(threadID: string): ThreadRecord | null {
    const routedId = Sessions.Routed()?.id;
    const routedSnap = routedId ? snapshotsBySession.get(routedId) : undefined;
    if (routedSnap) {
      const match = routedSnap.threads.find((t) => t.id === threadID);
      if (match) return match;
    }
    for (const snap of snapshotsByProject.values()) {
      const match = snap.threads.find((t) => t.id === threadID);
      if (match) return match;
    }
    return null;
  }

  function applyThreadSnapshotUpdate(threadID: string, rawThread: unknown): void {
    if (typeof rawThread !== "object" || rawThread === null) return;
    for (const [projectId, snap] of snapshotsByProject.entries()) {
      const idx = snap.threads.findIndex((t) => t.id === threadID);
      if (idx === -1) continue;
      const prev = snap.threads[idx];
      if (!prev) continue;
      const merged = mergeThreadFromPayload(prev, rawThread);
      const prevKnown = lastKnownThreadStatuses.get(merged.id) ?? prev.status;
      maybeNotifyThreadTransition(
        snap.project.name,
        snap.project.coordinatorSessionID,
        prevKnown,
        merged,
        initializedProjects.has(projectId),
      );
      lastKnownThreadStatuses.set(merged.id, merged.status);

      const nextThreads = snap.threads.map((t, i) => (i === idx ? merged : t));
      const nextSnap: ProjectSnapshot = { project: snap.project, threads: nextThreads };
      snapshotsByProject.set(projectId, nextSnap);
      snapshotsBySession.set(nextSnap.project.coordinatorSessionID, nextSnap);
      for (const item of nextThreads) {
        snapshotsBySession.set(item.sessionID, nextSnap);
      }
      updateAppBadge();
      if (
        prev.status !== merged.status ||
        prev.subtitle !== merged.subtitle ||
        prev.waitingReason !== merged.waitingReason ||
        prev.prNumber !== merged.prNumber
      ) {
        fireSidebar();
        firePanel();
      }
      return;
    }
  }

  function getOpenThreadForActiveProject(): ThreadRecord | null {
    const routedId = Sessions.Routed()?.id;
    const routedSnap = routedId ? snapshotsBySession.get(routedId) : undefined;
    if (routedSnap) {
      const remembered = selectedThreadByProject.get(routedSnap.project.id);
      if (!remembered) return null;
      return routedSnap.threads.find((t) => t.id === remembered) ?? null;
    }
    return selectedThreadId ? findThreadById(selectedThreadId) : null;
  }

  function ensureLiveElapsedTicker(): void {
    const activeThread = getOpenThreadForActiveProject();
    const shouldTick = Boolean(activeThread && activeThread.status === "working");
    if (!shouldTick) {
      if (liveElapsedTask) {
        liveElapsedTask.cancel();
        liveElapsedTask = null;
      }
      return;
    }
    if (liveElapsedTask) return;
    liveElapsedTask = task.delay(1, () => {
      liveElapsedTask = null;
      const current = getOpenThreadForActiveProject();
      if (!current || current.status !== "working") return;
      liveElapsedTick += 1;
      fireTimeline();
      ensureLiveElapsedTicker();
    });
  }

  function getOrCreateThreadDiff(sessionId: string): DiffDocument | null {
    if (!sessionId) return null;
    const existing = diffCache.get(sessionId);
    if (existing) return existing.doc;

    const doc = Diff.Open({ sessionId, source: "git" });
    const conn = doc.Changed.Connect(() => {
      diffRevision += 1;
      fireTimeline();
    });
    diffCache.set(sessionId, { sessionId, doc, conn });
    return doc;
  }

  function releaseThreadDiff(sessionId: string): void {
    const entry = diffCache.get(sessionId);
    if (!entry) return;
    entry.conn.Disconnect();
    entry.doc.Close();
    diffCache.delete(sessionId);
  }

  function loadThreadTimeline(threadID: string, silent = false): void {
    if (timelineInFlight.has(threadID)) return;
    timelineInFlight.add(threadID);
    const existing = timelinesByThread.get(threadID) ?? emptyTimelineState();
    if (!silent) {
      timelinesByThread.set(threadID, {
        ...existing,
        loading: true,
        error: null,
      });
      timelineRevision += 1;
      fireTimeline();
    }

    task.spawn(async () => {
      try {
        const res = await Server.RpcAsync<unknown>("projects", "getThreadTimeline", {
          threadID,
          limit: 30,
        });
        const current = timelinesByThread.get(threadID) ?? emptyTimelineState();
        if (!res.ok) {
          timelinesByThread.set(threadID, {
            ...current,
            loading: false,
            loaded: true,
            error: res.error ?? `Error ${res.status}`,
            sessionMissing: res.status === 404 ? true : current.sessionMissing,
            updatedAt: Date.now(),
          });
        } else {
          const payload = unwrapRpc(res.json);
          const messages = parseTimelineMessages(payload);
          const todos = parseTimelineTodos(payload);
          const activeStep = parseActiveStep(payload);
          const sessionMissing = getBool(payload, "sessionMissing") ?? false;
          const threadObj = getProp(payload, "thread");
          const payloadPerms = mergePermissions(
            extractPendingPermissions(payload),
            extractPendingPermissions(threadObj),
          );
          const model =
            formatModelRef(getProp(payload, "model")) ||
            formatModelRef(getProp(threadObj, "model")) ||
            current.model;

          if (threadObj) {
            applyThreadSnapshotUpdate(threadID, threadObj);
          }

          const prevPermKey = current.pendingPermissions.map((p) => p.requestID).join(",");
          const nextPermKey = payloadPerms.map((p) => p.requestID).join(",");

          timelinesByThread.set(threadID, {
            loading: false,
            loaded: true,
            error: null,
            sessionMissing,
            messages,
            todos,
            activeStep,
            pendingPermissions: payloadPerms,
            model,
            updatedAt: Date.now(),
            streamingText: "",
            activeToolLabel: undefined,
            streamingStartedAt: undefined,
          });
          if (prevPermKey !== nextPermKey) {
            firePanel();
          }
        }
      } catch (err) {
        const current = timelinesByThread.get(threadID) ?? emptyTimelineState();
        timelinesByThread.set(threadID, {
          ...current,
          loading: false,
          loaded: true,
          error: String(err),
          updatedAt: Date.now(),
        });
      } finally {
        timelineInFlight.delete(threadID);
        timelineRevision += 1;
        ensureLiveElapsedTicker();
        fireTimeline();
      }
    });
  }

  function scheduleLiveTimelineReload(threadID: string): void {
    const now = Date.now();
    const elapsed = now - lastLiveTimelineFetchAt;
    if (elapsed >= LIVE_TIMELINE_THROTTLE_MS && !timelineInFlight.has(threadID)) {
      if (pendingLiveTimelineTask) {
        pendingLiveTimelineTask.cancel();
        pendingLiveTimelineTask = null;
      }
      pendingLiveTimelineThreadId = null;
      lastLiveTimelineFetchAt = now;
      loadThreadTimeline(threadID, true);
      return;
    }

    pendingLiveTimelineThreadId = threadID;
    if (pendingLiveTimelineTask) return;
    const waitMs = Math.max(120, LIVE_TIMELINE_THROTTLE_MS - elapsed);
    pendingLiveTimelineTask = task.delay(waitMs / 1000, () => {
      pendingLiveTimelineTask = null;
      const targetId = pendingLiveTimelineThreadId;
      pendingLiveTimelineThreadId = null;
      if (!targetId || targetId !== selectedThreadId) return;
      lastLiveTimelineFetchAt = Date.now();
      loadThreadTimeline(targetId, true);
    });
  }

  function isRpcPermissionRevoked(res: { status: number; error?: string; text: string }): boolean {
    if (res.status === 403) return true;
    const msg = `${res.error ?? ""} ${res.text ?? ""}`.toLowerCase();
    return (
      msg.includes("prohibid") ||
      msg.includes("forbidden") ||
      msg.includes("capability") ||
      msg.includes("server-rpc") ||
      msg.includes("not allowed")
    );
  }

  function isTransientReloadFailure(res: { status: number; error?: string; text: string }): boolean {
    if (isRpcPermissionRevoked(res)) return false;
    return res.status === 0 || res.status === 404 || res.status === 502 || res.status === 503;
  }

  function renderConnectionBanner(view: View, sessionId?: string): UiNode | null {
    if (!lastError && !rpcBlocked) return null;
    if (rpcBlocked) {
      return ui.frame(
        {
          direction: "col",
          w: "full",
          px: 10,
          py: 8,
          gap: 6,
          radius: 6,
          fill: "status-warning-bg",
        },
        [
          ui.text(
            "RPC pausado: el plugin cambió en disco y requiere volver a aprobar/recargar en Extensiones → Plugins. La lista inferior puede estar desactualizada.",
            {
              size: 11,
              color: "status-warning",
              wrap: true,
            },
          ),
          ui.row({ align: "center", gap: 6 }, [
            ui.button({
              text: "Abrir Ajustes",
              icon: "settings-gear",
              size: "small",
              variant: "outline",
              onPress: view.Handler(() => Layout.OpenSettings()),
            }),
            ui.button({
              text: "Reintentar",
              icon: "refresh",
              size: "small",
              variant: "ghost",
              onPress: view.Handler(() => {
                rpcBlocked = false;
                refreshAll(sessionId);
              }),
            }),
          ]),
        ],
      );
    }
    return ui.frame(
      {
        direction: "col",
        w: "full",
        px: 10,
        py: 8,
        gap: 6,
        radius: 6,
        fill: "status-danger-bg",
      },
      [
        ui.text(lastError ?? "Error de conexión RPC", {
          size: 11,
          color: "status-danger-strong",
          wrap: true,
        }),
        ui.row({ align: "center", gap: 6 }, [
          ui.button({
            text: "Reintentar",
            icon: "refresh",
            size: "small",
            variant: "ghost",
            onPress: view.Handler(() => refreshAll(sessionId)),
          }),
        ]),
      ],
    );
  }

  function refreshAll(explicitSessionId?: string, retryAttempt = 0): void {
    loading = true;
    if (retryAttempt === 0) {
      lastError = null;
    }
    let scheduledTransientRetry = false;
    task.spawn(async () => {
      try {
        const listRes = await Server.RpcAsync<unknown>("projects", "listProjects", {});
        if (!listRes.ok) {
          if (isRpcPermissionRevoked(listRes)) {
            rpcBlocked = true;
            lastError = `RPC bloqueado (${listRes.status}): ${listRes.error ?? listRes.text}`;
            return;
          }
          if (isTransientReloadFailure(listRes) && retryAttempt < 2) {
            scheduledTransientRetry = true;
            task.delay(0.45, () => refreshAll(explicitSessionId, retryAttempt + 1));
            return;
          }
          lastError = `RPC listProjects falló (${listRes.status}): ${listRes.error ?? listRes.text}`;
        } else {
          rpcBlocked = false;
          const listPayload = unwrapRpc(listRes.json);
          const rawProjects = getProp(listPayload, "projects");
          if (isProjectSummaryList(rawProjects)) {
            projects = rawProjects;
            updateAppBadge();
          }
        }

        const targetSessionId = explicitSessionId ?? Sessions.Routed()?.id;
        if (targetSessionId) {
          lastLoadedSessionId = targetSessionId;
          const snapRes = await Server.RpcAsync<unknown>("projects", "getProject", {
            sessionID: targetSessionId,
          });
          if (!snapRes.ok) {
            if (isRpcPermissionRevoked(snapRes)) {
              rpcBlocked = true;
              lastError = `RPC bloqueado (${snapRes.status}): ${snapRes.error ?? snapRes.text}`;
              return;
            }
            if (isTransientReloadFailure(snapRes) && retryAttempt < 2) {
              scheduledTransientRetry = true;
              task.delay(0.45, () => refreshAll(explicitSessionId, retryAttempt + 1));
              return;
            }
            lastError = `RPC getProject falló (${snapRes.status}): ${snapRes.error ?? snapRes.text}`;
          } else {
            rpcBlocked = false;
            const snapPayload = unwrapRpc(snapRes.json);
            const rawSnap = getProp(snapPayload, "snapshot");
            if (isProjectSnapshot(rawSnap)) {
              storeSnapshot(rawSnap);
              const rememberedId = selectedThreadByProject.get(rawSnap.project.id) ?? null;
              if (rememberedId) {
                if (rawSnap.threads.some((t) => t.id === rememberedId)) {
                  selectedThreadId = rememberedId;
                } else {
                  selectedThreadByProject.delete(rawSnap.project.id);
                  if (selectedThreadId === rememberedId) {
                    selectedThreadId = null;
                  }
                }
              } else if (
                selectedThreadId &&
                !rawSnap.threads.some((t) => t.id === selectedThreadId)
              ) {
                selectedThreadId = null;
              }
              for (const thread of rawSnap.threads) {
                if (thread.status === "waiting_on_you") {
                  loadThreadTimeline(thread.id, true);
                }
              }
            }
          }
        }
      } catch (err) {
        lastError = String(err);
      } finally {
        if (!scheduledTransientRetry) {
          loading = false;
          ensureLiveElapsedTicker();
          fireAllUi();
          if (selectedThreadId && !rpcBlocked) {
            loadThreadTimeline(selectedThreadId, true);
          }
        }
      }
    });
  }

  function refreshBackgroundProject(projectID: string): void {
    task.spawn(async () => {
      const res = await Server.RpcAsync<unknown>("projects", "getProject", { projectID });
      if (!res.ok) return;
      const payload = unwrapRpc(res.json);
      const rawSnap = getProp(payload, "snapshot");
      if (isProjectSnapshot(rawSnap)) {
        storeSnapshot(rawSnap);
        fireSidebar();
        firePanel();
      }
    });
  }

  function openProject(project: ProjectSummary): void {
    const remembered = selectedThreadByProject.get(project.id) ?? null;
    selectedThreadId = remembered;
    artifactPreview = null;
    artifactPreviewProjectId = null;
    Tabs.Open({ sessionId: project.coordinatorSessionID, focus: true });
    Layout.OpenPanel("overview");
    ensureLiveElapsedTicker();
    fireAllUi();
    refreshAll(project.coordinatorSessionID);
  }

  function openThreadTab(thread: ThreadRecord): void {
    Tabs.Open({ sessionId: thread.sessionID, focus: true });
  }

  function selectThread(thread: ThreadRecord): void {
    selectedThreadId = thread.id;
    selectedThreadByProject.set(thread.projectID, thread.id);
    artifactPreview = null;
    artifactPreviewProjectId = null;
    threadSubTab = "chat";
    replyEditor.SetText("");
    ensureLiveElapsedTicker();
    firePanel();
    loadThreadTimeline(thread.id, false);
    if (thread.status === "waiting_on_you") {
      focusReplyEditorDeferred();
    }
  }

  function openThreadInPanel(thread: ThreadRecord): void {
    const snap = snapshotsByProject.get(thread.projectID);
    const routedId = Sessions.Routed()?.id;
    if (snap && routedId !== snap.project.coordinatorSessionID) {
      Tabs.Open({ sessionId: snap.project.coordinatorSessionID, focus: true });
    }
    activeTab = "threads";
    selectedThreadId = thread.id;
    selectedThreadByProject.set(thread.projectID, thread.id);
    artifactPreview = null;
    artifactPreviewProjectId = null;
    threadSubTab = "chat";
    replyEditor.SetText("");
    Layout.OpenPanel("overview");
    ensureLiveElapsedTicker();
    fireAllUi();
    loadThreadTimeline(thread.id, false);
    if (thread.status === "waiting_on_you") {
      focusReplyEditorDeferred();
    }
  }

  function closeSelectedThread(projectId: string): void {
    selectedThreadByProject.delete(projectId);
    selectedThreadId = null;
    threadSubTab = "chat";
    ensureLiveElapsedTicker();
    firePanel();
  }

  function openNewProjectDialog(): void {
    selectedTemplateId = "blank";
    nameEditor.SetText("");
    goalEditor.SetText("");
    directoryEditor.SetText("");
    instructionsEditor.SetText("");
    changed.Fire();
    Dialog.Open("new-project");
  }

  function openNewThreadDialog(projectID: string): void {
    newThreadProjectId = projectID;
    newThreadTier = "standard";
    newThreadIsolate = true;
    newThreadTitleEditor.SetText("");
    newThreadPromptEditor.SetText("");
    changed.Fire();
    Dialog.Open("new-thread");
  }

  function openAddContextDialog(projectID: string): void {
    contextProjectId = projectID;
    contextKind = "file";
    contextTargetEditor.SetText("");
    contextLabelEditor.SetText("");
    changed.Fire();
    Dialog.Open("add-context-item");
  }

  function openNewAutomationDialog(projectID: string): void {
    automationProjectId = projectID;
    automationTriggerKind = "every";
    automationNameEditor.SetText("");
    automationScheduleEditor.SetText("");
    automationPromptEditor.SetText("");
    changed.Fire();
    Dialog.Open("new-automation");
  }

  function loadProjectUsage(projectID: string, force = false): void {
    const current = usageByProject.get(projectID) ?? emptyProjectUsageState();
    if (current.loading) return;
    if (current.loaded && !force) return;

    usageByProject.set(projectID, {
      ...current,
      loading: true,
      error: null,
    });
    changed.Fire();

    task.spawn(async () => {
      try {
        const res = await Server.RpcAsync<unknown>("projects", "getProjectUsage", {
          projectID,
        });
        if (!res.ok) {
          usageByProject.set(projectID, {
            loading: false,
            loaded: true,
            error:
              res.status === 404
                ? "El servidor actual aún no expone métricas de uso por proyecto."
                : res.error ?? `Error ${res.status}`,
            usage: null,
          });
        } else {
          const payload = unwrapRpc(res.json);
          usageByProject.set(projectID, {
            loading: false,
            loaded: true,
            error: null,
            usage: parseProjectUsagePayload(payload),
          });
        }
      } catch (err) {
        usageByProject.set(projectID, {
          loading: false,
          loaded: true,
          error: String(err),
          usage: null,
        });
      } finally {
        changed.Fire();
      }
    });
  }

  function openProjectSettings(snap: ProjectSnapshot): void {
    settingsProjectId = snap.project.id;
    snapshotsByProject.set(snap.project.id, snap);
    settingsNameEditor.SetText(snap.project.name);
    settingsGoalEditor.SetText(snap.project.goal);
    settingsInstructionsEditor.SetText(snap.project.instructions);
    settingsCoordinatorModelEditor.SetText(formatModelRef(snap.project.coordinatorModel));
    settingsThreadModelEditor.SetText(formatModelRef(snap.project.threadModel));
    const tiers = parseModelTiers(snap.project.modelTiers);
    settingsTierFastEditor.SetText(tiers.fast ?? "");
    settingsTierStandardEditor.SetText(tiers.standard ?? "");
    settingsTierHeavyEditor.SetText(tiers.heavy ?? "");
    settingsMaxConcurrentEditor.SetText(
      snap.project.maxConcurrentThreads !== undefined
        ? String(snap.project.maxConcurrentThreads)
        : "0",
    );
    settingsPinned = snap.project.pinned;
    settingsPaused = snap.project.paused;
    settingsCrossProject = Boolean(snap.project.allowCrossProjectMessaging);
    settingsVerifyCommandEditor.SetText(snap.project.verifyCommand ?? "");
    settingsAutoFixCi = Boolean(snap.project.autoFixCi);
    settingsAutoEscalateTier = Boolean(snap.project.autoEscalateTier);
    memoryKeyEditor.SetText("");
    memoryContentEditor.SetText("");
    changed.Fire();
    loadProjectUsage(snap.project.id, true);
    Dialog.Open("project-settings");
  }

  function openProjectSettingsBySummary(project: ProjectSummary): void {
    const cached = snapshotsByProject.get(project.id);
    if (cached) {
      openProjectSettings(cached);
      return;
    }
    task.spawn(async () => {
      const res = await Server.RpcAsync<unknown>("projects", "getProject", {
        projectID: project.id,
      });
      if (!res.ok) {
        Toast.Show({
          title: res.error ?? "No se pudieron cargar los ajustes del proyecto",
          variant: "error",
        });
        return;
      }
      const payload = unwrapRpc(res.json);
      const rawSnap = getProp(payload, "snapshot");
      if (isProjectSnapshot(rawSnap)) {
        storeSnapshot(rawSnap);
        openProjectSettings(rawSnap);
      } else {
        Toast.Show({ title: "No se encontró el proyecto", variant: "error" });
      }
    });
  }

  function handleCreateManualThread(): void {
    if (spawningThread || !newThreadProjectId) return;
    const title = newThreadTitleEditor.Text().trim();
    const prompt = newThreadPromptEditor.Text().trim();
    if (!title || !prompt) return;

    const projectID = newThreadProjectId;
    const tier = newThreadTier;
    const isolate = newThreadIsolate;

    spawningThread = true;
    changed.Fire();
    task.spawn(async () => {
      try {
        let res = await Server.RpcAsync<unknown>("projects", "spawnThread", {
          projectID,
          title,
          prompt,
          tier,
          isolate,
        });

        // Graceful fallback if server schema doesn't accept `tier`
        if (!res.ok && res.status === 400) {
          const snap = snapshotsByProject.get(projectID);
          const tiers = snap ? parseModelTiers(snap.project.modelTiers) : {};
          const fallbackModel =
            tier === "fast"
              ? tiers.fast
              : tier === "heavy"
                ? tiers.heavy
                : tiers.standard;
          res = await Server.RpcAsync<unknown>("projects", "spawnThread", {
            projectID,
            title,
            prompt,
            isolate,
            ...(fallbackModel ? { model: fallbackModel } : {}),
          });
        }

        if (!res.ok) {
          Toast.Show({
            title: res.error ?? "No se pudo lanzar el hilo",
            variant: "error",
          });
          return;
        }

        const payload = unwrapRpc(res.json);
        const rawThread = getProp(payload, "thread");
        const createdThreadId = getString(rawThread, "id");
        Dialog.Close();
        Toast.Show({ title: `Hilo "${title}" iniciado`, variant: "success" });

        const snap = snapshotsByProject.get(projectID);
        if (createdThreadId) {
          selectedThreadByProject.set(projectID, createdThreadId);
          selectedThreadId = createdThreadId;
          activeTab = "threads";
          threadSubTab = "chat";
        }
        refreshAll(snap?.project.coordinatorSessionID ?? Sessions.Routed()?.id);
      } finally {
        spawningThread = false;
        changed.Fire();
      }
    });
  }

  function handleAddContextItem(): void {
    if (addingContextItem || !contextProjectId) return;
    const target = contextTargetEditor.Text().trim();
    if (!target) return;
    const label = contextLabelEditor.Text().trim() || deriveContextLabel(target);
    const projectID = contextProjectId;
    const kind = contextKind;

    addingContextItem = true;
    changed.Fire();
    task.spawn(async () => {
      try {
        const res = await Server.RpcAsync<unknown>("projects", "addContextItem", {
          projectID,
          kind,
          target,
          label,
        });
        const payload = unwrapRpc(res.json);
        const rawSnap = getProp(payload, "snapshot");
        if (!res.ok) {
          Toast.Show({
            title: res.error ?? "No se pudo añadir el elemento de contexto",
            variant: "error",
          });
          return;
        }
        if (isProjectSnapshot(rawSnap)) {
          storeSnapshot(rawSnap);
        }
        Dialog.Close();
        Toast.Show({ title: "Contexto actualizado", variant: "success" });
        refreshAll(Sessions.Routed()?.id);
      } finally {
        addingContextItem = false;
        changed.Fire();
      }
    });
  }

  function handleRemoveContextItem(
    projectID: string,
    itemId: string,
    sessionId: string,
  ): void {
    if (removingContextId === itemId) return;
    removingContextId = itemId;
    firePanel();
    task.spawn(async () => {
      try {
        const res = await Server.RpcAsync<unknown>("projects", "removeContextItem", {
          projectID,
          itemID: itemId,
        });
        if (!res.ok) {
          Toast.Show({
            title: res.error ?? "No se pudo quitar el elemento de contexto",
            variant: "error",
          });
          return;
        }
        const payload = unwrapRpc(res.json);
        const rawSnap = getProp(payload, "snapshot");
        if (isProjectSnapshot(rawSnap)) {
          storeSnapshot(rawSnap);
        }
        Toast.Show({ title: "Elemento eliminado del contexto", variant: "success" });
        refreshAll(sessionId);
      } finally {
        removingContextId = null;
        firePanel();
      }
    });
  }

  function handleOpenContextTarget(
    target: string,
    kind: ContextItem["kind"],
    baseDir: string,
    sessionId: string,
  ): void {
    const trimmed = target.trim();
    if (!trimmed) return;
    if (kind === "url" || trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
      Links.Open({ href: trimmed, base: baseDir, sessionId });
      return;
    }

    const absPath = resolveTargetPath(trimmed, baseDir);
    if (kind === "folder" || kind === "repo") {
      if (!System.OpenPath(absPath)) {
        System.Reveal(absPath);
      }
      return;
    }

    const rel = baseDir ? Workspace.Relative(absPath, baseDir) : null;
    if (rel !== null) {
      Workspace.OpenFile(sessionId, rel, { preview: true });
      return;
    }
    if (!System.OpenPath(absPath)) {
      Links.Open({ href: trimmed, base: baseDir, sessionId });
    }
  }

  function loadAutomations(projectID: string, force = false): void {
    const current = automationsByProject.get(projectID) ?? emptyAutomationsState();
    if (current.loading) return;
    if (current.loaded && !force) return;

    automationsByProject.set(projectID, {
      ...current,
      loading: true,
      error: null,
    });
    firePanel();

    task.spawn(async () => {
      try {
        const res = await Server.RpcAsync<unknown>("projects", "listAutomations", {
          projectID,
        });
        if (!res.ok) {
          const errText = (res.error ?? res.text ?? "").toLowerCase();
          const looksDisabled =
            res.status === 404 ||
            res.status === 403 ||
            res.status === 501 ||
            errText.includes("disabled") ||
            errText.includes("desactivad");
          automationsByProject.set(projectID, {
            loading: false,
            loaded: true,
            disabled: looksDisabled,
            disabledReason: looksDisabled
              ? res.error ||
                "Las tareas programadas están desactivadas en el servidor."
              : null,
            error: looksDisabled ? null : res.error ?? `Error ${res.status}`,
            items: [],
          });
        } else {
          const payload = unwrapRpc(res.json);
          const parsed = parseAutomationsPayload(payload);
          automationsByProject.set(projectID, {
            loading: false,
            loaded: true,
            disabled: parsed.disabled,
            disabledReason: parsed.disabledReason,
            error: null,
            items: parsed.items,
          });
        }
      } catch (err) {
        automationsByProject.set(projectID, {
          loading: false,
          loaded: true,
          disabled: false,
          disabledReason: null,
          error: String(err),
          items: [],
        });
      } finally {
        firePanel();
      }
    });
  }

  function handleCreateAutomation(): void {
    if (creatingAutomation || !automationProjectId) return;
    const name = automationNameEditor.Text().trim();
    const rawSchedule = automationScheduleEditor.Text().trim();
    const prompt = automationPromptEditor.Text().trim();
    if (!name || !rawSchedule || !prompt) return;

    const projectID = automationProjectId;
    const triggerKind = automationTriggerKind;
    let schedule = rawSchedule;
    if (triggerKind === "every" && !/^every\s+/i.test(rawSchedule)) {
      schedule = `every ${rawSchedule}`;
    } else if (triggerKind === "at" && !/^at\s+/i.test(rawSchedule)) {
      schedule = `at ${rawSchedule}`;
    }

    creatingAutomation = true;
    changed.Fire();
    task.spawn(async () => {
      try {
        const res = await Server.RpcAsync<unknown>("projects", "createAutomation", {
          projectID,
          name,
          prompt,
          schedule,
        });
        if (!res.ok) {
          Toast.Show({
            title: res.error ?? "No se pudo crear la automatización",
            variant: "error",
          });
          return;
        }
        Dialog.Close();
        Toast.Show({ title: `Automatización "${name}" programada`, variant: "success" });
        loadAutomations(projectID, true);
      } finally {
        creatingAutomation = false;
        changed.Fire();
      }
    });
  }

  function handleDeleteAutomation(projectID: string, automationId: string): void {
    if (deletingAutomationId === automationId) return;
    task.spawn(async () => {
      const confirmed = await Dialog.ConfirmAsync({
        title: "Eliminar tarea programada",
        body: "¿Seguro que quieres eliminar esta automatización?",
        confirmLabel: "Eliminar",
        cancelLabel: "Cancelar",
        destructive: true,
      });
      if (!confirmed) return;

      deletingAutomationId = automationId;
      firePanel();
      try {
        const res = await Server.RpcAsync<unknown>("projects", "deleteAutomation", {
          projectID,
          automationID: automationId,
        });
        if (!res.ok) {
          Toast.Show({
            title: res.error ?? "No se pudo eliminar la automatización",
            variant: "error",
          });
          return;
        }
        Toast.Show({ title: "Automatización eliminada", variant: "success" });
        loadAutomations(projectID, true);
      } finally {
        deletingAutomationId = null;
        firePanel();
      }
    });
  }

  function handleToggleProjectPin(project: ProjectSummary): void {
    const nextPinned = !project.pinned;
    task.spawn(async () => {
      const res = await Server.RpcAsync<unknown>("projects", "updateProject", {
        projectID: project.id,
        pinned: nextPinned,
      });
      if (!res.ok) {
        Toast.Show({
          title: res.error ?? "No se pudo actualizar el proyecto",
          variant: "error",
        });
        return;
      }
      const payload = unwrapRpc(res.json);
      const rawSnap = getProp(payload, "snapshot");
      if (isProjectSnapshot(rawSnap)) {
        storeSnapshot(rawSnap);
      }
      Toast.Show({
        title: nextPinned ? "Proyecto fijado" : "Proyecto desfijado",
        variant: "success",
      });
      refreshAll();
    });
  }

  function handleToggleProjectPause(project: ProjectSummary): void {
    const nextPaused = !project.paused;
    task.spawn(async () => {
      const res = await Server.RpcAsync<unknown>("projects", "updateProject", {
        projectID: project.id,
        paused: nextPaused,
      });
      if (!res.ok) {
        Toast.Show({
          title: res.error ?? "No se pudo cambiar el estado del proyecto",
          variant: "error",
        });
        return;
      }
      const payload = unwrapRpc(res.json);
      const rawSnap = getProp(payload, "snapshot");
      if (isProjectSnapshot(rawSnap)) {
        storeSnapshot(rawSnap);
      }
      Toast.Show({
        title: nextPaused ? "Proyecto pausado" : "Proyecto reanudado",
        variant: "success",
      });
      refreshAll();
    });
  }

  function handleDeleteProject(project: ProjectSummary): void {
    task.spawn(async () => {
      const confirmed = await Dialog.ConfirmAsync({
        title: `Eliminar "${project.name}"`,
        body: "Se eliminará el proyecto y su lista de hilos registrados. Esta acción no se puede deshacer.",
        confirmLabel: "Eliminar proyecto",
        cancelLabel: "Cancelar",
        destructive: true,
      });
      if (!confirmed) return;

      const res = await Server.RpcAsync<unknown>("projects", "deleteProject", {
        projectID: project.id,
      });
      if (!res.ok) {
        Toast.Show({
          title: res.error ?? "No se pudo eliminar el proyecto",
          variant: "error",
        });
        return;
      }

      const deletedSnap = snapshotsByProject.get(project.id);
      if (deletedSnap) {
        snapshotsBySession.delete(deletedSnap.project.coordinatorSessionID);
        for (const t of deletedSnap.threads) {
          snapshotsBySession.delete(t.sessionID);
          timelinesByThread.delete(t.id);
          lastKnownThreadStatuses.delete(t.id);
          releaseThreadDiff(t.sessionID);
          if (selectedThreadId === t.id) {
            selectedThreadId = null;
          }
        }
      }
      initializedProjects.delete(project.id);
      snapshotsByProject.delete(project.id);
      selectedThreadByProject.delete(project.id);
      automationsByProject.delete(project.id);
      usageByProject.delete(project.id);
      projects = projects.filter((item) => item.id !== project.id);
      updateAppBadge();
      ensureLiveElapsedTicker();
      fireAllUi();
      Toast.Show({ title: `Proyecto "${project.name}" eliminado`, variant: "success" });
      refreshAll();
    });
  }

  function handleDeleteThread(thread: ThreadRecord, sessionId: string): void {
    if (deletingThreadId === thread.id) return;
    task.spawn(async () => {
      const snap = snapshotsByProject.get(thread.projectID);
      const otherResolvedCount = snap
        ? snap.threads.filter((item) => item.id !== thread.id && item.status === "resolved").length
        : 0;
      const canDeleteIndividually = otherResolvedCount === 0;

      const confirmed = await Dialog.ConfirmAsync(
        canDeleteIndividually
          ? {
              title: "Borrar hilo",
              body: `Se eliminará "${thread.title}" y su sesión asociada. Esta acción no se puede deshacer.`,
              confirmLabel: "Borrar hilo",
              cancelLabel: "Cancelar",
              destructive: true,
            }
          : {
              title: "Archivar hilo como resuelto",
              body: `Hay otros ${otherResolvedCount} hilos resueltos en el proyecto. "${thread.title}" se marcará como resuelto para no borrar los demás; luego podrás eliminar todos los resueltos juntos desde la lista de hilos.`,
              confirmLabel: "Marcar como resuelto",
              cancelLabel: "Cancelar",
            },
      );
      if (!confirmed) return;

      deletingThreadId = thread.id;
      firePanel();
      try {
        if (thread.status === "working") {
          await Server.RpcAsync<unknown>("projects", "stopThread", {
            threadID: thread.id,
          });
        }

        const resolveRes = await Server.RpcAsync<unknown>("projects", "setThreadStatus", {
          threadID: thread.id,
          status: "resolved",
          subtitle: canDeleteIndividually ? "Eliminado" : "Resuelto",
        });
        if (!resolveRes.ok) {
          Toast.Show({
            title: resolveRes.error ?? "No se pudo actualizar el estado del hilo",
            variant: "error",
          });
          return;
        }

        if (!canDeleteIndividually) {
          if (selectedThreadByProject.get(thread.projectID) === thread.id) {
            selectedThreadByProject.delete(thread.projectID);
          }
          if (selectedThreadId === thread.id) {
            selectedThreadId = null;
          }
          Toast.Show({ title: "Hilo marcado como resuelto", variant: "success" });
          refreshAll(sessionId);
          return;
        }

        const res = await Server.RpcAsync<unknown>("projects", "cleanupThreads", {
          projectID: thread.projectID,
          statuses: ["resolved"],
          mode: "delete",
          removeSessions: true,
        });
        if (!res.ok) {
          Toast.Show({
            title: res.error ?? "No se pudo borrar el hilo",
            variant: "error",
          });
        } else {
          if (selectedThreadByProject.get(thread.projectID) === thread.id) {
            selectedThreadByProject.delete(thread.projectID);
          }
          if (selectedThreadId === thread.id) {
            selectedThreadId = null;
          }
          timelinesByThread.delete(thread.id);
          lastKnownThreadStatuses.delete(thread.id);
          releaseThreadDiff(thread.sessionID);
          Toast.Show({ title: "Hilo eliminado", variant: "success" });
          refreshAll(sessionId);
        }
      } finally {
        deletingThreadId = null;
        ensureLiveElapsedTicker();
        fireAllUi();
      }
    });
  }

  function handleSetThreadModel(thread: ThreadRecord, model: string, sessionId: string): void {
    if (settingModelThreadId === thread.id) return;
    settingModelThreadId = thread.id;
    firePanel();
    task.spawn(async () => {
      try {
        const res = await Server.RpcAsync<unknown>("projects", "setThreadModel", {
          threadID: thread.id,
          model,
        });
        if (!res.ok) {
          Toast.Show({
            title: res.error ?? "No se pudo cambiar el modelo del hilo",
            variant: "error",
          });
        } else {
          const cached = timelinesByThread.get(thread.id);
          if (cached) {
            timelinesByThread.set(thread.id, {
              ...cached,
              model,
            });
            timelineRevision += 1;
          }
          const payload = unwrapRpc(res.json);
          const updatedThread = getProp(payload, "thread");
          if (updatedThread) {
            applyThreadSnapshotUpdate(thread.id, updatedThread);
          }
          Toast.Show({
            title: model
              ? `Modelo actualizado: ${formatShortModelName(model, Models.List())}`
              : "Modelo restablecido al predeterminado",
            variant: "success",
          });
          refreshAll(sessionId);
          loadThreadTimeline(thread.id, true);
        }
      } finally {
        settingModelThreadId = null;
        firePanel();
        fireTimeline();
      }
    });
  }

  function openThreadModelPicker(
    thread: ThreadRecord,
    currentModelRef: string,
    projectDefaultModel: string,
    anchorKey: string,
    sessionId: string,
  ): void {
    task.spawn(async () => {
      const catalog = Models.List();
      const normalizedCurrent = currentModelRef.includes("#")
        ? currentModelRef.slice(0, currentModelRef.indexOf("#"))
        : currentModelRef;

      const byProvider = new Map<string, { label: string; entries: ModelEntry[] }>();
      for (const entry of catalog) {
        const key = entry.providerId;
        const existing = byProvider.get(key);
        if (existing) {
          existing.entries.push(entry);
        } else {
          byProvider.set(key, {
            label: entry.providerName || entry.providerId,
            entries: [entry],
          });
        }
      }

      const providerGroups = Array.from(byProvider.entries()).sort((a, b) => {
        const aSelected = normalizedCurrent.startsWith(`${a[0]}/`) ? 0 : 1;
        const bSelected = normalizedCurrent.startsWith(`${b[0]}/`) ? 0 : 1;
        if (aSelected !== bSelected) return aSelected - bSelected;
        return a[1].label.localeCompare(b[1].label);
      });

      const items: MenuEntry[] = [
        {
          id: "__default__",
          title: "Predeterminado del proyecto",
          detail: projectDefaultModel
            ? formatShortModelName(projectDefaultModel, catalog)
            : undefined,
          checked: !formatModelRef(thread.model) && !currentModelRef,
        },
      ];

      if (providerGroups.length > 0) {
        items.push({ kind: "separator" });
        const useSubmenus = catalog.length > 18 && providerGroups.length > 1;
        for (const [, group] of providerGroups) {
          const sortedEntries = [...group.entries].sort((a, b) =>
            (a.name || a.modelId).localeCompare(b.name || b.modelId),
          );
          if (useSubmenus) {
            const hasActive = sortedEntries.some(
              (entry) => `${entry.providerId}/${entry.modelId}` === normalizedCurrent,
            );
            items.push({
              id: `provider:${group.label}`,
              title: group.label,
              detail: String(sortedEntries.length),
              checked: hasActive,
              children: sortedEntries.map((entry) => {
                const ref = `${entry.providerId}/${entry.modelId}`;
                return {
                  id: ref,
                  title: entry.name || entry.modelId,
                  detail: entry.free ? "gratis" : undefined,
                  checked: normalizedCurrent === ref,
                };
              }),
            });
          } else {
            items.push({ kind: "group", title: group.label });
            for (const entry of sortedEntries) {
              const ref = `${entry.providerId}/${entry.modelId}`;
              items.push({
                id: ref,
                title: entry.name || entry.modelId,
                detail: entry.free ? "gratis" : undefined,
                checked: normalizedCurrent === ref,
              });
            }
          }
        }
      }

      items.push({ kind: "separator" });
      items.push({
        id: "__custom__",
        title: "Escribir modelo manualmente...",
        icon: "edit",
      });

      const picked = await Menu.OpenAsync({
        anchorKey,
        side: "top",
        align: "end",
        minWidth: 240,
        label: "Modelo del hilo",
        items,
      });

      if (!picked) return;
      if (picked === "__default__") {
        handleSetThreadModel(thread, "", sessionId);
        return;
      }
      if (picked === "__custom__") {
        const entered = await Dialog.PromptAsync({
          title: "Modelo del hilo",
          body: "Introduce la referencia del modelo (ej. provider/model o provider/model#high).",
          initial: currentModelRef,
          placeholder: "google-ai-plan/gemini-4-neon#high",
          confirmLabel: "Aplicar",
          cancelLabel: "Cancelar",
        });
        if (entered === null) return;
        const trimmed = entered.trim();
        if (!trimmed) return;
        handleSetThreadModel(thread, trimmed, sessionId);
        return;
      }
      if (picked.startsWith("provider:")) return;
      handleSetThreadModel(thread, picked, sessionId);
    });
  }

  function handleReplyPermission(
    threadID: string,
    requestID: string,
    decision: "once" | "reject",
    sessionId?: string,
  ): void {
    if (pendingPermissionBusy.has(requestID)) return;
    pendingPermissionBusy.add(requestID);
    firePanel();
    fireTimeline();

    task.spawn(async () => {
      try {
        const res = await Server.RpcAsync<unknown>("projects", "replyPermission", {
          threadID,
          requestID,
          decision,
        });
        if (!res.ok) {
          Toast.Show({
            title: res.error ?? "No se pudo responder al permiso",
            variant: "error",
          });
        } else {
          const cached = timelinesByThread.get(threadID);
          if (cached) {
            timelinesByThread.set(threadID, {
              ...cached,
              pendingPermissions: cached.pendingPermissions.filter(
                (item) => item.requestID !== requestID,
              ),
            });
            timelineRevision += 1;
          }
          Toast.Show({
            title: decision === "once" ? "Permiso aprobado" : "Permiso denegado",
            variant: "success",
          });
          refreshAll(sessionId);
          if (selectedThreadId === threadID) {
            loadThreadTimeline(threadID, true);
          }
        }
      } finally {
        pendingPermissionBusy.delete(requestID);
        firePanel();
        fireTimeline();
      }
    });
  }

  function handleCleanupIdle(projectID: string, sessionId?: string): void {
    if (cleaningMode !== null) return;
    cleaningMode = "idle";
    firePanel();

    task.spawn(async () => {
      try {
        const res = await Server.RpcAsync<unknown>("projects", "cleanupThreads", {
          projectID,
          statuses: ["idle"],
          mode: "resolve",
        });
        if (!res.ok) {
          Toast.Show({
            title: res.error ?? "No se pudieron archivar los hilos inactivos",
            variant: "error",
          });
        } else {
          const payload = unwrapRpc(res.json);
          const affected = getNumber(payload, "affected");
          Toast.Show({
            title:
              affected !== undefined
                ? `${affected} ${affected === 1 ? "hilo inactivo archivado" : "hilos inactivos archivados"}`
                : "Hilos inactivos archivados",
            variant: "success",
          });
          refreshAll(sessionId);
        }
      } finally {
        cleaningMode = null;
        fireAllUi();
      }
    });
  }

  function handleDeleteResolved(
    projectID: string,
    resolvedCount: number,
    sessionId?: string,
  ): void {
    if (cleaningMode !== null) return;
    task.spawn(async () => {
      const confirmed = await Dialog.ConfirmAsync({
        title: "Borrar hilos resueltos",
        body:
          resolvedCount === 1
            ? "Se eliminará 1 hilo resuelto y su sesión asociada. Esta acción no se puede deshacer."
            : `Se eliminarán ${resolvedCount} hilos resueltos y sus sesiones asociadas. Esta acción no se puede deshacer.`,
        confirmLabel: "Borrar resueltos",
        cancelLabel: "Cancelar",
        destructive: true,
      });
      if (!confirmed) return;

      cleaningMode = "resolved";
      firePanel();
      try {
        const res = await Server.RpcAsync<unknown>("projects", "cleanupThreads", {
          projectID,
          statuses: ["resolved"],
          mode: "delete",
          removeSessions: true,
        });
        if (!res.ok) {
          Toast.Show({
            title: res.error ?? "No se pudieron borrar los hilos resueltos",
            variant: "error",
          });
        } else {
          const payload = unwrapRpc(res.json);
          const affected = getNumber(payload, "affected");
          Toast.Show({
            title:
              affected !== undefined
                ? `${affected} ${affected === 1 ? "hilo resuelto eliminado" : "hilos resueltos eliminados"}`
                : "Hilos resueltos eliminados",
            variant: "success",
          });
          refreshAll(sessionId);
        }
      } finally {
        cleaningMode = null;
        fireAllUi();
      }
    });
  }

  function submitThreadReply(thread: ThreadRecord, sessionId: string): void {
    const msg = replyEditor.Text().trim();
    if (!msg || sendingReply) return;
    sendingReply = true;
    firePanel();
    fireTimeline();
    task.spawn(async () => {
      try {
        const res = await Server.RpcAsync<unknown>("projects", "sendToThread", {
          threadID: thread.id,
          message: msg,
        });
        if (!res.ok) {
          Toast.Show({
            title: res.error ?? "No se pudo enviar el mensaje al hilo",
            variant: "error",
          });
        } else {
          replyEditor.SetText("");
          const payload = unwrapRpc(res.json);
          const updatedThread = getProp(payload, "thread");
          if (updatedThread) {
            applyThreadSnapshotUpdate(thread.id, updatedThread);
          }
          const cached = timelinesByThread.get(thread.id);
          if (cached && (cached.sessionMissing || cached.error)) {
            timelinesByThread.set(thread.id, {
              ...cached,
              sessionMissing: false,
              error: null,
            });
            timelineRevision += 1;
          }
          refreshAll(sessionId);
          loadThreadTimeline(thread.id, true);
        }
      } finally {
        sendingReply = false;
        firePanel();
        fireTimeline();
      }
    });
  }

  function handleSaveProjectSettings(snap: ProjectSnapshot): void {
    const name = settingsNameEditor.Text().trim();
    if (!name) {
      Toast.Show({ title: "El nombre del proyecto no puede estar vacío", variant: "error" });
      return;
    }
    if (savingSettings) return;
    savingSettings = true;
    changed.Fire();

    const goal = settingsGoalEditor.Text().trim();
    const instructions = settingsInstructionsEditor.Text().trim();
    const coordinatorModel = settingsCoordinatorModelEditor.Text().trim();
    const threadModel = settingsThreadModelEditor.Text().trim();
    const tierFast = settingsTierFastEditor.Text().trim();
    const tierStandard = settingsTierStandardEditor.Text().trim();
    const tierHeavy = settingsTierHeavyEditor.Text().trim();
    const verifyCommand = settingsVerifyCommandEditor.Text().trim();
    const rawMaxConcurrent = settingsMaxConcurrentEditor.Text().trim();
    const parsedMaxConcurrent = rawMaxConcurrent === "" ? 0 : Number(rawMaxConcurrent);
    if (!Number.isFinite(parsedMaxConcurrent) || parsedMaxConcurrent < 0) {
      savingSettings = false;
      changed.Fire();
      Toast.Show({
        title: "Máx. hilos simultáneos debe ser un número mayor o igual a 0",
        variant: "error",
      });
      return;
    }
    const maxConcurrentThreads = Math.floor(parsedMaxConcurrent);

    task.spawn(async () => {
      try {
        let res = await Server.RpcAsync<unknown>("projects", "updateProject", {
          projectID: snap.project.id,
          name,
          goal,
          instructions,
          pinned: settingsPinned,
          paused: settingsPaused,
          coordinatorModel,
          threadModel,
          modelTiers: {
            fast: tierFast,
            standard: tierStandard,
            heavy: tierHeavy,
          },
          allowCrossProjectMessaging: settingsCrossProject,
          maxConcurrentThreads,
          verifyCommand,
          autoFixCi: settingsAutoFixCi,
          autoEscalateTier: settingsAutoEscalateTier,
        });

        // Graceful fallback if connected to an older backend schema.
        if (!res.ok && res.status === 400) {
          res = await Server.RpcAsync<unknown>("projects", "updateProject", {
            projectID: snap.project.id,
            name,
            goal,
            instructions,
            pinned: settingsPinned,
            paused: settingsPaused,
            coordinatorModel,
            threadModel,
            modelTiers: {
              fast: tierFast,
              standard: tierStandard,
              heavy: tierHeavy,
            },
            allowCrossProjectMessaging: settingsCrossProject,
            maxConcurrentThreads,
          });
        }
        if (!res.ok && res.status === 400) {
          res = await Server.RpcAsync<unknown>("projects", "updateProject", {
            projectID: snap.project.id,
            name,
            goal,
            instructions,
            pinned: settingsPinned,
            paused: settingsPaused,
            coordinatorModel,
            threadModel,
          });
        }
        if (!res.ok && res.status === 400) {
          res = await Server.RpcAsync<unknown>("projects", "updateProject", {
            projectID: snap.project.id,
            name,
            goal,
            instructions,
            pinned: settingsPinned,
            paused: settingsPaused,
          });
        }

        const payload = unwrapRpc(res.json);
        const rawSnap = getProp(payload, "snapshot");
        if (res.ok && isProjectSnapshot(rawSnap)) {
          storeSnapshot(rawSnap);
          Toast.Show({ title: "Ajustes del proyecto guardados", variant: "success" });
          Dialog.Close();
          refreshAll(Sessions.Routed()?.id);
        } else {
          Toast.Show({
            title: res.error ?? "No se pudieron guardar los ajustes",
            variant: "error",
          });
        }
      } finally {
        savingSettings = false;
        fireAllUi();
      }
    });
  }

  function handleWriteMemory(projectID: string): void {
    const key = memoryKeyEditor.Text().trim();
    const content = memoryContentEditor.Text().trim();
    if (!key || !content || addingMemory) return;

    addingMemory = true;
    changed.Fire();
    task.spawn(async () => {
      try {
        const res = await Server.RpcAsync<unknown>("projects", "writeMemory", {
          projectID,
          key,
          content,
        });
        const payload = unwrapRpc(res.json);
        const rawSnap = getProp(payload, "snapshot");
        if (res.ok && isProjectSnapshot(rawSnap)) {
          storeSnapshot(rawSnap);
          memoryKeyEditor.SetText("");
          memoryContentEditor.SetText("");
          Toast.Show({ title: `Memoria "${key}" guardada`, variant: "success" });
        } else {
          Toast.Show({
            title: res.error ?? "No se pudo guardar la memoria",
            variant: "error",
          });
        }
      } finally {
        addingMemory = false;
        fireAllUi();
      }
    });
  }

  function handleDeleteMemory(projectID: string, key: string): void {
    if (memoryBusyKey === key) return;
    memoryBusyKey = key;
    changed.Fire();
    firePanel();
    task.spawn(async () => {
      try {
        const res = await Server.RpcAsync<unknown>("projects", "deleteMemory", {
          projectID,
          key,
        });
        const payload = unwrapRpc(res.json);
        const rawSnap = getProp(payload, "snapshot");
        if (res.ok && isProjectSnapshot(rawSnap)) {
          storeSnapshot(rawSnap);
          Toast.Show({ title: `Memoria "${key}" eliminada`, variant: "success" });
        } else {
          Toast.Show({
            title: res.error ?? "No se pudo borrar la entrada de memoria",
            variant: "error",
          });
        }
      } finally {
        memoryBusyKey = null;
        fireAllUi();
      }
    });
  }

  function handleRefreshPrStatus(
    projectID: string,
    threadID: string,
    sessionId: string,
  ): void {
    task.spawn(async () => {
      const res = await Server.RpcAsync<unknown>("projects", "refreshPrStatus", {
        projectID,
        threadID,
      });
      if (!res.ok) {
        Toast.Show({
          title: res.error ?? "No se pudo actualizar el estado del PR",
          variant: "error",
        });
        return;
      }
      const payload = unwrapRpc(res.json);
      const rawThreads = getArray(payload, "threads") ?? [];
      let matchedThread: unknown = getProp(payload, "thread");
      for (const item of rawThreads) {
        const itemId = getString(item, "id");
        if (itemId) {
          applyThreadSnapshotUpdate(itemId, item);
        }
        if (itemId === threadID) {
          matchedThread = item;
        }
      }
      if (matchedThread && !getArray(payload, "threads")) {
        applyThreadSnapshotUpdate(threadID, matchedThread);
      }

      const prInfo = getProp(matchedThread, "prInfo");
      const prState = getString(prInfo, "state") ?? getString(payload, "prStatus");
      const checkStatus = getString(prInfo, "checkStatus");
      const prNumber =
        getNumber(matchedThread, "prNumber") ??
        getNumber(payload, "prNumber");
      const updatedCount = getNumber(payload, "updated") ?? 0;

      let statusLabel = "Estado del PR actualizado";
      if (prState) {
        const numText = prNumber ? ` #${prNumber}` : "";
        const checkText = checkStatus ? ` · ${checkStatus}` : "";
        statusLabel = `PR${numText}: ${prState}${checkText}`;
      } else if (prNumber) {
        statusLabel = `PR #${prNumber} comprobado`;
      } else if (updatedCount > 0) {
        statusLabel = `${updatedCount} ${updatedCount === 1 ? "PR actualizado" : "PRs actualizados"}`;
      }

      Toast.Show({
        title: statusLabel,
        variant: "success",
      });
      fireAllUi();
      refreshAll(sessionId || Sessions.Routed()?.id);
    });
  }

  function adoptSessionFromRow(sessionId: string): void {
    if (!sessionId) return;
    task.spawn(async () => {
      const sessionInfo = Sessions.Get(sessionId);
      const defaultName = sessionInfo?.title?.trim() || "Nuevo proyecto";
      const entered = await Dialog.PromptAsync({
        title: "Convertir en proyecto (Loom)",
        body: "Elige un nombre para el proyecto. Esta sesión pasará a ser el Coordinador.",
        initial: defaultName,
        placeholder: "Nombre del proyecto",
        confirmLabel: "Crear proyecto",
        cancelLabel: "Cancelar",
      });
      if (entered === null || entered === undefined) return;
      const name = entered.trim() || defaultName;

      const res = await Server.RpcAsync<unknown>("projects", "adoptSession", {
        sessionID: sessionId,
        name,
        ...(sessionInfo?.directory ? { directory: sessionInfo.directory } : {}),
      });
      if (!res.ok) {
        Toast.Show({
          title: res.error ?? "No se pudo convertir la sesión en proyecto",
          variant: "error",
        });
        return;
      }
      const payload = unwrapRpc(res.json);
      const rawSnap = getProp(payload, "snapshot");
      if (isProjectSnapshot(rawSnap)) {
        storeSnapshot(rawSnap);
        Tabs.Open({ sessionId: rawSnap.project.coordinatorSessionID, focus: true });
        Layout.OpenPanel("overview");
        Toast.Show({ title: `Proyecto "${rawSnap.project.name}" creado`, variant: "success" });
        refreshAll(rawSnap.project.coordinatorSessionID);
      } else {
        Toast.Show({ title: "Proyecto creado", variant: "success" });
        refreshAll(sessionId);
      }
    });
  }

  function moveSessionFromRow(sessionId: string): void {
    if (!sessionId) return;
    task.spawn(async () => {
      if (projects.length === 0) {
        const listRes = await Server.RpcAsync<unknown>("projects", "listProjects", {});
        if (listRes.ok) {
          const listPayload = unwrapRpc(listRes.json);
          const rawProjects = getProp(listPayload, "projects");
          if (isProjectSummaryList(rawProjects)) {
            projects = rawProjects;
          }
        }
      }
      if (projects.length === 0) {
        Toast.Show({
          title: "No hay proyectos disponibles en Loom. Crea uno primero.",
          variant: "error",
        });
        return;
      }

      const sessionInfo = Sessions.Get(sessionId);
      const sessionLabel = sessionInfo?.title?.trim() || sessionId;
      const pickedProjectId = await Dialog.SelectAsync({
        title: "Mover a proyecto (Loom)",
        body: `Selecciona el proyecto de destino para "${sessionLabel}":`,
        placeholder: "Filtrar proyectos...",
        options: projects.map((project) => ({
          value: project.id,
          label: project.name,
          description: project.directory || `${project.totalThreads} hilos`,
        })),
      });
      if (!pickedProjectId) return;

      const res = await Server.RpcAsync<unknown>("projects", "moveSessionToProject", {
        projectID: pickedProjectId,
        sessionID: sessionId,
      });
      if (!res.ok) {
        Toast.Show({
          title: res.error ?? "No se pudo mover la sesión al proyecto",
          variant: "error",
        });
        return;
      }

      const payload = unwrapRpc(res.json);
      const rawSnap = getProp(payload, "snapshot");
      if (isProjectSnapshot(rawSnap)) {
        storeSnapshot(rawSnap);
      }
      const rawThread = getProp(payload, "thread");
      const threadId = getString(rawThread, "id");
      const targetProject = projects.find((p) => p.id === pickedProjectId);
      Toast.Show({
        title: targetProject
          ? `Sesión movida a "${targetProject.name}"`
          : "Sesión movida al proyecto",
        variant: "success",
      });

      let targetSnap = isProjectSnapshot(rawSnap)
        ? rawSnap
        : snapshotsByProject.get(pickedProjectId);
      if (!targetSnap) {
        const snapRes = await Server.RpcAsync<unknown>("projects", "getProject", {
          projectID: pickedProjectId,
        });
        if (snapRes.ok) {
          const snapPayload = unwrapRpc(snapRes.json);
          const fetchedSnap = getProp(snapPayload, "snapshot");
          if (isProjectSnapshot(fetchedSnap)) {
            storeSnapshot(fetchedSnap);
            targetSnap = fetchedSnap;
          }
        }
      }

      if (targetSnap && threadId) {
        selectedThreadByProject.set(targetSnap.project.id, threadId);
        selectedThreadId = threadId;
        activeTab = "threads";
        threadSubTab = "chat";
        Tabs.Open({ sessionId: targetSnap.project.coordinatorSessionID, focus: true });
        Layout.OpenPanel("overview");
        loadThreadTimeline(threadId, false);
      }
      refreshAll(targetSnap ? targetSnap.project.coordinatorSessionID : targetProject?.coordinatorSessionID);
    });
  }

  function loadWorkspaceOverview(silent = false, suppressInitialSignal = false): void {
    if (missionControlLoading) {
      missionControlPendingRefresh = true;
      if (!silent) {
        missionControlPendingSilent = false;
      }
      return;
    }
    missionControlLoading = true;
    missionControlPendingRefresh = false;
    missionControlPendingSilent = true;
    if (!silent) {
      missionControlError = null;
    }
    missionControlRevision += 1;
    if (!suppressInitialSignal) {
      fireMissionControl();
    }

    task.spawn(async () => {
      try {
        const res = await Server.RpcAsync<unknown>("projects", "getWorkspaceOverview", {});
        if (!res.ok) {
          missionControlError =
            res.error ?? `Error ${res.status} al cargar Mission Control`;
        } else {
          const payload = unwrapRpc(res.json);
          missionControlOverview = parseWorkspaceOverview(payload);
          missionControlError = null;
        }
      } catch (err) {
        missionControlError = String(err);
      } finally {
        missionControlLoading = false;
        missionControlRevision += 1;
        fireMissionControl();
        if (missionControlPendingRefresh) {
          const nextSilent = missionControlPendingSilent;
          missionControlPendingRefresh = false;
          missionControlPendingSilent = true;
          loadWorkspaceOverview(nextSilent);
        }
      }
    });
  }

  function openMissionControl(): void {
    Layout.OpenPanel("mission-control");
    loadWorkspaceOverview(false);
  }

  function openArtifactPreview(
    artifact: ArtifactRecord,
    projectID: string,
    sessionId: string,
  ): void {
    artifactPreviewProjectId = projectID;
    artifactPreviewSessionId = sessionId;
    artifactPreview = {
      artifact,
      content: "",
      truncated: false,
      missing: false,
      loading: true,
      error: null,
    };
    artifactPreviewRevision += 1;
    firePanel();

    task.spawn(async () => {
      try {
        const res = await Server.RpcAsync<unknown>("projects", "readArtifactContent", {
          projectID,
          artifactID: artifact.id,
        });
        if (!artifactPreview || artifactPreview.artifact.id !== artifact.id) {
          return;
        }
        if (!res.ok) {
          artifactPreview = {
            artifact,
            content: "",
            truncated: false,
            missing: res.status === 404,
            loading: false,
            error: res.status === 404 ? null : (res.error ?? `Error ${res.status}`),
          };
        } else {
          const payload = unwrapRpc(res.json);
          const content = getString(payload, "content") ?? "";
          const truncated = getBool(payload, "truncated") ?? false;
          const missing = getBool(payload, "missing") ?? false;
          artifactPreview = {
            artifact,
            content,
            truncated,
            missing,
            loading: false,
            error: null,
          };
        }
      } catch (err) {
        if (!artifactPreview || artifactPreview.artifact.id !== artifact.id) {
          return;
        }
        artifactPreview = {
          artifact,
          content: "",
          truncated: false,
          missing: false,
          loading: false,
          error: String(err),
        };
      } finally {
        artifactPreviewRevision += 1;
        firePanel();
      }
    });
  }

  function handleExportHandoff(projectID: string): void {
    task.spawn(async () => {
      const res = await Server.RpcAsync<unknown>("projects", "exportProjectHandoff", {
        projectID,
      });
      if (!res.ok) {
        Toast.Show({
          title: res.error ?? "No se pudo exportar HANDOFF.md",
          variant: "error",
        });
        return;
      }
      const payload = unwrapRpc(res.json);
      const markdown = getString(payload, "markdown") ?? "";
      const suggestedFilename = getString(payload, "suggestedFilename") ?? "HANDOFF.md";
      System.CopyText(markdown);
      Toast.Show({
        title: `${suggestedFilename} copiado al portapapeles`,
        variant: "success",
      });
      artifactPreviewProjectId = projectID;
      artifactPreviewSessionId = Sessions.Routed()?.id ?? null;
      artifactPreview = {
        artifact: {
          id: `handoff-${projectID}`,
          title: suggestedFilename,
          path: "",
          summary: "Resumen de relevo exportado del proyecto",
          createdAt: Date.now(),
        },
        content: markdown,
        truncated: false,
        missing: false,
        loading: false,
        error: null,
      };
      artifactPreviewRevision += 1;
      firePanel();
    });
  }

  function handleSnoozeThread(
    threadID: string,
    durationMinutes: number,
    sessionId?: string,
  ): void {
    task.spawn(async () => {
      const res = await Server.RpcAsync<unknown>("projects", "snoozeThread", {
        threadID,
        durationMinutes,
      });
      if (!res.ok) {
        Toast.Show({
          title: res.error ?? "No se pudo posponer el hilo",
          variant: "error",
        });
        return;
      }
      const payload = unwrapRpc(res.json);
      const rawThread = getProp(payload, "thread");
      if (rawThread) {
        applyThreadSnapshotUpdate(threadID, rawThread);
      }
      const label =
        durationMinutes >= 60
          ? `Hilo pospuesto ${Math.round(durationMinutes / 60)}h`
          : `Hilo pospuesto ${durationMinutes} min`;
      Toast.Show({ title: label, variant: "success" });
      refreshAll(sessionId ?? Sessions.Routed()?.id);
    });
  }

  function handleUnsnoozeThread(threadID: string, sessionId?: string): void {
    task.spawn(async () => {
      const res = await Server.RpcAsync<unknown>("projects", "unsnoozeThread", {
        threadID,
      });
      if (!res.ok) {
        Toast.Show({
          title: res.error ?? "No se pudo despertar el hilo",
          variant: "error",
        });
        return;
      }
      const payload = unwrapRpc(res.json);
      const rawThread = getProp(payload, "thread");
      if (rawThread) {
        applyThreadSnapshotUpdate(threadID, rawThread);
      }
      Toast.Show({ title: "Hilo reactivado", variant: "success" });
      refreshAll(sessionId ?? Sessions.Routed()?.id);
    });
  }

  function handleResolveCollision(
    threadID: string,
    action: "wait" | "isolate" | "dismiss",
    otherThreadID?: string,
  ): void {
    task.spawn(async () => {
      const res = await Server.RpcAsync<unknown>("projects", "resolveCollision", {
        threadID,
        action,
        ...(otherThreadID ? { otherThreadID } : {}),
      });
      if (!res.ok) {
        Toast.Show({
          title: res.error ?? "No se pudo resolver la colisión",
          variant: "error",
        });
        return;
      }
      const label =
        action === "wait"
          ? "Hilo en cola esperando al hermano"
          : action === "isolate"
            ? "Colisión marcada para aislar en worktree"
            : "Aviso de colisión ignorado";
      Toast.Show({ title: label, variant: "success" });
      refreshAll(Sessions.Routed()?.id);
    });
  }

  function handleClearFilter(): void {
    filterEditor.SetText("");
    firePanel();
  }

  const threadViewCallbacks: ThreadViewActions = {
    onRefreshPrStatus: handleRefreshPrStatus,
    onSnoozeForMinutes: (threadId, minutes) =>
      handleSnoozeThread(threadId, minutes, Sessions.Routed()?.id),
    onUnsnoozeById: (threadId) => handleUnsnoozeThread(threadId, Sessions.Routed()?.id),
    onPreviewArtifact: openArtifactPreview,
    getListDensity: () => listDensity,
    setListDensity,
    onResolveCollision: handleResolveCollision,
    onClearFilter: handleClearFilter,
  };

  const contextViewCallbacks: ContextViewCallbacks = {
    onPreviewArtifact: openArtifactPreview,
    onExportHandoff: handleExportHandoff,
  };

  const app: ProjectsApp = {
    services: {
      Server,
      Sessions,
      Tabs,
      Layout,
      Dialog,
      Toast,
      Menu,
      Links,
      Models,
      App,
      Notifications,
      Diff,
      Workspace,
      System,
    },
    editors: {
      filterEditor,
      replyEditor,
      nameEditor,
      goalEditor,
      directoryEditor,
      instructionsEditor,
      settingsNameEditor,
      settingsGoalEditor,
      settingsInstructionsEditor,
      settingsCoordinatorModelEditor,
      settingsThreadModelEditor,
      settingsTierFastEditor,
      settingsTierStandardEditor,
      settingsTierHeavyEditor,
      memoryKeyEditor,
      memoryContentEditor,
      newThreadTitleEditor,
      newThreadPromptEditor,
      contextTargetEditor,
      contextLabelEditor,
      automationNameEditor,
      automationScheduleEditor,
      automationPromptEditor,
    },
    changed,

    getProjects: () => projects,
    snapshotsBySession,
    snapshotsByProject,
    selectedThreadByProject,
    timelinesByThread,
    pendingPermissionBusy,
    openGroups,

    getActiveTab: () => activeTab,
    setActiveTab: (tab) => {
      activeTab = tab;
      firePanel();
    },
    getThreadSubTab: () => threadSubTab,
    setThreadSubTab: (tab) => {
      threadSubTab = tab;
      firePanel();
    },
    getSelectedThreadId: () => selectedThreadId,
    getLastError: () => lastError,
    isLoading: () => loading,
    getLastLoadedSessionId: () => lastLoadedSessionId,
    getTimelineRevision: () => timelineRevision,
    getModelsCatalogVersion: () => modelsCatalogVersion,
    getLiveElapsedTick: () => liveElapsedTick,
    getDiffRevision: () => diffRevision,

    getCleaningMode: () => cleaningMode,
    isCreatingProject: () => creatingProject,
    setCreatingProject: (value) => {
      creatingProject = value;
      changed.Fire();
    },
    isSendingReply: () => sendingReply,
    getSettingModelThreadId: () => settingModelThreadId,
    getDeletingThreadId: () => deletingThreadId,

    getNewThreadProjectId: () => newThreadProjectId,
    getNewThreadTier: () => newThreadTier,
    setNewThreadTier: (tier) => {
      newThreadTier = tier;
      changed.Fire();
    },
    getNewThreadIsolate: () => newThreadIsolate,
    setNewThreadIsolate: (isolate) => {
      newThreadIsolate = isolate;
      changed.Fire();
    },
    isSpawningThread: () => spawningThread,

    getContextKind: () => contextKind,
    setContextKind: (kind) => {
      contextKind = kind;
      changed.Fire();
    },
    getContextProjectId: () => contextProjectId,
    isAddingContextItem: () => addingContextItem,
    getRemovingContextId: () => removingContextId,
    getAutomationsState: (projectID) =>
      automationsByProject.get(projectID) ?? emptyAutomationsState(),
    getAutomationProjectId: () => automationProjectId,
    getAutomationTriggerKind: () => automationTriggerKind,
    setAutomationTriggerKind: (kind) => {
      automationTriggerKind = kind;
      changed.Fire();
    },
    isCreatingAutomation: () => creatingAutomation,
    getDeletingAutomationId: () => deletingAutomationId,

    getSettingsProjectId: () => settingsProjectId,
    getSettingsPinned: () => settingsPinned,
    setSettingsPinned: (value) => {
      settingsPinned = value;
      changed.Fire();
    },
    getSettingsPaused: () => settingsPaused,
    setSettingsPaused: (value) => {
      settingsPaused = value;
      changed.Fire();
    },
    getSettingsCrossProject: () => settingsCrossProject,
    setSettingsCrossProject: (value) => {
      settingsCrossProject = value;
      changed.Fire();
    },
    isSavingSettings: () => savingSettings,
    isAddingMemory: () => addingMemory,
    getMemoryBusyKey: () => memoryBusyKey,
    getProjectUsageState: (projectID) =>
      usageByProject.get(projectID) ?? emptyProjectUsageState(),

    notifyChanged: () => fireAllUi(),
    storeSnapshot,
    refreshAll,
    openProject,
    openThreadTab,
    selectThread,
    openThreadInPanel,
    closeSelectedThread,
    getOrCreateThreadDiff,

    openNewProjectDialog,
    openNewThreadDialog,
    openAddContextDialog,
    openNewAutomationDialog,
    openProjectSettings,
    openProjectSettingsBySummary,

    handleCreateManualThread,
    handleAddContextItem,
    handleRemoveContextItem,
    handleOpenContextTarget,
    loadAutomations,
    handleCreateAutomation,
    handleDeleteAutomation,
    loadProjectUsage,

    handleToggleProjectPin,
    handleToggleProjectPause,
    handleDeleteProject,
    handleDeleteThread,
    openThreadModelPicker,
    handleReplyPermission,
    handleCleanupIdle,
    handleDeleteResolved,
    submitThreadReply,
    handleSaveProjectSettings,
    handleWriteMemory,
    handleDeleteMemory,
    onRefreshPrStatus: handleRefreshPrStatus,
    getListDensity: () => listDensity,
    setListDensity,
    onResolveCollision: handleResolveCollision,
    onClearFilter: handleClearFilter,
  };

  // Event wiring
  App.VisibilityChanged.Connect((visible) => {
    windowVisible = visible;
  });

  Server.Connected.Connect((connected) => {
    if (connected) refreshAll();
  });

  Server.OnEvent("rpc.projects.", { allServers: true }).Connect((event) => {
    const evProjectId = getString(event.data, "projectID");
    if (evProjectId) {
      pendingRpcProjectIds.add(evProjectId);
    }
    if (rpcProjectsDebounceTask) {
      rpcProjectsDebounceTask.cancel();
    }
    rpcProjectsDebounceTask = task.delay(RPC_PROJECTS_DEBOUNCE_SEC, () => {
      rpcProjectsDebounceTask = null;
      const bgProjectIds = Array.from(pendingRpcProjectIds);
      pendingRpcProjectIds.clear();

      refreshAll();
      if (missionControlOverview !== null) {
        loadWorkspaceOverview(true);
      }
      const routedId = Sessions.Routed()?.id;
      const activeProjectId = routedId
        ? snapshotsBySession.get(routedId)?.project.id
        : undefined;
      for (const projectId of bgProjectIds) {
        if (projectId !== activeProjectId) {
          refreshBackgroundProject(projectId);
        }
      }
    });
  });

  Server.OnEvent("session.text.delta", { allServers: true }).Connect((event) => {
    const openThread = getOpenThreadForActiveProject();
    if (!openThread) return;
    const eventSessionId = extractEventSessionId(event);
    if (!eventSessionId || eventSessionId !== openThread.sessionID) return;

    const data = event.data;
    const part = getProp(data, "part");
    const delta =
      getString(data, "delta") ??
      getString(data, "text") ??
      getString(part, "delta") ??
      getString(part, "text");
    if (!delta) return;

    const existing = timelinesByThread.get(openThread.id) ?? emptyTimelineState();
    const prevStreaming = existing.streamingText ?? "";
    const startedAt =
      existing.streamingStartedAt ??
      getNumber(data, "startedAt") ??
      getNumber(data, "timestamp") ??
      Date.now();
    timelinesByThread.set(openThread.id, {
      ...existing,
      streamingText: prevStreaming + delta,
      streamingStartedAt: startedAt,
    });
    timelineRevision += 1;
    fireTimeline();
  });

  Server.OnEvent("session.step.", { allServers: true }).Connect((event) => {
    const openThread = getOpenThreadForActiveProject();
    if (!openThread) return;
    const eventSessionId = extractEventSessionId(event);
    if (!eventSessionId || eventSessionId !== openThread.sessionID) return;

    const data = event.data;
    const stepObj = getProp(data, "step");
    const toolName =
      getString(data, "tool") ??
      getString(data, "toolName") ??
      getString(data, "label") ??
      getString(data, "title") ??
      getString(stepObj, "label") ??
      getString(stepObj, "tool");
    const eventType = event.type.toLowerCase();
    const isStepEnd =
      eventType.endsWith(".finish") ||
      eventType.endsWith(".finished") ||
      eventType.endsWith(".done") ||
      eventType.endsWith(".completed") ||
      eventType.endsWith(".end") ||
      eventType.endsWith(".stop");

    const existing = timelinesByThread.get(openThread.id) ?? emptyTimelineState();
    const startedAt =
      existing.streamingStartedAt ??
      getNumber(data, "startedAt") ??
      getNumber(data, "timestamp") ??
      Date.now();

    if (isStepEnd) {
      timelinesByThread.set(openThread.id, {
        ...existing,
        activeToolLabel: undefined,
      });
      timelineRevision += 1;
      fireTimeline();
      scheduleLiveTimelineReload(openThread.id);
      return;
    }

    const nextToolLabel = toolName ?? existing.activeToolLabel;
    const nextActiveStep = toolName
      ? {
          label: toolName,
          tool: getString(data, "tool") ?? getString(stepObj, "tool"),
          startedAt,
        }
      : existing.activeStep;
    timelinesByThread.set(openThread.id, {
      ...existing,
      activeStep: nextActiveStep,
      activeToolLabel: nextToolLabel,
      streamingStartedAt: startedAt,
    });
    timelineRevision += 1;
    fireTimeline();
  });

  Server.OnEvent("session.", { allServers: true }).Connect((event) => {
    if (event.type === "session.text.delta" || event.type.startsWith("session.step.")) {
      return;
    }
    const openThread = getOpenThreadForActiveProject();
    if (!openThread) return;
    const eventSessionId = extractEventSessionId(event);
    if (!eventSessionId || eventSessionId !== openThread.sessionID) return;
    scheduleLiveTimelineReload(openThread.id);
  });

  Models.Changed.Connect(() => {
    modelsCatalogVersion += 1;
    fireAllUi();
  });

  Diff.Changed.Connect(() => {
    diffRevision += 1;
    fireTimeline();
  });

  Sessions.RoutedChanged.Connect((session) => {
    const snap = session?.id ? snapshotsBySession.get(session.id) : undefined;
    selectedThreadId = snap ? (selectedThreadByProject.get(snap.project.id) ?? null) : null;
    artifactPreview = null;
    artifactPreviewProjectId = null;
    ensureLiveElapsedTicker();
    refreshAll(session?.id);
  });

  ctx.Disposing.Connect(() => {
    if (rpcProjectsDebounceTask) {
      rpcProjectsDebounceTask.cancel();
      rpcProjectsDebounceTask = null;
    }
    if (pendingLiveTimelineTask) {
      pendingLiveTimelineTask.cancel();
      pendingLiveTimelineTask = null;
    }
    if (liveElapsedTask) {
      liveElapsedTask.cancel();
      liveElapsedTask = null;
    }
    for (const entry of diffCache.values()) {
      entry.conn.Disconnect();
      entry.doc.Close();
    }
    diffCache.clear();
  });

  // Commands
  ctx.AddCommand({
    id: "new",
    title: "Proyectos: Nuevo proyecto",
    slash: { name: "new-project" },
    run: () => openNewProjectDialog(),
  });

  ctx.AddCommand({
    id: "overview",
    title: "Proyectos: Abrir panel de hilos",
    bind: "mod+shift+p",
    run: () => {
      Layout.TogglePanel("overview");
      refreshAll();
    },
  });

  ctx.AddCommand({
    id: "mission-control",
    title: "Proyectos: Abrir Mission Control",
    bind: "mod+shift+m",
    run: () => {
      Layout.TogglePanel("mission-control");
      loadWorkspaceOverview(false);
    },
  });

  ctx.AddCommand({
    id: "settings",
    title: "Proyectos: Ajustes del proyecto",
    run: () => {
      const routedId = Sessions.Routed()?.id;
      const snap = routedId ? snapshotsBySession.get(routedId) : undefined;
      if (!snap) {
        Toast.Show({ title: "Abre un proyecto para ver sus ajustes" });
        return;
      }
      openProjectSettings(snap);
    },
  });

  ctx.AddCommand({
    id: "new-thread",
    title: "Proyectos: Nuevo hilo manual",
    run: () => {
      const routedId = Sessions.Routed()?.id;
      const snap = routedId ? snapshotsBySession.get(routedId) : undefined;
      if (!snap) {
        Toast.Show({ title: "Abre un proyecto para lanzar un hilo" });
        return;
      }
      openNewThreadDialog(snap.project.id);
    },
  });

  ctx.AddCommand({
    id: "next-waiting",
    title: "Proyectos: Siguiente hilo esperando respuesta",
    bind: "mod+alt+w",
    editable: true,
    run: () => {
      const routedId = Sessions.Routed()?.id;
      const activeSnap = routedId ? snapshotsBySession.get(routedId) : undefined;
      const waitingThreads: ThreadRecord[] = [];
      const seenThreadIds = new Set<string>();

      const pushWaitingFromSnap = (snap: ProjectSnapshot): void => {
        for (const thread of snap.threads) {
          if (thread.status === "waiting_on_you" && !seenThreadIds.has(thread.id)) {
            seenThreadIds.add(thread.id);
            waitingThreads.push(thread);
          }
        }
      };

      if (activeSnap) {
        pushWaitingFromSnap(activeSnap);
      }
      for (const snap of snapshotsByProject.values()) {
        if (activeSnap && snap.project.id === activeSnap.project.id) continue;
        pushWaitingFromSnap(snap);
      }

      if (waitingThreads.length > 0) {
        const currentOpen = getOpenThreadForActiveProject();
        const currentIdx = currentOpen
          ? waitingThreads.findIndex((t) => t.id === currentOpen.id)
          : -1;
        const nextIdx =
          currentIdx >= 0 ? (currentIdx + 1) % waitingThreads.length : 0;
        const target = waitingThreads[nextIdx];
        if (target) {
          openThreadInPanel(target);
          focusReplyEditorDeferred();
          return;
        }
      }

      const projectWithWaiting = projects.find((p) => p.waitingCount > 0);
      if (projectWithWaiting) {
        task.spawn(async () => {
          const res = await Server.RpcAsync<unknown>("projects", "getProject", {
            projectID: projectWithWaiting.id,
          });
          if (res.ok) {
            const payload = unwrapRpc(res.json);
            const rawSnap = getProp(payload, "snapshot");
            if (isProjectSnapshot(rawSnap)) {
              storeSnapshot(rawSnap);
              const target = rawSnap.threads.find(
                (t) => t.status === "waiting_on_you",
              );
              if (target) {
                openThreadInPanel(target);
                focusReplyEditorDeferred();
                return;
              }
            }
          }
          Toast.Show({ title: "No hay hilos esperando tu respuesta" });
        });
        return;
      }

      Toast.Show({ title: "No hay hilos esperando tu respuesta" });
    },
  });

  ctx.AddCommand({
    id: "focus-search",
    title: "Proyectos: Buscar en hilos",
    bind: "mod+alt+f",
    editable: true,
    run: () => {
      const routedId = Sessions.Routed()?.id;
      const activeSnap = routedId ? snapshotsBySession.get(routedId) : undefined;
      if (activeSnap) {
        selectedThreadByProject.delete(activeSnap.project.id);
      }
      selectedThreadId = null;
      artifactPreview = null;
      artifactPreviewProjectId = null;
      activeTab = "threads";
      Layout.OpenPanel("overview");
      ensureLiveElapsedTicker();
      firePanel();
      task.delay(0.02, () => {
        filterEditor.Focus();
      });
    },
  });

  ctx.AddCommand({
    id: "toggle-subtab",
    title: "Proyectos: Alternar Chat / Cambios en el hilo",
    bind: "mod+alt+c",
    editable: true,
    run: () => {
      const openThread = getOpenThreadForActiveProject();
      if (!openThread) {
        Toast.Show({ title: "Abre un hilo para alternar entre Chat y Cambios" });
        return;
      }
      threadSubTab = threadSubTab === "chat" ? "changes" : "chat";
      Layout.OpenPanel("overview");
      firePanel();
    },
  });

  ctx.AddCommand({
    id: "toggle-density",
    title: "Proyectos: Alternar densidad cómoda / compacta",
    bind: "mod+alt+d",
    editable: true,
    run: () => {
      const next: ListDensity =
        listDensity === "compact" ? "comfortable" : "compact";
      setListDensity(next);
      Toast.Show({
        title:
          next === "compact"
            ? "Densidad compacta activada"
            : "Densidad cómoda activada",
      });
    },
  });

  // Session row context menu items
  ctx.AddMenuItem({
    menu: "session.row",
    id: "adopt-as-project",
    title: "Convertir en proyecto (Loom)",
    icon: "folder-add-left",
    order: 20,
    when: (sessionId) => Boolean(sessionId) && !snapshotsBySession.has(sessionId),
    run: (sessionId) => adoptSessionFromRow(sessionId),
  });

  ctx.AddMenuItem({
    menu: "session.row",
    id: "move-to-project",
    title: "Mover a proyecto (Loom)...",
    icon: "branch",
    order: 21,
    when: (sessionId) => Boolean(sessionId) && !snapshotsBySession.has(sessionId),
    run: (sessionId) => moveSessionFromRow(sessionId),
  });

  // Dialog: New project
  ctx.AddDialog({
    id: "new-project",
    title: "Nuevo proyecto",
    size: "medium",
    render: (view) =>
      view.Memo(
        "new-project-dialog",
        `${changed.Version()}:${selectedTemplateId}:${creatingProject}:${nameEditor.Version()}:${goalEditor.Version()}:${directoryEditor.Version()}:${instructionsEditor.Version()}`,
        () => {
          const activeTemplate = PROJECT_TEMPLATES.find((t) => t.id === selectedTemplateId);
          return ui.col({ w: "full" }, [
            ui.dialogHeader({
              title: "Nuevo proyecto",
              description: "Crea un coordinador con hilos paralelos y memoria compartida.",
            }),
            ui.divider(),
            ui.col({ w: "full", pad: 16, gap: 12 }, [
              ui.col({ w: "full", gap: 6 }, [
                ui.text("Plantilla", LABEL_FIELD),
                ui.row({ w: "full", gap: 6, wrap: true }, [
                  ...PROJECT_TEMPLATES.map((tpl) => {
                    const isSelected = selectedTemplateId === tpl.id;
                    return ui.button({
                      key: `new-project-tpl-${tpl.id}`,
                      text: tpl.label,
                      size: "small",
                      variant: isSelected ? "primary" : "outline",
                      help: tpl.description,
                      onPress: view.Handler(() => {
                        selectedTemplateId = tpl.id;
                        instructionsEditor.SetText(tpl.instructions);
                        const currentGoal = goalEditor.Text().trim();
                        const goalCameFromTemplate = PROJECT_TEMPLATES.some(
                          (other) => other.goal && other.goal === currentGoal,
                        );
                        if (!currentGoal || goalCameFromTemplate) {
                          goalEditor.SetText(tpl.goal ?? "");
                        }
                        changed.Fire();
                      }),
                    });
                  }),
                ]),
                ...(activeTemplate
                  ? [
                      ui.text(
                        activeTemplate.modelTiers
                          ? `${activeTemplate.description} (incluye tiers sugeridos)`
                          : activeTemplate.description,
                        TEXT_FAINT,
                      ),
                    ]
                  : []),
              ]),
              ui.col({ w: "full", gap: 4 }, [
                ui.text("Nombre del proyecto", LABEL_FIELD),
                ui.field({
                  key: "project-name",
                  editor: nameEditor,
                  placeholder: "Ej. ClipHub",
                }),
              ]),
              ui.col({ w: "full", gap: 4 }, [
                ui.text("Objetivo principal (opcional)", LABEL_FIELD),
                ui.field({
                  key: "project-goal",
                  editor: goalEditor,
                  placeholder: "Ej. Coordinar issues, PRs y mejoras",
                }),
              ]),
              ui.col({ w: "full", gap: 4 }, [
                ui.text("Carpeta del repositorio (opcional)", LABEL_FIELD),
                ui.field({
                  key: "project-dir",
                  editor: directoryEditor,
                  placeholder: "C:\\Users\\...\\mi-repo",
                  mono: true,
                }),
              ]),
              ui.col({ w: "full", gap: 4 }, [
                ui.text("Instrucciones permanentes", LABEL_FIELD),
                ui.field({
                  key: "project-instructions",
                  editor: instructionsEditor,
                  placeholder: "Reglas de ramas, tests obligatorios, convenciones...",
                  multiline: true,
                  minH: 72,
                  maxH: 140,
                }),
              ]),
            ]),
            ui.divider(),
            ui.row({ w: "full", px: 16, py: 12, justify: "end", gap: 8 }, [
              ui.button({
                text: "Cancelar",
                variant: "ghost",
                onPress: view.Handler(() => Dialog.Close()),
              }),
              ui.button({
                text: creatingProject ? "Creando..." : "Crear proyecto",
                variant: "primary",
                disabled: creatingProject || !nameEditor.Text().trim(),
                loading: creatingProject,
                onPress: view.Handler(() => {
                  const name = nameEditor.Text().trim();
                  if (!name) {
                    Toast.Show({ title: "Escribe un nombre para el proyecto" });
                    return;
                  }
                  const chosenTemplate = PROJECT_TEMPLATES.find(
                    (t) => t.id === selectedTemplateId,
                  );
                  creatingProject = true;
                  changed.Fire();
                  task.spawn(async () => {
                    try {
                      const goal = goalEditor.Text().trim();
                      const directory = directoryEditor.Text().trim();
                      const instructions = instructionsEditor.Text().trim();
                      const res = await Server.RpcAsync<unknown>("projects", "createProject", {
                        name,
                        ...(goal ? { goal } : {}),
                        ...(directory ? { directory } : {}),
                        ...(instructions ? { instructions } : {}),
                        pinned: true,
                      });
                      const payload = unwrapRpc(res.json);
                      const rawSnap = getProp(payload, "snapshot");
                      if (res.ok && isProjectSnapshot(rawSnap)) {
                        let finalSnap = rawSnap;
                        if (chosenTemplate && chosenTemplate.modelTiers) {
                          const tierRes = await Server.RpcAsync<unknown>(
                            "projects",
                            "updateProject",
                            {
                              projectID: rawSnap.project.id,
                              modelTiers: chosenTemplate.modelTiers,
                            },
                          );
                          if (tierRes.ok) {
                            const tierPayload = unwrapRpc(tierRes.json);
                            const updatedSnap = getProp(tierPayload, "snapshot");
                            if (isProjectSnapshot(updatedSnap)) {
                              finalSnap = updatedSnap;
                            }
                          }
                        }
                        storeSnapshot(finalSnap);
                        Dialog.Close();
                        Tabs.Open({
                          sessionId: finalSnap.project.coordinatorSessionID,
                          focus: true,
                        });
                        Layout.OpenPanel("overview");
                        refreshAll(finalSnap.project.coordinatorSessionID);
                      } else {
                        Toast.Show({
                          title: res.error ?? "No se pudo crear el proyecto",
                          variant: "error",
                        });
                      }
                    } finally {
                      creatingProject = false;
                      changed.Fire();
                    }
                  });
                }),
              }),
            ]),
          ]);
        },
      ),
  });

  // Register modular dialogs & slots
  registerNewThreadDialog(ctx, app);
  registerContextDialogs(ctx, app);
  registerProjectSettingsDialog(ctx, app, {
    maxConcurrentEditor: settingsMaxConcurrentEditor,
    verifyCommandEditor: settingsVerifyCommandEditor,
    getAutoFixCi: () => settingsAutoFixCi,
    setAutoFixCi: (value) => {
      settingsAutoFixCi = value;
      changed.Fire();
    },
    getAutoEscalateTier: () => settingsAutoEscalateTier,
    setAutoEscalateTier: (value) => {
      settingsAutoEscalateTier = value;
      changed.Fire();
    },
  });
  registerSidebarSlot(ctx, app, {
    onOpenMissionControl: openMissionControl,
  });
  registerProjectHeaderSlot(ctx, app);
  registerMessageFooterSlot(ctx, app);

  // Mission Control panel (global workspace overview)
  ctx.AddPanel({
    id: "mission-control",
    title: "Mission Control",
    description: "Resumen global de proyectos, atención requerida, colas y hilos pospuestos",
    icon: "window-analytics",
    width: 400,
    enabled: true,
    tabTitle: () => {
      void missionControlSignal.Version();
      void sidebarSignal.Version();
      let totalWaiting = 0;
      if (missionControlOverview) {
        totalWaiting = missionControlOverview.totalWaiting;
      } else {
        for (const project of projects) {
          totalWaiting += Math.max(0, project.waitingCount);
        }
      }
      return totalWaiting > 0 ? `Mission Control (${totalWaiting})` : "Mission Control";
    },
    onFocus: () => {
      loadWorkspaceOverview(missionControlOverview !== null);
    },
    render: (view, props) => {
      const mcVer = missionControlSignal.Version();
      const sideVer = sidebarSignal.Version();
      const routedId = Sessions.Routed()?.id ?? props.sessionId;
      const activeProjectId = routedId
        ? (snapshotsBySession.get(routedId)?.project.id ?? null)
        : null;
      if (!missionControlOverview && !missionControlLoading && !missionControlError) {
        loadWorkspaceOverview(false, true);
      }

      return view.Memo(
        "mission-control-panel",
        `${mcVer}:${sideVer}:${missionControlRevision}:${missionControlLoading}:${missionControlError ?? ""}:${activeProjectId ?? ""}`,
        () =>
          renderMissionControlView(
            view,
            {
              overview: missionControlOverview,
              loading: missionControlLoading,
              error: missionControlError,
              activeProjectID: activeProjectId,
            },
            {
              onRefresh: () => loadWorkspaceOverview(false),
              onNewProject: () => openNewProjectDialog(),
              onOpenAttentionThread: (projectID, thread) => {
                const snap = snapshotsByProject.get(projectID);
                if (snap) {
                  openThreadInPanel(thread);
                  return;
                }
                task.spawn(async () => {
                  const res = await Server.RpcAsync<unknown>("projects", "getProject", {
                    projectID,
                  });
                  if (res.ok) {
                    const payload = unwrapRpc(res.json);
                    const rawSnap = getProp(payload, "snapshot");
                    if (isProjectSnapshot(rawSnap)) {
                      storeSnapshot(rawSnap);
                      openThreadInPanel(thread);
                      return;
                    }
                  }
                  Toast.Show({
                    title: "No se pudo abrir el hilo seleccionado",
                    variant: "error",
                  });
                });
              },
              onOpenProject: (project) => openProject(project),
            },
          ),
      );
    },
  });

  // Right panel: Hilos | Contexto | Programadas + Embedded Thread Detail (Chat | Cambios)
  ctx.AddPanel({
    id: "overview",
    title: "Hilos",
    description: "Hilos paralelos, contexto, diffs y tareas programadas del proyecto",
    icon: "folder",
    first: true,
    width: 390,
    enabled: true,
    tabTitle: (sessionId) => {
      void panelSignal.Version();
      void sidebarSignal.Version();
      const snap = snapshotsBySession.get(sessionId);
      if (!snap) return "Hilos";
      const waiting = snap.threads.filter((t) => t.status === "waiting_on_you").length;
      const working = snap.threads.filter((t) => t.status === "working").length;
      if (waiting > 0) return `Hilos (${waiting})`;
      if (working > 0) return `Hilos · ${working}`;
      return "Hilos";
    },
    render: (view, props) => {
      const panelVer = panelSignal.Version();
      const sideVer = sidebarSignal.Version();
      if (props.sessionId && props.sessionId !== lastLoadedSessionId && !loading) {
        refreshAll(props.sessionId);
      }
      const snap = snapshotsBySession.get(props.sessionId);
      const activeSelectedId = snap
        ? (selectedThreadByProject.get(snap.project.id) ?? null)
        : null;
      const selectedThread =
        snap && activeSelectedId
          ? (snap.threads.find((t) => t.id === activeSelectedId) ?? null)
          : null;
      const isPreviewOpen = Boolean(
        artifactPreview &&
          snap &&
          (!artifactPreviewProjectId || artifactPreviewProjectId === snap.project.id),
      );
      const isThreadDetailOpen = Boolean(selectedThread && !isPreviewOpen);
      const timelineVer = isThreadDetailOpen ? timelineSignal.Version() : 0;
      const workingTick =
        isThreadDetailOpen && selectedThread && selectedThread.status === "working"
          ? liveElapsedTick
          : 0;
      const filterText = filterEditor.Text();

      const autoState =
        snap && activeTab === "automations"
          ? automationsByProject.get(snap.project.id)
          : undefined;
      const autoKey = autoState
        ? `${autoState.loading}:${autoState.loaded}:${autoState.disabled}:${autoState.items.length}:${autoState.error ?? ""}`
        : "";

      const previewKey = artifactPreview
        ? `${artifactPreviewRevision}:${artifactPreview.artifact.id}:${artifactPreview.loading}:${artifactPreview.missing}:${artifactPreview.error ?? ""}`
        : "none";

      const detailTimelineRevision = isThreadDetailOpen ? timelineRevision : 0;
      const detailDiffRevision = isThreadDetailOpen ? diffRevision : 0;
      const detailDiffMode = isThreadDetailOpen ? Diff.Mode() : "";
      const detailReplyVer = isThreadDetailOpen ? replyEditor.Version() : 0;

      return view.Memo(
        "overview-panel",
        `${props.sessionId}:${snap?.project.id ?? ""}:${activeTab}:${threadSubTab}:${activeSelectedId ?? ""}:${listDensity}:${previewKey}:${filterEditor.Version()}:${detailReplyVer}:${panelVer}:${sideVer}:${timelineVer}:${detailTimelineRevision}:${modelsCatalogVersion}:${detailDiffRevision}:${detailDiffMode}:${workingTick}:${projects.length}:${loading}:${sendingReply}:${cleaningMode ?? ""}:${settingModelThreadId ?? ""}:${deletingThreadId ?? ""}:${removingContextId ?? ""}:${deletingAutomationId ?? ""}:${memoryBusyKey ?? ""}:${autoKey}:${pendingPermissionBusy.size}:${rpcBlocked}:${lastError ?? ""}`,
        () => {
          // Non-project session fallback
          if (!snap) {
            return ui.col({ w: "full", h: "full", fill: "bg-base" }, [
              ui.col({ w: "full", shrink: false }, [
                ui.row({ w: "full", px: 12, py: 8, align: "center", justify: "between" }, [
                  ui.text("Proyectos", { size: 13, weight: "semibold", color: "text-strong" }),
                  ui.iconButton({
                    icon: "refresh",
                    size: "small",
                    variant: "ghost",
                    label: "Refrescar",
                    help: "Refrescar lista de proyectos",
                    disabled: loading,
                    onPress: view.Handler(() => refreshAll(props.sessionId)),
                  }),
                ]),
                ui.divider(),
              ]),
              ui.col(
                { w: "full", grow: 1, shrink: true, minH: 0, scrollY: true, pad: 12, gap: 10 },
                [
                  renderConnectionBanner(view, props.sessionId),
                  ui.text(
                    projects.length > 0
                      ? "Selecciona un proyecto o crea uno nuevo:"
                      : "Esta sesión no pertenece a un proyecto todavía.",
                    { size: 12, color: "text-weak", wrap: true },
                  ),
                  ...projects.map((project) =>
                    ui.row(
                      {
                        key: project.id,
                        w: "full",
                        px: 8,
                        py: 7,
                        radius: 6,
                        align: "center",
                        justify: "between",
                        gap: 8,
                        hover: "surface-hover",
                        cursor: "pointer",
                        onPress: view.Handler(() => openProject(project)),
                      },
                      [
                        ui.row({ align: "center", gap: 7, grow: 1, shrink: true, minW: 0 }, [
                          ui.icon("folder", { size: 13, color: "icon-weak" }),
                          ui.text(project.name, {
                            size: 12,
                            weight: "medium",
                            color: "text-strong",
                            noWrap: true,
                            truncate: true,
                          }),
                        ]),
                        ui.text(`${project.totalThreads} hilos`, TEXT_FAINT),
                      ],
                    ),
                  ),
                  ui.box({ pt: 4 }, [
                    ui.button({
                      text: "Nuevo proyecto",
                      icon: "plus",
                      variant: "outline",
                      size: "small",
                      onPress: view.Handler(() => openNewProjectDialog()),
                    }),
                  ]),
                ],
              ),
            ]);
          }

          // Embedded artifact / handoff preview
          if (
            artifactPreview &&
            (!artifactPreviewProjectId || artifactPreviewProjectId === snap.project.id)
          ) {
            const currentPreview = artifactPreview;
            return renderArtifactPreview(view, currentPreview, {
              onBack: () => {
                artifactPreview = null;
                artifactPreviewProjectId = null;
                artifactPreviewRevision += 1;
                firePanel();
              },
              onCopy: (content) => {
                System.CopyText(content);
                Toast.Show({
                  title: "Contenido copiado al portapapeles",
                  variant: "success",
                });
              },
              onOpenFile: (art) => {
                if (art.path) {
                  handleOpenContextTarget(
                    art.path,
                    "file",
                    snap.project.directory,
                    artifactPreviewSessionId || props.sessionId,
                  );
                } else if (currentPreview.content) {
                  System.CopyText(currentPreview.content);
                  Toast.Show({
                    title: "Contenido copiado al portapapeles",
                    variant: "success",
                  });
                }
              },
            });
          }

          // Embedded thread view (Chat | Cambios)
          if (selectedThread) {
            return renderThreadDetail(
              view,
              app,
              snap,
              selectedThread,
              props.sessionId,
              threadViewCallbacks,
            );
          }

          // Main panel: Hilos | Contexto | Programadas
          const idleCount = snap.threads.filter((t) => t.status === "idle").length;
          const resolvedCount = snap.threads.filter((t) => t.status === "resolved").length;
          const activeCount = snap.threads.filter((t) => t.status !== "resolved").length;
          const threadsLabel =
            activeCount > 0 ? `Hilos (${activeCount})` : `Hilos (${snap.threads.length})`;

          return ui.col({ w: "full", h: "full", fill: "bg-base" }, [
            // Fixed top bar
            ui.col({ w: "full", shrink: false }, [
              ui.row({ w: "full", px: 10, pt: 4, pb: 0, align: "center", justify: "between", gap: 4 }, [
                ui.tabs({
                  value: activeTab,
                  variant: "underline",
                  size: "small",
                  items: [
                    { id: "threads", label: threadsLabel },
                    { id: "context", label: "Contexto" },
                    { id: "automations", label: "Programadas" },
                  ],
                  onChange: view.Handler((ev) => {
                    const nextTab: PanelTab =
                      ev.value === "context"
                        ? "context"
                        : ev.value === "automations"
                          ? "automations"
                          : "threads";
                    activeTab = nextTab;
                    if (nextTab === "automations") {
                      loadAutomations(snap.project.id);
                    }
                    firePanel();
                  }),
                }),
                ui.row({ align: "center", gap: 1, pb: 4, shrink: false }, [
                  ui.iconButton({
                    icon: "plus",
                    size: "small",
                    variant: "ghost",
                    label: "Nuevo hilo",
                    help: "Lanzar nuevo hilo manual",
                    onPress: view.Handler(() => openNewThreadDialog(snap.project.id)),
                  }),
                  ui.iconButton({
                    icon: "refresh",
                    size: "small",
                    variant: "ghost",
                    label: "Refrescar",
                    help: "Refrescar proyecto",
                    disabled: loading,
                    onPress: view.Handler(() => {
                      refreshAll(props.sessionId);
                      if (activeTab === "automations") {
                        loadAutomations(snap.project.id, true);
                      }
                    }),
                  }),
                  ui.iconButton({
                    icon: "settings-gear",
                    size: "small",
                    variant: "ghost",
                    label: "Ajustes",
                    help: "Ajustes del proyecto",
                    onPress: view.Handler(() => openProjectSettings(snap)),
                  }),
                  ui.iconButton({
                    key: "panel-more-menu",
                    icon: "outline-dots",
                    size: "small",
                    variant: "ghost",
                    label: "Más acciones",
                    help: "Acciones del proyecto",
                    menuTrigger: true,
                    onPress: view.Handler(async () => {
                      const picked = await Menu.OpenAsync({
                        anchorKey: "panel-more-menu",
                        side: "bottom",
                        align: "end",
                        label: "Acciones del proyecto",
                        items: [
                          {
                            id: "new-thread",
                            title: "Nuevo hilo manual",
                            icon: "plus",
                          },
                          {
                            id: "settings",
                            title: "Ajustes del proyecto",
                            icon: "settings-gear",
                          },
                          {
                            id: "refresh",
                            title: "Refrescar",
                            icon: "refresh",
                          },
                          {
                            id: "toggle-density",
                            title:
                              listDensity === "compact"
                                ? "Densidad: Cómoda"
                                : "Densidad: Compacta",
                            icon: "bullet-list",
                          },
                          { kind: "separator" },
                          {
                            id: "cleanup-idle",
                            title:
                              idleCount > 0
                                ? `Limpiar inactivos (${idleCount})`
                                : "Limpiar inactivos",
                            icon: "archive",
                            enabled: idleCount > 0 && cleaningMode === null,
                          },
                          {
                            id: "delete-resolved",
                            title:
                              resolvedCount > 0
                                ? `Borrar resueltos (${resolvedCount})`
                                : "Borrar resueltos",
                            icon: "trash",
                            danger: true,
                            enabled: resolvedCount > 0 && cleaningMode === null,
                          },
                        ],
                      });
                      if (picked === "new-thread") {
                        openNewThreadDialog(snap.project.id);
                      } else if (picked === "settings") {
                        openProjectSettings(snap);
                      } else if (picked === "refresh") {
                        refreshAll(props.sessionId);
                      } else if (picked === "toggle-density") {
                        setListDensity(
                          listDensity === "compact" ? "comfortable" : "compact",
                        );
                      } else if (picked === "cleanup-idle") {
                        handleCleanupIdle(snap.project.id, props.sessionId);
                      } else if (picked === "delete-resolved") {
                        handleDeleteResolved(snap.project.id, resolvedCount, props.sessionId);
                      }
                    }),
                  }),
                ]),
              ]),
              ui.divider(),
              ...(activeTab === "threads"
                ? [
                    ui.box({ w: "full", px: 10, pt: 8, pb: 4 }, [
                      ui.field({
                        key: "filter-threads",
                        editor: filterEditor,
                        placeholder: "Buscar hilos...",
                        icon: "magnifying-glass",
                        clearable: filterText.length > 0,
                      }),
                    ]),
                  ]
                : []),
            ]),

            // Scrollable content area
            ui.col(
              {
                key: `panel-scroll-${activeTab}`,
                w: "full",
                grow: 1,
                shrink: true,
                minH: 0,
                scrollY: true,
                px: 10,
                py: 8,
                gap: 10,
              },
              [
                renderConnectionBanner(view, props.sessionId),
                ...(activeTab === "threads"
                  ? renderThreadsList(
                      view,
                      app,
                      snap,
                      filterText,
                      props.sessionId,
                      threadViewCallbacks,
                    )
                  : activeTab === "context"
                    ? renderContextTab(
                        view,
                        app,
                        snap,
                        props.sessionId,
                        contextViewCallbacks,
                      )
                    : renderAutomationsTab(view, app, snap)),
              ],
            ),
          ]);
        },
      );
    },
  });

  task.spawn(loadUiPrefs);
  refreshAll();
});
