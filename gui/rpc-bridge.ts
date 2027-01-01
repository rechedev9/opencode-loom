import ui from "@opencode/ui";
import { emptyProjectUsageState, emptyTimelineState } from "./format";
import { t } from "./i18n";
import { formatModelRef, getBool, getProp, getString, isProjectSnapshot, isProjectSummaryList, unwrapRpc } from "./parsers-common";
import { parseProjectUsagePayload } from "./parsers-projects";
import { extractPendingForms, extractPendingPermissions, mergePendingForms, mergePermissions } from "./parsers-threads";
import { parseActiveStep, parseTimelineMessages, parseTimelineTodos } from "./parsers-timeline";
import { createLatestRequestGuard, createRefreshGate, type RefreshRun } from "./refresh-gate";
import { mergeStreamingAfterReload } from "./streaming-merge";
import { timelineChanged } from "./timeline-diff";
import { createSettingsActions } from "./rpc-actions-settings";
import { createSuggestionActions } from "./rpc-actions-suggestions";
import { createThreadActions } from "./rpc-actions-threads";
import {
  formatRpcActionError,
  formatRpcBlockedMessage,
  isRpcPermissionRevoked,
  isTransientReloadFailure,
} from "./rpc-failure";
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
  localUiRevision?: number;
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
    I18n: I18nService;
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
    isThreadOpen?: (threadID: string) => boolean;
    recomputeProjectSummary?: (snap: ProjectSnapshot) => void;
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
  I18n: I18nService;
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
  reportRpcFailure: (res: RpcErrorLike, fallbackMessage: string) => void;
}

export function renderConnectionBanner(
  view: View,
  options: {
    rpcBlocked: boolean;
    lastError: string | null;
    onOpenSettings: () => void;
    onRetry: () => void;
    I18n?: I18nService;
  },
): UiNode | null {
  if (!options.lastError && !options.rpcBlocked) return null;
  if (options.rpcBlocked) {
    return ui.frame(
      { direction: "col", w: "full", px: 10, py: 8, gap: 6, radius: 6, fill: "status-warning-bg" },
      [
        ui.text(
          options.I18n ? t(options.I18n, "rpc.bannerBlocked") : "RPC pausado: el plugin cambió en disco y requiere volver a aprobar/recargar en Extensiones → Plugins. La lista inferior puede estar desactualizada.",
          { size: 11, color: "status-warning", wrap: true },
        ),
        ui.row({ align: "center", gap: 6 }, [
          ui.button({
            text: options.I18n ? t(options.I18n, "rpc.openSettings") : "Abrir Ajustes",
            icon: "settings-gear",
            size: "small",
            variant: "outline",
            onPress: view.Handler(options.onOpenSettings),
          }),
          ui.button({
            text: options.I18n ? t(options.I18n, "rpc.retry") : "Reintentar",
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
      ui.text(options.lastError ?? (options.I18n ? t(options.I18n, "rpc.connectionError") : "Error de conexión RPC"), {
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
  const { Server, Sessions, Tabs, Layout, Dialog, Toast, Menu, Links, Models, Workspace, System, I18n } = deps.services;
  const { editors, state, maps, signals, callbacks } = deps;
  const LIVE_TIMELINE_THROTTLE_MS = 800;
  let lastLiveTimelineFetchAt = 0;
  let pendingLiveTimelineTask: TaskHandle | null = null;
  let pendingLiveTimelineThreadId: string | null = null;
  const refreshGate = createRefreshGate();
  const projectRefreshGuard = createLatestRequestGuard();
  const deferredSilentTimeline = new Set<string>();
  const isThreadOpen = (threadID: string): boolean =>
    callbacks.isThreadOpen ? callbacks.isThreadOpen(threadID) : state.selectedThreadId === threadID;

  const toastError = (title: string) => Toast.Show({ title, variant: "error" });
  const toastOk = (title: string) => Toast.Show({ title, variant: "success" });

  function reportRpcFailure(res: RpcErrorLike, fallbackMessage: string): void {
    if (isRpcPermissionRevoked(res)) {
      state.rpcBlocked = true;
      state.lastError = formatRpcBlockedMessage(res, I18n);
      signals.all();
      return;
    }
    toastError(formatRpcActionError(res, fallbackMessage));
  }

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

  function findThreadStatus(threadID: string): string | undefined {
    for (const snap of maps.snapshotsByProject.values()) {
      const match = snap.threads.find((t) => t.id === threadID);
      if (match) return match.status;
    }
    return undefined;
  }

  function loadThreadTimeline(threadID: string, silent = false): void {
    if (maps.timelineInFlight.has(threadID)) return;
    // A silent reload requested while a full refresh is in flight (the common
    // `refreshAll(); loadThreadTimeline(id, true)` pair) is absorbed by the
    // refresh, which reloads the deferred/selected timelines once at the end.
    if (silent && refreshGate.isInFlight()) {
      deferredSilentTimeline.add(threadID);
      return;
    }
    startTimelineLoad(threadID, silent);
  }

  function startTimelineLoad(threadID: string, silent: boolean): void {
    if (maps.timelineInFlight.has(threadID)) return;
    maps.timelineInFlight.add(threadID);
    const existing = maps.timelinesByThread.get(threadID) ?? emptyTimelineState();
    const streamingAtRequest = existing.streamingText ?? "";
    if (!silent) {
      maps.timelinesByThread.set(threadID, { ...existing, loading: true, error: null });
      if (isThreadOpen(threadID)) {
        state.timelineRevision += 1;
        signals.timeline();
      }
    }
    task.spawn(async () => {
      let changed = false;
      try {
        const res = await Server.RpcAsync<unknown>("projects", "getThreadTimeline", {
          threadID,
          limit: 30,
        });
        const current = maps.timelinesByThread.get(threadID) ?? emptyTimelineState();
        if (!res.ok) {
          if (isRpcPermissionRevoked(res)) {
            state.rpcBlocked = true;
            state.lastError = formatRpcBlockedMessage(res, I18n);
            signals.all();
          }
          const failed = {
            ...current,
            loading: false,
            loaded: true,
            error: res.error ?? res.text ?? `Error ${res.status}`,
            sessionMissing: res.status === 404 ? true : current.sessionMissing,
            updatedAt: Date.now(),
          };
          maps.timelinesByThread.set(threadID, failed);
          changed = timelineChanged(current, failed);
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
        const threadStatus = getString(threadObj, "status") ?? findThreadStatus(threadID);
        const isWorking = threadStatus !== undefined ? threadStatus === "working" : undefined;
        const parsedMessages = parseTimelineMessages(payload);
        const mergedStreamingText =
          isWorking === false
            ? ""
            : mergeStreamingAfterReload(
                streamingAtRequest,
                current.streamingText ?? "",
                parsedMessages,
              );
        const nextTimeline = {
          loading: false,
          loaded: true,
          error: null,
          sessionMissing: getBool(payload, "sessionMissing") ?? false,
          messages: parsedMessages,
          todos: parseTimelineTodos(payload),
          activeStep: parseActiveStep(payload),
          pendingPermissions: payloadPerms,
          pendingForms: payloadForms,
          model,
          updatedAt: Date.now(),
          streamingText: mergedStreamingText,
          ...(isWorking !== false && current.activeToolLabel !== undefined
            ? { activeToolLabel: current.activeToolLabel }
            : {}),
          ...(isWorking !== false && current.streamingStartedAt !== undefined
            ? { streamingStartedAt: current.streamingStartedAt }
            : {}),
        };
        maps.timelinesByThread.set(threadID, nextTimeline);
        changed = timelineChanged(current, nextTimeline, { ignoreStreaming: isWorking !== false });
        if (prevPermKey !== nextPermKey || prevFormKey !== nextFormKey) signals.panel();
      } catch (err) {
        const current = maps.timelinesByThread.get(threadID) ?? emptyTimelineState();
        const failed = {
          ...current,
          loading: false,
          loaded: true,
          error: String(err),
          updatedAt: Date.now(),
        };
        maps.timelinesByThread.set(threadID, failed);
        changed = timelineChanged(current, failed);
      } finally {
        maps.timelineInFlight.delete(threadID);
        callbacks.ensureLiveElapsedTicker();
        // Only the open thread gets its own signal, and only when the payload
        // really changed (identical silent polls are free).
        if (changed && isThreadOpen(threadID)) {
          state.timelineRevision += 1;
          signals.timeline();
        }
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
        if (!targetId || !isThreadOpen(targetId)) return;
        lastLiveTimelineFetchAt = Date.now();
        loadThreadTimeline(targetId, true);
      },
    );
  }

  function refreshAll(explicitSessionId?: string, retryAttempt = 0): void {
    const request = {
      ...(explicitSessionId !== undefined ? { sessionId: explicitSessionId } : {}),
      ...(retryAttempt > 0 ? { retryAttempt } : {}),
    };
    const token = refreshGate.begin(request);
    // Coalesced: a run is already in flight and will pick this request up.
    if (token === null) return;
    runRefresh({ token, request });
  }

  function runRefresh(run: RefreshRun): void {
    const token = run.token;
    const explicitSessionId = run.request.sessionId;
    const retryAttempt = run.request.retryAttempt ?? 0;
    state.loading = true;
    if (retryAttempt === 0) state.lastError = null;
    let scheduledTransientRetry = false;
    let scheduledRetryTask: TaskHandle | null = null;

    const handleFailure = (label: string, res: RpcErrorLike): boolean => {
      if (isRpcPermissionRevoked(res)) {
        state.rpcBlocked = true;
        state.lastError = formatRpcBlockedMessage(res, I18n);
        return true;
      }
      if (isTransientReloadFailure(res) && retryAttempt < 2) {
        scheduledTransientRetry = true;
        scheduledRetryTask = task.delay(0.45, () => {
          scheduledRetryTask = null;
          refreshAll(explicitSessionId, retryAttempt + 1);
        });
        return true;
      }
      state.lastError = t(I18n, "rpc.failed", { label, status: res.status, detail: res.error ?? res.text });
      return false;
    };

    task.spawn(async () => {
      try {
        const listRes = await Server.RpcAsync<unknown>("projects", "listProjects", {});
        if (!listRes.ok) {
          if (handleFailure("listProjects", listRes)) return;
        } else if (refreshGate.apply(token)) {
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
        if (!refreshGate.apply(token)) return;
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
      } catch (err) {
        state.lastError = String(err);
      } finally {
        state.loading = false;
        callbacks.ensureLiveElapsedTicker();
        // Only touch the signals whose data changed: sidebar summaries + panel.
        signals.sidebar();
        signals.panel();
        const nextRun = refreshGate.finish(token);
        if (nextRun) {
          if (scheduledRetryTask) {
            scheduledRetryTask.cancel();
            scheduledRetryTask = null;
          }
          runRefresh(nextRun);
        }
        if (scheduledTransientRetry) return;
        const deferred = Array.from(deferredSilentTimeline);
        deferredSilentTimeline.clear();
        if (state.selectedThreadId && !state.rpcBlocked) deferred.push(state.selectedThreadId);
        const seen = new Set<string>();
        for (const threadID of deferred) {
          if (seen.has(threadID) || state.rpcBlocked) continue;
          seen.add(threadID);
          startTimelineLoad(threadID, true);
        }
      }
    });
  }

  // Refreshes a single project snapshot without `listProjects` and without
  // touching dialogs/footer signals.
  function refreshProject(projectID: string): void {
    const requestToken = projectRefreshGuard.begin(projectID);
    task.spawn(async () => {
      const res = await Server.RpcAsync<unknown>("projects", "getProject", { projectID });
      if (!projectRefreshGuard.isLatest(projectID, requestToken)) return;
      if (!res.ok) return;
      const rawSnap = storeSnapshotFromJson(res.json);
      if (!rawSnap) return;
      callbacks.recomputeProjectSummary?.(rawSnap);
      signals.sidebar();
      signals.panel();
    });
  }

  function refreshBackgroundProject(projectID: string): void {
    refreshProject(projectID);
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
                    ? t(I18n, "rpc.usageNotExposed")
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
        toastError(res.error ?? t(I18n, "rpc.settingsLoadFailed"));
        return;
      }
      const rawSnap = storeSnapshotFromJson(res.json);
      if (rawSnap) callbacks.openProjectSettings(rawSnap);
      else toastError(t(I18n, "rpc.projectNotFound"));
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
    I18n,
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
    reportRpcFailure,
  };
  const threadActions = createThreadActions(actionContext);
  const settingsActions = createSettingsActions(actionContext);
  const suggestionActions = createSuggestionActions(actionContext);

  return {
    cancelPendingTimeline,
    loadThreadTimeline,
    scheduleLiveTimelineReload,
    refreshAll,
    refreshProject,
    refreshBackgroundProject,
    loadProjectUsage,
    openProjectSettingsBySummary,
    ...threadActions,
    ...settingsActions,
    ...suggestionActions,
  };
}
