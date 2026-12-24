import ui from "@opencode/ui";
import {
  deriveContextLabel,
  emptyAutomationsState,
  emptyProjectUsageState,
  emptyTimelineState,
  extractPendingForms,
  extractPendingPermissions,
  formatModelRef,
  formatShortModelName,
  getArray,
  getBool,
  getNumber,
  getProp,
  getString,
  isProjectSnapshot,
  isProjectSummaryList,
  mergePendingForms,
  mergePermissions,
  parseActiveStep,
  parseAutomationsPayload,
  parseModelTiers,
  parseProjectUsagePayload,
  parseTimelineMessages,
  parseTimelineTodos,
  parseWorkspaceOverview,
  resolveTargetPath,
  unwrapRpc,
} from "./helpers";
import type { ProjectTemplateId } from "./templates";
import type {
  ArtifactPreviewState,
  ArtifactRecord,
  AutomationsState,
  ContextItem,
  ContextItemAddKind,
  ListDensity,
  ModelTier,
  PanelTab,
  ProjectSnapshot,
  ProjectSummary,
  ProjectUsageState,
  ThreadFilterMode,
  ThreadRecord,
  ThreadSortMode,
  ThreadStatus,
  ThreadTimelineState,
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
  settingsAutoFixCi: boolean;
  settingsAutoEscalateTier: boolean;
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
  const { Server, Sessions, Dialog, Toast, Menu, Links, Models, Workspace, System } = deps.services;
  const { editors, state, maps, signals, callbacks } = deps;
  const LIVE_TIMELINE_THROTTLE_MS = 500;
  let lastLiveTimelineFetchAt = 0;
  let pendingLiveTimelineTask: TaskHandle | null = null;
  let pendingLiveTimelineThreadId: string | null = null;
  const pendingFormBusy = new Set<string>();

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

  function handleCreateManualThread(): void {
    if (state.spawningThread || !state.newThreadProjectId) return;
    const title = editors.newThreadTitleEditor.Text().trim();
    const prompt = editors.newThreadPromptEditor.Text().trim();
    if (!title || !prompt) return;
    const projectID = state.newThreadProjectId;
    const tier = state.newThreadTier;
    const isolate = state.newThreadIsolate;

    state.spawningThread = true;
    signals.changed();
    task.spawn(async () => {
      try {
        let res = await Server.RpcAsync<unknown>("projects", "spawnThread", {
          projectID,
          title,
          prompt,
          tier,
          isolate,
        });
        if (!res.ok && res.status === 400) {
          const snap = maps.snapshotsByProject.get(projectID);
          const tiers = snap ? parseModelTiers(snap.project.modelTiers) : {};
          const fallbackModel = tier === "fast" ? tiers.fast : tier === "heavy" ? tiers.heavy : tiers.standard;
          res = await Server.RpcAsync<unknown>("projects", "spawnThread", {
            projectID,
            title,
            prompt,
            isolate,
            ...(fallbackModel ? { model: fallbackModel } : {}),
          });
        }
        if (!res.ok) {
          toastError(res.error ?? "No se pudo lanzar el hilo");
          return;
        }
        const createdThreadId = getString(getProp(unwrapRpc(res.json), "thread"), "id");
        Dialog.Close();
        toastOk(`Hilo "${title}" iniciado`);
        if (createdThreadId) {
          maps.selectedThreadByProject.set(projectID, createdThreadId);
          state.selectedThreadId = createdThreadId;
          state.activeTab = "threads";
          state.threadSubTab = "chat";
        }
        refreshAll(maps.snapshotsByProject.get(projectID)?.project.coordinatorSessionID ?? Sessions.Routed()?.id);
      } finally {
        state.spawningThread = false;
        signals.changed();
      }
    });
  }

  function handleAddContextItem(): void {
    if (state.addingContextItem || !state.contextProjectId) return;
    const target = editors.contextTargetEditor.Text().trim();
    if (!target) return;
    const label = editors.contextLabelEditor.Text().trim() || deriveContextLabel(target);
    const projectID = state.contextProjectId;
    const kind = state.contextKind;
    state.addingContextItem = true;
    signals.changed();
    task.spawn(async () => {
      try {
        const res = await Server.RpcAsync<unknown>("projects", "addContextItem", { projectID, kind, target, label });
        if (!res.ok) {
          toastError(res.error ?? "No se pudo añadir el elemento de contexto");
          return;
        }
        storeSnapshotFromJson(res.json);
        Dialog.Close();
        toastOk("Contexto actualizado");
        refreshAll(Sessions.Routed()?.id);
      } finally {
        state.addingContextItem = false;
        signals.changed();
      }
    });
  }

  function handleRemoveContextItem(projectID: string, itemId: string, sessionId: string): void {
    if (state.removingContextId === itemId) return;
    state.removingContextId = itemId;
    signals.panel();
    task.spawn(async () => {
      try {
        const res = await Server.RpcAsync<unknown>("projects", "removeContextItem", { projectID, itemID: itemId });
        if (!res.ok) {
          toastError(res.error ?? "No se pudo quitar el elemento de contexto");
          return;
        }
        storeSnapshotFromJson(res.json);
        toastOk("Elemento eliminado del contexto");
        refreshAll(sessionId);
      } finally {
        state.removingContextId = null;
        signals.panel();
      }
    });
  }

  function handleOpenContextTarget(target: string, kind: ContextItem["kind"], baseDir: string, sessionId: string): void {
    const trimmed = target.trim();
    if (!trimmed) return;
    if (kind === "url" || trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
      Links.Open({ href: trimmed, base: baseDir, sessionId });
      return;
    }
    const absPath = resolveTargetPath(trimmed, baseDir);
    if (kind === "folder" || kind === "repo") {
      if (!System.OpenPath(absPath)) System.Reveal(absPath);
      return;
    }
    const rel = baseDir ? Workspace.Relative(absPath, baseDir) : null;
    if (rel !== null) {
      Workspace.OpenFile(sessionId, rel, { preview: true });
      return;
    }
    if (!System.OpenPath(absPath)) Links.Open({ href: trimmed, base: baseDir, sessionId });
  }

  function loadAutomations(projectID: string, force = false): void {
    const current = maps.automationsByProject.get(projectID) ?? emptyAutomationsState();
    if (current.loading || (current.loaded && !force)) return;
    maps.automationsByProject.set(projectID, { ...current, loading: true, error: null });
    signals.panel();
    task.spawn(async () => {
      try {
        const res = await Server.RpcAsync<unknown>("projects", "listAutomations", { projectID });
        if (!res.ok) {
          const errText = (res.error ?? res.text ?? "").toLowerCase();
          const looksDisabled =
            res.status === 404 || res.status === 403 || res.status === 501 ||
            errText.includes("disabled") || errText.includes("desactivad");
          maps.automationsByProject.set(projectID, {
            loading: false,
            loaded: true,
            disabled: looksDisabled,
            disabledReason: looksDisabled
              ? res.error || "Las tareas programadas están desactivadas en el servidor."
              : null,
            error: looksDisabled ? null : res.error ?? `Error ${res.status}`,
            items: [],
          });
          return;
        }
        const parsed = parseAutomationsPayload(unwrapRpc(res.json));
        maps.automationsByProject.set(projectID, {
          loading: false,
          loaded: true,
          disabled: parsed.disabled,
          disabledReason: parsed.disabledReason,
          error: null,
          items: parsed.items,
        });
      } catch (err) {
        maps.automationsByProject.set(projectID, {
          loading: false,
          loaded: true,
          disabled: false,
          disabledReason: null,
          error: String(err),
          items: [],
        });
      } finally {
        signals.panel();
      }
    });
  }

  function handleCreateAutomation(): void {
    if (state.creatingAutomation || !state.automationProjectId) return;
    const name = editors.automationNameEditor.Text().trim();
    const rawSchedule = editors.automationScheduleEditor.Text().trim();
    const prompt = editors.automationPromptEditor.Text().trim();
    if (!name || !rawSchedule || !prompt) return;
    const projectID = state.automationProjectId;
    const kind = state.automationTriggerKind;
    const schedule =
      kind === "every" && !/^every\s+/i.test(rawSchedule)
        ? `every ${rawSchedule}`
        : kind === "at" && !/^at\s+/i.test(rawSchedule)
          ? `at ${rawSchedule}`
          : rawSchedule;

    state.creatingAutomation = true;
    signals.changed();
    task.spawn(async () => {
      try {
        const res = await Server.RpcAsync<unknown>("projects", "createAutomation", { projectID, name, prompt, schedule });
        if (!res.ok) {
          toastError(res.error ?? "No se pudo crear la automatización");
          return;
        }
        Dialog.Close();
        toastOk(`Automatización "${name}" programada`);
        loadAutomations(projectID, true);
      } finally {
        state.creatingAutomation = false;
        signals.changed();
      }
    });
  }

  function handleDeleteAutomation(projectID: string, automationId: string): void {
    if (state.deletingAutomationId === automationId) return;
    task.spawn(async () => {
      const confirmed = await Dialog.ConfirmAsync({
        title: "Eliminar tarea programada",
        body: "¿Seguro que quieres eliminar esta automatización?",
        confirmLabel: "Eliminar",
        cancelLabel: "Cancelar",
        destructive: true,
      });
      if (!confirmed) return;
      state.deletingAutomationId = automationId;
      signals.panel();
      try {
        const res = await Server.RpcAsync<unknown>("projects", "deleteAutomation", {
          projectID,
          automationID: automationId,
        });
        if (!res.ok) {
          toastError(res.error ?? "No se pudo eliminar la automatización");
          return;
        }
        toastOk("Automatización eliminada");
        loadAutomations(projectID, true);
      } finally {
        state.deletingAutomationId = null;
        signals.panel();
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
        toastError(res.error ?? "No se pudo actualizar el proyecto");
        return;
      }
      storeSnapshotFromJson(res.json);
      toastOk(nextPinned ? "Proyecto fijado" : "Proyecto desfijado");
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
        toastError(res.error ?? "No se pudo cambiar el estado del proyecto");
        return;
      }
      storeSnapshotFromJson(res.json);
      toastOk(nextPaused ? "Proyecto pausado" : "Proyecto reanudado");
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
      const res = await Server.RpcAsync<unknown>("projects", "deleteProject", { projectID: project.id });
      if (!res.ok) {
        toastError(res.error ?? "No se pudo eliminar el proyecto");
        return;
      }
      const deletedSnap = maps.snapshotsByProject.get(project.id);
      if (deletedSnap) {
        maps.snapshotsBySession.delete(deletedSnap.project.coordinatorSessionID);
        for (const t of deletedSnap.threads) {
          maps.snapshotsBySession.delete(t.sessionID);
          maps.timelinesByThread.delete(t.id);
          maps.lastKnownThreadStatuses.delete(t.id);
          callbacks.releaseThreadDiff(t.sessionID);
          if (state.selectedThreadId === t.id) state.selectedThreadId = null;
        }
      }
      maps.initializedProjects.delete(project.id);
      maps.snapshotsByProject.delete(project.id);
      maps.selectedThreadByProject.delete(project.id);
      maps.automationsByProject.delete(project.id);
      maps.usageByProject.delete(project.id);
      state.projects = state.projects.filter((item) => item.id !== project.id);
      callbacks.updateAppBadge();
      callbacks.ensureLiveElapsedTicker();
      signals.all();
      toastOk(`Proyecto "${project.name}" eliminado`);
      refreshAll();
    });
  }

  function handleDeleteThread(thread: ThreadRecord, sessionId: string): void {
    if (state.deletingThreadId === thread.id) return;
    task.spawn(async () => {
      const snap = maps.snapshotsByProject.get(thread.projectID);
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
      state.deletingThreadId = thread.id;
      signals.panel();
      try {
        if (thread.status === "working") {
          await Server.RpcAsync<unknown>("projects", "stopThread", { threadID: thread.id });
        }
        const resolveRes = await Server.RpcAsync<unknown>("projects", "setThreadStatus", {
          threadID: thread.id,
          status: "resolved",
          subtitle: canDeleteIndividually ? "Eliminado" : "Resuelto",
        });
        if (!resolveRes.ok) {
          toastError(resolveRes.error ?? "No se pudo actualizar el estado del hilo");
          return;
        }
        if (maps.selectedThreadByProject.get(thread.projectID) === thread.id) {
          maps.selectedThreadByProject.delete(thread.projectID);
        }
        if (state.selectedThreadId === thread.id) state.selectedThreadId = null;
        if (!canDeleteIndividually) {
          toastOk("Hilo marcado como resuelto");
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
          toastError(res.error ?? "No se pudo borrar el hilo");
          return;
        }
        maps.timelinesByThread.delete(thread.id);
        maps.lastKnownThreadStatuses.delete(thread.id);
        callbacks.releaseThreadDiff(thread.sessionID);
        toastOk("Hilo eliminado");
        refreshAll(sessionId);
      } finally {
        state.deletingThreadId = null;
        callbacks.ensureLiveElapsedTicker();
        signals.all();
      }
    });
  }

  function handleSetThreadModel(thread: ThreadRecord, model: string, sessionId: string): void {
    if (state.settingModelThreadId === thread.id) return;
    state.settingModelThreadId = thread.id;
    signals.panel();
    task.spawn(async () => {
      try {
        const res = await Server.RpcAsync<unknown>("projects", "setThreadModel", { threadID: thread.id, model });
        if (!res.ok) {
          toastError(res.error ?? "No se pudo cambiar el modelo del hilo");
          return;
        }
        const cached = maps.timelinesByThread.get(thread.id);
        if (cached) {
          maps.timelinesByThread.set(thread.id, { ...cached, model });
          state.timelineRevision += 1;
        }
        applyThreadFromJson(thread.id, res.json);
        toastOk(
          model
            ? `Modelo actualizado: ${formatShortModelName(model, Models.List())}`
            : "Modelo restablecido al predeterminado",
        );
        refreshAll(sessionId);
        loadThreadTimeline(thread.id, true);
      } finally {
        state.settingModelThreadId = null;
        signals.panel();
        signals.timeline();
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
        const existing = byProvider.get(entry.providerId);
        if (existing) existing.entries.push(entry);
        else byProvider.set(entry.providerId, { label: entry.providerName || entry.providerId, entries: [entry] });
      }
      const providerGroups = Array.from(byProvider.entries()).sort((a, b) => {
        const aSel = normalizedCurrent.startsWith(`${a[0]}/`) ? 0 : 1;
        const bSel = normalizedCurrent.startsWith(`${b[0]}/`) ? 0 : 1;
        return aSel !== bSel ? aSel - bSel : a[1].label.localeCompare(b[1].label);
      });
      const items: MenuEntry[] = [
        {
          id: "__default__",
          title: "Predeterminado del proyecto",
          detail: projectDefaultModel ? formatShortModelName(projectDefaultModel, catalog) : undefined,
          checked: !formatModelRef(thread.model) && !currentModelRef,
        },
      ];
      if (providerGroups.length > 0) {
        items.push({ kind: "separator" });
        const useSubmenus = catalog.length > 18 && providerGroups.length > 1;
        for (const [, group] of providerGroups) {
          const sorted = [...group.entries].sort((a, b) => (a.name || a.modelId).localeCompare(b.name || b.modelId));
          const mapEntry = (entry: ModelEntry): MenuEntry => {
            const ref = `${entry.providerId}/${entry.modelId}`;
            return { id: ref, title: entry.name || entry.modelId, detail: entry.free ? "gratis" : undefined, checked: normalizedCurrent === ref };
          };
          if (useSubmenus) {
            items.push({
              id: `provider:${group.label}`,
              title: group.label,
              detail: String(sorted.length),
              checked: sorted.some((e) => `${e.providerId}/${e.modelId}` === normalizedCurrent),
              children: sorted.map(mapEntry),
            });
          } else {
            items.push({ kind: "group", title: group.label });
            for (const entry of sorted) items.push(mapEntry(entry));
          }
        }
      }
      items.push({ kind: "separator" }, { id: "__custom__", title: "Escribir modelo manualmente...", icon: "edit" });

      const picked = await Menu.OpenAsync({
        anchorKey,
        side: "top",
        align: "end",
        minWidth: 240,
        label: "Modelo del hilo",
        items,
      });
      if (!picked || picked.startsWith("provider:")) return;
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
        const trimmed = entered?.trim();
        if (trimmed) handleSetThreadModel(thread, trimmed, sessionId);
        return;
      }
      handleSetThreadModel(thread, picked, sessionId);
    });
  }

  function handleReplyPermission(
    threadID: string,
    requestID: string,
    decision: "once" | "reject",
    sessionId?: string,
  ): void {
    if (maps.pendingPermissionBusy.has(requestID)) return;
    maps.pendingPermissionBusy.add(requestID);
    signals.panel();
    signals.timeline();
    task.spawn(async () => {
      try {
        const res = await Server.RpcAsync<unknown>("projects", "replyPermission", { threadID, requestID, decision });
        if (!res.ok) {
          toastError(res.error ?? "No se pudo responder al permiso");
          return;
        }
        const cached = maps.timelinesByThread.get(threadID);
        if (cached) {
          maps.timelinesByThread.set(threadID, {
            ...cached,
            pendingPermissions: cached.pendingPermissions.filter((item) => item.requestID !== requestID),
          });
          state.timelineRevision += 1;
        }
        toastOk(decision === "once" ? "Permiso aprobado" : "Permiso denegado");
        refreshAll(sessionId);
        if (state.selectedThreadId === threadID) loadThreadTimeline(threadID, true);
      } finally {
        maps.pendingPermissionBusy.delete(requestID);
        signals.panel();
        signals.timeline();
      }
    });
  }

  function handleReplyForm(
    threadID: string,
    formID: string,
    answer: Record<string, unknown>,
    sessionId?: string,
  ): void {
    if (pendingFormBusy.has(formID)) return;
    pendingFormBusy.add(formID);
    signals.panel();
    signals.timeline();
    task.spawn(async () => {
      try {
        const res = await Server.RpcAsync<unknown>("projects", "replyForm", {
          threadID,
          formID,
          answer,
        });
        if (!res.ok) {
          toastError(res.error ?? "No se pudo enviar la respuesta al formulario");
          return;
        }
        const cached = maps.timelinesByThread.get(threadID);
        if (cached && cached.pendingForms) {
          maps.timelinesByThread.set(threadID, {
            ...cached,
            pendingForms: cached.pendingForms.filter((item) => item.formID !== formID),
          });
          state.timelineRevision += 1;
        }
        toastOk("Respuesta enviada");
        refreshAll(sessionId);
        if (state.selectedThreadId === threadID) loadThreadTimeline(threadID, true);
      } finally {
        pendingFormBusy.delete(formID);
        signals.panel();
        signals.timeline();
      }
    });
  }

  function handleCleanupIdle(projectID: string, sessionId?: string): void {
    if (state.cleaningMode !== null) return;
    state.cleaningMode = "idle";
    signals.panel();
    task.spawn(async () => {
      try {
        const res = await Server.RpcAsync<unknown>("projects", "cleanupThreads", {
          projectID,
          statuses: ["idle"],
          mode: "resolve",
        });
        if (!res.ok) {
          toastError(res.error ?? "No se pudieron archivar los hilos inactivos");
          return;
        }
        const affected = getNumber(unwrapRpc(res.json), "affected");
        toastOk(
          affected !== undefined
            ? `${affected} ${affected === 1 ? "hilo inactivo archivado" : "hilos inactivos archivados"}`
            : "Hilos inactivos archivados",
        );
        refreshAll(sessionId);
      } finally {
        state.cleaningMode = null;
        signals.all();
      }
    });
  }

  function handleDeleteResolved(projectID: string, resolvedCount: number, sessionId?: string): void {
    if (state.cleaningMode !== null) return;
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
      state.cleaningMode = "resolved";
      signals.panel();
      try {
        const res = await Server.RpcAsync<unknown>("projects", "cleanupThreads", {
          projectID,
          statuses: ["resolved"],
          mode: "delete",
          removeSessions: true,
        });
        if (!res.ok) {
          toastError(res.error ?? "No se pudieron borrar los hilos resueltos");
          return;
        }
        const affected = getNumber(unwrapRpc(res.json), "affected");
        toastOk(
          affected !== undefined
            ? `${affected} ${affected === 1 ? "hilo resuelto eliminado" : "hilos resueltos eliminados"}`
            : "Hilos resueltos eliminados",
        );
        refreshAll(sessionId);
      } finally {
        state.cleaningMode = null;
        signals.all();
      }
    });
  }

  function submitThreadReply(thread: ThreadRecord, sessionId: string): void {
    const message = editors.replyEditor.Text().trim();
    if (!message || state.sendingReply) return;
    state.sendingReply = true;
    signals.panel();
    signals.timeline();
    task.spawn(async () => {
      try {
        const res = await Server.RpcAsync<unknown>("projects", "sendToThread", { threadID: thread.id, message });
        if (!res.ok) {
          toastError(res.error ?? "No se pudo enviar el mensaje al hilo");
          return;
        }
        editors.replyEditor.SetText("");
        applyThreadFromJson(thread.id, res.json);
        const cached = maps.timelinesByThread.get(thread.id);
        if (cached && (cached.sessionMissing || cached.error)) {
          maps.timelinesByThread.set(thread.id, { ...cached, sessionMissing: false, error: null });
          state.timelineRevision += 1;
        }
        refreshAll(sessionId);
        loadThreadTimeline(thread.id, true);
      } finally {
        state.sendingReply = false;
        signals.panel();
        signals.timeline();
      }
    });
  }

  function handleSaveProjectSettings(snap: ProjectSnapshot): void {
    const name = editors.settingsNameEditor.Text().trim();
    if (!name) {
      toastError("El nombre del proyecto no puede estar vacío");
      return;
    }
    if (state.savingSettings) return;
    const rawMax = editors.settingsMaxConcurrentEditor.Text().trim();
    const parsedMax = rawMax === "" ? 0 : Number(rawMax);
    if (!Number.isFinite(parsedMax) || parsedMax < 0) {
      toastError("Máx. hilos simultáneos debe ser un número mayor o igual a 0");
      return;
    }

    const projectID = snap.project.id;
    const goal = editors.settingsGoalEditor.Text().trim();
    const instructions = editors.settingsInstructionsEditor.Text().trim();
    const pinned = state.settingsPinned;
    const paused = state.settingsPaused;
    const coordinatorModel = editors.settingsCoordinatorModelEditor.Text().trim();
    const threadModel = editors.settingsThreadModelEditor.Text().trim();
    const modelTiers = {
      fast: editors.settingsTierFastEditor.Text().trim(),
      standard: editors.settingsTierStandardEditor.Text().trim(),
      heavy: editors.settingsTierHeavyEditor.Text().trim(),
    };
    const allowCrossProjectMessaging = state.settingsCrossProject;
    const maxConcurrentThreads = Math.floor(parsedMax);
    const verifyCommand = editors.settingsVerifyCommandEditor.Text().trim();
    const autoFixCi = state.settingsAutoFixCi;
    const autoEscalateTier = state.settingsAutoEscalateTier;
    const icon = state.settingsIcon.trim();
    const color = state.settingsColor.trim();

    state.savingSettings = true;
    signals.changed();
    task.spawn(async () => {
      try {
        const updateWithAppearance: Record<string, unknown> = {
          projectID, name, goal, instructions, pinned, paused, coordinatorModel, threadModel,
          modelTiers, allowCrossProjectMessaging, maxConcurrentThreads, verifyCommand, autoFixCi, autoEscalateTier,
          ...(icon ? { icon } : {}),
          ...(color ? { color } : {}),
        };
        let res = await Server.RpcAsync<unknown>("projects", "updateProject", updateWithAppearance);
        if (!res.ok && res.status === 400) {
          res = await Server.RpcAsync<unknown>("projects", "updateProject", {
            projectID, name, goal, instructions, pinned, paused, coordinatorModel, threadModel,
            modelTiers, allowCrossProjectMessaging, maxConcurrentThreads, verifyCommand, autoFixCi, autoEscalateTier,
          });
        }
        if (!res.ok && res.status === 400) {
          res = await Server.RpcAsync<unknown>("projects", "updateProject", {
            projectID, name, goal, instructions, pinned, paused, coordinatorModel, threadModel,
            modelTiers, allowCrossProjectMessaging, maxConcurrentThreads,
          });
        }
        if (!res.ok && res.status === 400) {
          res = await Server.RpcAsync<unknown>("projects", "updateProject", {
            projectID, name, goal, instructions, pinned, paused, coordinatorModel, threadModel,
          });
        }
        if (!res.ok && res.status === 400) {
          res = await Server.RpcAsync<unknown>("projects", "updateProject", {
            projectID, name, goal, instructions, pinned, paused,
          });
        }
        if (res.ok && storeSnapshotFromJson(res.json)) {
          toastOk("Ajustes del proyecto guardados");
          Dialog.Close();
          refreshAll(Sessions.Routed()?.id);
        } else {
          toastError(res.error ?? "No se pudieron guardar los ajustes");
        }
      } finally {
        state.savingSettings = false;
        signals.all();
      }
    });
  }

  function handleWriteMemory(projectID: string): void {
    const key = editors.memoryKeyEditor.Text().trim();
    const content = editors.memoryContentEditor.Text().trim();
    if (!key || !content || state.addingMemory) return;
    state.addingMemory = true;
    signals.changed();
    task.spawn(async () => {
      try {
        const res = await Server.RpcAsync<unknown>("projects", "writeMemory", { projectID, key, content });
        if (res.ok && storeSnapshotFromJson(res.json)) {
          editors.memoryKeyEditor.SetText("");
          editors.memoryContentEditor.SetText("");
          toastOk(`Memoria "${key}" guardada`);
        } else {
          toastError(res.error ?? "No se pudo guardar la memoria");
        }
      } finally {
        state.addingMemory = false;
        signals.all();
      }
    });
  }

  function handleDeleteMemory(projectID: string, key: string): void {
    if (state.memoryBusyKey === key) return;
    state.memoryBusyKey = key;
    signals.changed();
    signals.panel();
    task.spawn(async () => {
      try {
        const res = await Server.RpcAsync<unknown>("projects", "deleteMemory", { projectID, key });
        if (res.ok && storeSnapshotFromJson(res.json)) {
          toastOk(`Memoria "${key}" eliminada`);
        } else {
          toastError(res.error ?? "No se pudo borrar la entrada de memoria");
        }
      } finally {
        state.memoryBusyKey = null;
        signals.all();
      }
    });
  }

  function handleRefreshPrStatus(projectID: string, threadID: string, sessionId: string): void {
    task.spawn(async () => {
      const res = await Server.RpcAsync<unknown>("projects", "refreshPrStatus", { projectID, threadID });
      if (!res.ok) {
        toastError(res.error ?? "No se pudo actualizar el estado del PR");
        return;
      }
      const payload = unwrapRpc(res.json);
      const rawThreads = getArray(payload, "threads") ?? [];
      let matchedThread: unknown = getProp(payload, "thread");
      for (const item of rawThreads) {
        const itemId = getString(item, "id");
        if (itemId) callbacks.applyThreadSnapshotUpdate(itemId, item);
        if (itemId === threadID) matchedThread = item;
      }
      if (matchedThread && !getArray(payload, "threads")) {
        callbacks.applyThreadSnapshotUpdate(threadID, matchedThread);
      }
      const prInfo = getProp(matchedThread, "prInfo");
      const prState = getString(prInfo, "state") ?? getString(payload, "prStatus");
      const checkStatus = getString(prInfo, "checkStatus");
      const prNumber = getNumber(matchedThread, "prNumber") ?? getNumber(payload, "prNumber");
      const updatedCount = getNumber(payload, "updated") ?? 0;
      const statusLabel = prState
        ? `PR${prNumber ? ` #${prNumber}` : ""}: ${prState}${checkStatus ? ` · ${checkStatus}` : ""}`
        : prNumber
          ? `PR #${prNumber} comprobado`
          : updatedCount > 0
            ? `${updatedCount} ${updatedCount === 1 ? "PR actualizado" : "PRs actualizados"}`
            : "Estado del PR actualizado";
      toastOk(statusLabel);
      signals.all();
      refreshAll(sessionId || Sessions.Routed()?.id);
    });
  }

  function loadWorkspaceOverview(silent = false, suppressInitialSignal = false): void {
    if (state.missionControlLoading) {
      state.missionControlPendingRefresh = true;
      if (!silent) state.missionControlPendingSilent = false;
      return;
    }
    state.missionControlLoading = true;
    state.missionControlPendingRefresh = false;
    state.missionControlPendingSilent = true;
    if (!silent) state.missionControlError = null;
    state.missionControlRevision += 1;
    if (!suppressInitialSignal) signals.missionControl();
    task.spawn(async () => {
      try {
        const res = await Server.RpcAsync<unknown>("projects", "getWorkspaceOverview", {});
        if (!res.ok) {
          state.missionControlError = res.error ?? `Error ${res.status} al cargar Mission Control`;
        } else {
          state.missionControlOverview = parseWorkspaceOverview(unwrapRpc(res.json));
          state.missionControlError = null;
        }
      } catch (err) {
        state.missionControlError = String(err);
      } finally {
        state.missionControlLoading = false;
        state.missionControlRevision += 1;
        signals.missionControl();
        if (state.missionControlPendingRefresh) {
          const nextSilent = state.missionControlPendingSilent;
          state.missionControlPendingRefresh = false;
          state.missionControlPendingSilent = true;
          loadWorkspaceOverview(nextSilent);
        }
      }
    });
  }

  function openArtifactPreview(artifact: ArtifactRecord, projectID: string, sessionId: string): void {
    state.artifactPreviewProjectId = projectID;
    state.artifactPreviewSessionId = sessionId;
    state.artifactPreview = { artifact, content: "", truncated: false, missing: false, loading: true, error: null };
    state.artifactPreviewRevision += 1;
    signals.panel();
    task.spawn(async () => {
      try {
        const res = await Server.RpcAsync<unknown>("projects", "readArtifactContent", {
          projectID,
          artifactID: artifact.id,
        });
        if (!state.artifactPreview || state.artifactPreview.artifact.id !== artifact.id) return;
        if (!res.ok) {
          state.artifactPreview = {
            artifact,
            content: "",
            truncated: false,
            missing: res.status === 404,
            loading: false,
            error: res.status === 404 ? null : (res.error ?? `Error ${res.status}`),
          };
        } else {
          const payload = unwrapRpc(res.json);
          state.artifactPreview = {
            artifact,
            content: getString(payload, "content") ?? "",
            truncated: getBool(payload, "truncated") ?? false,
            missing: getBool(payload, "missing") ?? false,
            loading: false,
            error: null,
          };
        }
      } catch (err) {
        if (!state.artifactPreview || state.artifactPreview.artifact.id !== artifact.id) return;
        state.artifactPreview = { artifact, content: "", truncated: false, missing: false, loading: false, error: String(err) };
      } finally {
        state.artifactPreviewRevision += 1;
        signals.panel();
      }
    });
  }

  function handleExportHandoff(projectID: string): void {
    task.spawn(async () => {
      const res = await Server.RpcAsync<unknown>("projects", "exportProjectHandoff", { projectID });
      if (!res.ok) {
        toastError(res.error ?? "No se pudo exportar HANDOFF.md");
        return;
      }
      const payload = unwrapRpc(res.json);
      const markdown = getString(payload, "markdown") ?? "";
      const suggestedFilename = getString(payload, "suggestedFilename") ?? "HANDOFF.md";
      System.CopyText(markdown);
      toastOk(`${suggestedFilename} copiado al portapapeles`);
      state.artifactPreviewProjectId = projectID;
      state.artifactPreviewSessionId = Sessions.Routed()?.id ?? null;
      state.artifactPreview = {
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
      state.artifactPreviewRevision += 1;
      signals.panel();
    });
  }

  function handleSnoozeThread(threadID: string, durationMinutes: number, sessionId?: string): void {
    task.spawn(async () => {
      const res = await Server.RpcAsync<unknown>("projects", "snoozeThread", { threadID, durationMinutes });
      if (!res.ok) {
        toastError(res.error ?? "No se pudo posponer el hilo");
        return;
      }
      applyThreadFromJson(threadID, res.json);
      toastOk(
        durationMinutes >= 60
          ? `Hilo pospuesto ${Math.round(durationMinutes / 60)}h`
          : `Hilo pospuesto ${durationMinutes} min`,
      );
      refreshAll(sessionId ?? Sessions.Routed()?.id);
    });
  }

  function handleUnsnoozeThread(threadID: string, sessionId?: string): void {
    task.spawn(async () => {
      const res = await Server.RpcAsync<unknown>("projects", "unsnoozeThread", { threadID });
      if (!res.ok) {
        toastError(res.error ?? "No se pudo despertar el hilo");
        return;
      }
      applyThreadFromJson(threadID, res.json);
      toastOk("Hilo reactivado");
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
        toastError(res.error ?? "No se pudo resolver la colisión");
        return;
      }
      toastOk(
        action === "wait"
          ? "Hilo en cola esperando al hermano"
          : action === "isolate"
            ? "Colisión marcada para aislar en worktree"
            : "Aviso de colisión ignorado",
      );
      refreshAll(Sessions.Routed()?.id);
    });
  }

  return {
    cancelPendingTimeline,
    loadThreadTimeline,
    scheduleLiveTimelineReload,
    refreshAll,
    refreshBackgroundProject,
    loadProjectUsage,
    openProjectSettingsBySummary,
    handleCreateManualThread,
    handleAddContextItem,
    handleRemoveContextItem,
    handleOpenContextTarget,
    loadAutomations,
    handleCreateAutomation,
    handleDeleteAutomation,
    handleToggleProjectPin,
    handleToggleProjectPause,
    handleDeleteProject,
    handleDeleteThread,
    handleSetThreadModel,
    openThreadModelPicker,
    handleReplyPermission,
    handleReplyForm,
    handleCleanupIdle,
    handleDeleteResolved,
    submitThreadReply,
    handleSaveProjectSettings,
    handleWriteMemory,
    handleDeleteMemory,
    handleRefreshPrStatus,
    loadWorkspaceOverview,
    openArtifactPreview,
    handleExportHandoff,
    handleSnoozeThread,
    handleUnsnoozeThread,
    handleResolveCollision,
  };
}
