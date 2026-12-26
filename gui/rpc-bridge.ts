import ui from "@opencode/ui";
import { emptyProjectUsageState, emptyTimelineState } from "./format";
import { formatModelRef, getBool, getProp, isProjectSnapshot, isProjectSummaryList, unwrapRpc } from "./parsers-common";
import { parseProjectUsagePayload } from "./parsers-projects";
import { extractPendingForms, extractPendingPermissions, mergePendingForms, mergePermissions } from "./parsers-threads";
import { parseActiveStep, parseTimelineMessages, parseTimelineTodos } from "./parsers-timeline";
import { createSettingsActions } from "./rpc-actions-settings";
import { createSuggestionActions } from "./rpc-actions-suggestions";
import { createThreadActions } from "./rpc-actions-threads";
import type { ProjectTemplateId } from "./templates";
import type {
  ArtifactPreviewState,
  AutomationsState,
  ContextItemAddKind,
  ListDensity,
  ModelTier,
  PanelTab,
  ProjectNotificationSetting,
  ProjectSnapshot,
  ProjectSummary,
  ProjectUsageState,
  ThreadFilterMode,
  ThreadSortMode,
  ThreadStatus,
  ThreadTimelineState,
  ThreadStartMode,
  ThreadViewTab,
  WorkspaceOverview,
} from "./types";

export interface RpcErrorLike {
  status: number;
  error?: string;
  text: string;
}

export interface GuiMutableState {
  projects: ProjectSummary[];
  listDensity: ListDensity;
  threadFilterMode: ThreadFilterMode;
  threadSortMode: ThreadSortMode;
  newProjectIcon: string;
  newProjectColor: string;
  settingsIcon: string;
  settingsColor: string;
  windowVisible: boolean;
  activeTab: PanelTab;
  threadSubTab: ThreadViewTab;
  selectedThreadId: string | null;
  lastError: string | null;
  rpcBlocked: boolean;
  loading: boolean;
  lastLoadedSessionId: string | null;
  timelineRevision: number;
  modelsCatalogVersion: number;
  diffRevision: number;
  liveElapsedTick: number;
  cleaningMode: "idle" | "resolved" | null;
  creatingProject: boolean;
  selectedTemplateId: ProjectTemplateId;
  sendingReply: boolean;
  settingModelThreadId: string | null;
  deletingThreadId: string | null;
  newThreadProjectId: string | null;
  newThreadTier: ModelTier;
  newThreadIsolate: boolean;
  spawningThread: boolean;
  suggestionBusyKey: string | null;
  suggestionsBusyProjectId: string | null;
  setupBusyProjectId: string | null;
  contextProjectId: string | null;
  contextKind: ContextItemAddKind;
  addingContextItem: boolean;
  removingContextId: string | null;
  automationProjectId: string | null;
  automationTriggerKind: "every" | "cron" | "at";
  creatingAutomation: boolean;
  deletingAutomationId: string | null;
  settingsProjectId: string | null;
  settingsPinned: boolean;
  settingsPaused: boolean;
  settingsCrossProject: boolean;
  settingsExternalAccess: boolean;
  settingsThreadStartMode: ThreadStartMode;
  settingsAutoFixCi: boolean;
  settingsAutoEscalateTier: boolean;
  settingsAutoContinueAfterLimit: boolean;
  settingsNotifications: ProjectNotificationSetting;
  savingSettings: boolean;
  addingMemory: boolean;
  memoryBusyKey: string | null;
  missionControlOverview: WorkspaceOverview | null;
  missionControlLoading: boolean;
  missionControlPendingRefresh: boolean;
  missionControlPendingSilent: boolean;
  missionControlError: string | null;
  missionControlRevision: number;
  artifactPreview: ArtifactPreviewState | null;
  artifactPreviewProjectId: string | null;
  artifactPreviewSessionId: string | null;
  artifactPreviewRevision: number;
}

export interface GuiMaps {
  snapshotsBySession: Map<string, ProjectSnapshot>;
  snapshotsByProject: Map<string, ProjectSnapshot>;
  selectedThreadByProject: Map<string, string>;
  timelinesByThread: Map<string, ThreadTimelineState>;
  timelineInFlight: Set<string>;
  pendingPermissionBusy: Set<string>;
  automationsByProject: Map<string, AutomationsState>;
  usageByProject: Map<string, ProjectUsageState>;
  initializedProjects: Set<string>;
  lastKnownThreadStatuses: Map<string, ThreadStatus>;
}

export interface RpcBridgeDeps {
  services: {
    Server: ServerService;
    Sessions: SessionsService;
    Tabs: TabsService;
    Layout: LayoutService;
    Dialog: DialogService;
    Toast: ToastService;
    Menu: MenuService;
    Links: LinksService;
    Models: ModelsService;
    Workspace: WorkspaceService;
    System: SystemService;
  };
  editors: {
    replyEditor: Editor;
    newThreadTitleEditor: Editor;
    newThreadPromptEditor: Editor;
    contextTargetEditor: Editor;
    contextLabelEditor: Editor;
    automationNameEditor: Editor;
    automationScheduleEditor: Editor;
    automationPromptEditor: Editor;
    settingsNameEditor: Editor;
    settingsGoalEditor: Editor;
    settingsInstructionsEditor: Editor;
    settingsCoordinatorModelEditor: Editor;
    settingsThreadModelEditor: Editor;
    settingsTierFastEditor: Editor;
    settingsTierStandardEditor: Editor;
    settingsTierHeavyEditor: Editor;
    settingsMaxConcurrentEditor: Editor;
    settingsVerifyCommandEditor: Editor;
    memoryKeyEditor: Editor;
    memoryContentEditor: Editor;
  };
  state: GuiMutableState;
  maps: GuiMaps;
  signals: {
    changed: () => void;
    sidebar: () => void;
    panel: () => void;
    timeline: () => void;
    missionControl: () => void;
    all: () => void;
  };
  callbacks: {
    storeSnapshot: (snapshot: ProjectSnapshot) => void;
    applyThreadSnapshotUpdate: (threadID: string, rawThread: unknown) => void;
    updateAppBadge: () => void;
    ensureLiveElapsedTicker: () => void;
    releaseThreadDiff: (sessionId: string) => void;
    openProjectSettings: (snap: ProjectSnapshot) => void;
  };
}

export interface RpcBridgeActionContext {
  Server: ServerService;
  Sessions: SessionsService;
  Tabs: TabsService;
  Layout: LayoutService;
  Dialog: DialogService;
  Toast: ToastService;
  Menu: MenuService;
  Links: LinksService;
  Models: ModelsService;
  Workspace: WorkspaceService;
  System: SystemService;
  editors: RpcBridgeDeps["editors"];
  state: GuiMutableState;
  maps: GuiMaps;
  signals: RpcBridgeDeps["signals"];
  callbacks: RpcBridgeDeps["callbacks"];
  toastError: (title: string) => void;
  toastOk: (title: string) => void;
  storeSnapshotFromJson: (json: unknown) => ProjectSnapshot | null;
  applyThreadFromJson: (threadID: string, json: unknown) => unknown;
  loadThreadTimeline: (threadID: string, silent?: boolean) => void;
  refreshAll: (explicitSessionId?: string, retryAttempt?: number) => void;
}

export function isRpcPermissionRevoked(res: RpcErrorLike): boolean {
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

export function isTransientReloadFailure(res: RpcErrorLike): boolean {
  if (isRpcPermissionRevoked(res)) return false;
  return res.status === 0 || res.status === 404 || res.status === 502 || res.status === 503;
}

export function renderConnectionBanner(
  view: View,
  options: {
    rpcBlocked: boolean;
    lastError: string | null;
    onOpenSettings: () => void;
    onRetry: () => void;
  },
): UiNode | null {
  if (!options.lastError && !options.rpcBlocked) return null;
  if (options.rpcBlocked) {
    return ui.frame(
      { direction: "col", w: "full", px: 10, py: 8, gap: 6, radius: 6, fill: "status-warning-bg" },
      [
        ui.text(
          "RPC pausado: el plugin cambió en disco y requiere volver a aprobar/recargar en Extensiones → Plugins. La lista inferior puede estar desactualizada.",
          { size: 11, color: "status-warning", wrap: true },
        ),
        ui.row({ align: "center", gap: 6 }, [
          ui.button({
            text: "Abrir Ajustes",
            icon: "settings-gear",
            size: "small",
            variant: "outline",
            onPress: view.Handler(options.onOpenSettings),
          }),
          ui.button({
            text: "Reintentar",
            icon: "refresh",
            size: "small",
            variant: "ghost",
            onPress: view.Handler(options.onRetry),
          }),
        ]),
      ],
    );
  }
  return ui.frame(
    { direction: "col", w: "full", px: 10, py: 8, gap: 6, radius: 6, fill: "status-danger-bg" },
    [
      ui.text(options.lastError ?? "Error de conexión RPC", {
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
          onPress: view.Handler(options.onRetry),
        }),
      ]),
    ],
  );
}

export function createRpcBridge(deps: RpcBridgeDeps) {
  const { Server, Sessions, Tabs, Layout, Dialog, Toast, Menu, Links, Models, Workspace, System } = deps.services;
  const { editors, state, maps, signals, callbacks } = deps;
  const LIVE_TIMELINE_THROTTLE_MS = 500;
  let lastLiveTimelineFetchAt = 0;
  let pendingLiveTimelineTask: TaskHandle | null = null;
  let pendingLiveTimelineThreadId: string | null = null;

  const toastError = (title: string) => Toast.Show({ title, variant: "error" });
  const toastOk = (title: string) => Toast.Show({ title, variant: "success" });

  function storeSnapshotFromJson(json: unknown): ProjectSnapshot | null {
    const rawSnap = getProp(unwrapRpc(json), "snapshot");
    if (!isProjectSnapshot(rawSnap)) return null;
    callbacks.storeSnapshot(rawSnap);
    return rawSnap;
  }

  function applyThreadFromJson(threadID: string, json: unknown): unknown {
    const rawThread = getProp(unwrapRpc(json), "thread");
    if (rawThread) callbacks.applyThreadSnapshotUpdate(threadID, rawThread);
    return rawThread;
  }

  function cancelPendingTimeline(): void {
    if (pendingLiveTimelineTask) {
      pendingLiveTimelineTask.cancel();
      pendingLiveTimelineTask = null;
    }
    pendingLiveTimelineThreadId = null;
  }

  function loadThreadTimeline(threadID: string, silent = false): void {
    if (maps.timelineInFlight.has(threadID)) return;
    maps.timelineInFlight.add(threadID);
    const existing = maps.timelinesByThread.get(threadID) ?? emptyTimelineState();
    if (!silent) {
      maps.timelinesByThread.set(threadID, { ...existing, loading: true, error: null });
      state.timelineRevision += 1;
      signals.timeline();
    }
    task.spawn(async () => {
      try {
        const res = await Server.RpcAsync<unknown>("projects", "getThreadTimeline", {
          threadID,
          limit: 30,
        });
        const current = maps.timelinesByThread.get(threadID) ?? emptyTimelineState();
        if (!res.ok) {
          maps.timelinesByThread.set(threadID, {
            ...current,
            loading: false,
            loaded: true,
            error: res.error ?? `Error ${res.status}`,
            sessionMissing: res.status === 404 ? true : current.sessionMissing,
            updatedAt: Date.now(),
          });
          return;
        }
        const payload = unwrapRpc(res.json);
        const threadObj = getProp(payload, "thread");
        const payloadPerms = mergePermissions(
          extractPendingPermissions(payload),
          extractPendingPermissions(threadObj),
        );
        const payloadForms = mergePendingForms(
          extractPendingForms(payload),
          extractPendingForms(threadObj),
        );
        const model =
          formatModelRef(getProp(payload, "model")) ||
          formatModelRef(getProp(threadObj, "model")) ||
          current.model;
        if (threadObj) callbacks.applyThreadSnapshotUpdate(threadID, threadObj);

        const prevPermKey = current.pendingPermissions.map((p) => p.requestID).join(",");
        const nextPermKey = payloadPerms.map((p) => p.requestID).join(",");
        const prevFormKey = (current.pendingForms ?? []).map((f) => f.formID).join(",");
        const nextFormKey = payloadForms.map((f) => f.formID).join(",");
        maps.timelinesByThread.set(threadID, {
          loading: false,
          loaded: true,
          error: null,
          sessionMissing: getBool(payload, "sessionMissing") ?? false,
          messages: parseTimelineMessages(payload),
          todos: parseTimelineTodos(payload),
          activeStep: parseActiveStep(payload),
          pendingPermissions: payloadPerms,
          pendingForms: payloadForms,
          model,
          updatedAt: Date.now(),
          streamingText: "",
        });
        if (prevPermKey !== nextPermKey || prevFormKey !== nextFormKey) signals.panel();
      } catch (err) {
        const current = maps.timelinesByThread.get(threadID) ?? emptyTimelineState();
        maps.timelinesByThread.set(threadID, {
          ...current,
          loading: false,
          loaded: true,
          error: String(err),
          updatedAt: Date.now(),
        });
      } finally {
        maps.timelineInFlight.delete(threadID);
        state.timelineRevision += 1;
        callbacks.ensureLiveElapsedTicker();
        signals.timeline();
      }
    });
  }

  function scheduleLiveTimelineReload(threadID: string): void {
    const now = Date.now();
    const elapsed = now - lastLiveTimelineFetchAt;
    if (elapsed >= LIVE_TIMELINE_THROTTLE_MS && !maps.timelineInFlight.has(threadID)) {
      cancelPendingTimeline();
      lastLiveTimelineFetchAt = now;
      loadThreadTimeline(threadID, true);
      return;
    }
    pendingLiveTimelineThreadId = threadID;
    if (pendingLiveTimelineTask) return;
    pendingLiveTimelineTask = task.delay(
      Math.max(120, LIVE_TIMELINE_THROTTLE_MS - elapsed) / 1000,
      () => {
        pendingLiveTimelineTask = null;
        const targetId = pendingLiveTimelineThreadId;
        pendingLiveTimelineThreadId = null;
        if (!targetId || targetId !== state.selectedThreadId) return;
        lastLiveTimelineFetchAt = Date.now();
        loadThreadTimeline(targetId, true);
      },
    );
  }

  function refreshAll(explicitSessionId?: string, retryAttempt = 0): void {
    state.loading = true;
    if (retryAttempt === 0) state.lastError = null;
    let scheduledTransientRetry = false;

    const handleFailure = (label: string, res: RpcErrorLike): boolean => {
      if (isRpcPermissionRevoked(res)) {
        state.rpcBlocked = true;
        state.lastError = `RPC bloqueado (${res.status}): ${res.error ?? res.text}`;
        return true;
      }
      if (isTransientReloadFailure(res) && retryAttempt < 2) {
        scheduledTransientRetry = true;
        task.delay(0.45, () => refreshAll(explicitSessionId, retryAttempt + 1));
        return true;
      }
      state.lastError = `RPC ${label} falló (${res.status}): ${res.error ?? res.text}`;
      return false;
    };

    task.spawn(async () => {
      try {
        const listRes = await Server.RpcAsync<unknown>("projects", "listProjects", {});
        if (!listRes.ok) {
          if (handleFailure("listProjects", listRes)) return;
        } else {
          state.rpcBlocked = false;
          const rawProjects = getProp(unwrapRpc(listRes.json), "projects");
          if (isProjectSummaryList(rawProjects)) {
            state.projects = rawProjects;
            callbacks.updateAppBadge();
          }
        }
        const targetSessionId = explicitSessionId ?? Sessions.Routed()?.id;
        if (!targetSessionId) return;
        state.lastLoadedSessionId = targetSessionId;
        const snapRes = await Server.RpcAsync<unknown>("projects", "getProject", {
          sessionID: targetSessionId,
        });
        if (!snapRes.ok) {
          if (handleFailure("getProject", snapRes)) return;
          return;
        }
        state.rpcBlocked = false;
        const rawSnap = storeSnapshotFromJson(snapRes.json);
        if (!rawSnap) return;
        const rememberedId = maps.selectedThreadByProject.get(rawSnap.project.id) ?? null;
        if (rememberedId) {
          if (rawSnap.threads.some((t) => t.id === rememberedId)) {
            state.selectedThreadId = rememberedId;
          } else {
            maps.selectedThreadByProject.delete(rawSnap.project.id);
            if (state.selectedThreadId === rememberedId) state.selectedThreadId = null;
          }
        } else if (
          state.selectedThreadId &&
          !rawSnap.threads.some((t) => t.id === state.selectedThreadId)
        ) {
          state.selectedThreadId = null;
        }
        for (const thread of rawSnap.threads) {
          if (thread.status === "waiting_on_you") loadThreadTimeline(thread.id, true);
        }
      } catch (err) {
        state.lastError = String(err);
      } finally {
        if (!scheduledTransientRetry) {
          state.loading = false;
          callbacks.ensureLiveElapsedTicker();
          signals.all();
          if (state.selectedThreadId && !state.rpcBlocked) {
            loadThreadTimeline(state.selectedThreadId, true);
          }
        }
      }
    });
  }

  function refreshBackgroundProject(projectID: string): void {
    task.spawn(async () => {
      const res = await Server.RpcAsync<unknown>("projects", "getProject", { projectID });
      if (res.ok && storeSnapshotFromJson(res.json)) {
        signals.sidebar();
        signals.panel();
      }
    });
  }

  function loadProjectUsage(projectID: string, force = false): void {
    const current = maps.usageByProject.get(projectID) ?? emptyProjectUsageState();
    if (current.loading || (current.loaded && !force)) return;
    maps.usageByProject.set(projectID, { ...current, loading: true, error: null });
    signals.changed();
    task.spawn(async () => {
      try {
        const res = await Server.RpcAsync<unknown>("projects", "getProjectUsage", { projectID });
        maps.usageByProject.set(
          projectID,
          res.ok
            ? { loading: false, loaded: true, error: null, usage: parseProjectUsagePayload(unwrapRpc(res.json)) }
            : {
                loading: false,
                loaded: true,
                error:
                  res.status === 404
                    ? "El servidor actual aún no expone métricas de uso por proyecto."
                    : res.error ?? `Error ${res.status}`,
                usage: null,
              },
        );
      } catch (err) {
        maps.usageByProject.set(projectID, { loading: false, loaded: true, error: String(err), usage: null });
      } finally {
        signals.changed();
      }
    });
  }

  function openProjectSettingsBySummary(project: ProjectSummary): void {
    const cached = maps.snapshotsByProject.get(project.id);
    if (cached) {
      callbacks.openProjectSettings(cached);
      return;
    }
    task.spawn(async () => {
      const res = await Server.RpcAsync<unknown>("projects", "getProject", { projectID: project.id });
      if (!res.ok) {
        toastError(res.error ?? "No se pudieron cargar los ajustes del proyecto");
        return;
      }
      const rawSnap = storeSnapshotFromJson(res.json);
      if (rawSnap) callbacks.openProjectSettings(rawSnap);
      else toastError("No se encontró el proyecto");
    });
  }





























  const actionContext: RpcBridgeActionContext = {
    Server,
    Sessions,
    Tabs,
    Layout,
    Dialog,
    Toast,
    Menu,
    Links,
    Models,
    Workspace,
    System,
    editors,
    state,
    maps,
    signals,
    callbacks,
    toastError,
    toastOk,
    storeSnapshotFromJson,
    applyThreadFromJson,
    loadThreadTimeline,
    refreshAll,
  };
  const threadActions = createThreadActions(actionContext);
  const settingsActions = createSettingsActions(actionContext);
  const suggestionActions = createSuggestionActions(actionContext);

  return {
    cancelPendingTimeline,
    loadThreadTimeline,
    scheduleLiveTimelineReload,
    refreshAll,
    refreshBackgroundProject,
    loadProjectUsage,
    openProjectSettingsBySummary,
    ...threadActions,
    ...settingsActions,
    ...suggestionActions,
  };
}
