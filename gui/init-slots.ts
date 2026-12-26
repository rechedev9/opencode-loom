import ui from "@opencode/ui";
import { renderArtifactPreview } from "./artifact-viewer";
import { TEXT_FAINT } from "./constants";
import { renderAutomationsTab, renderContextTab, type ContextViewCallbacks } from "./context-view";
import { renderMissionControlView } from "./mission-control";
import { getProp, isProjectSnapshot, unwrapRpc } from "./parsers-common";
import { renderConnectionBanner, type createRpcBridge, type GuiMaps, type GuiMutableState } from "./rpc-bridge";
import { resolveProjectColor, resolveProjectIcon } from "./sidebar";
import { renderThreadDetail } from "./thread-detail";
import { renderThreadsList } from "./thread-list";
import type {
  ListDensity,
  PanelTab,
  ProjectSnapshot,
  ProjectSummary,
  ProjectsApp,
  ThreadRecord,
  ThreadViewActions,
} from "./types";

export interface InitSlotsDeps {
  state: GuiMutableState;
  maps: GuiMaps;
  sidebarSignal: { Version(): number };
  panelSignal: { Version(): number };
  timelineSignal: { Version(): number };
  missionControlSignal: { Version(): number };
  Sessions: SessionsService;
  Server: ServerService;
  Layout: LayoutService;
  Menu: MenuService;
  Diff: DiffService;
  System: SystemService;
  Toast: ToastService;
  rpc: ReturnType<typeof createRpcBridge>;
  app: ProjectsApp;
  filterEditor: Editor;
  replyEditor: Editor;
  threadViewCallbacks: ThreadViewActions;
  contextViewCallbacks: ContextViewCallbacks;
  openNewProjectDialog: () => void;
  openNewThreadDialog: (projectID: string) => void;
  openProjectSettings: (snap: ProjectSnapshot) => void;
  openProject: (project: ProjectSummary) => void;
  openThreadInPanel: (thread: ThreadRecord) => void;
  setListDensity: (density: ListDensity) => void;
  clearArtifactPreview: () => void;
  storeSnapshot: (snapshot: ProjectSnapshot) => void;
  firePanel: () => void;
}

export function registerInitSlots(ctx: WindowContext, deps: InitSlotsDeps): void {
  const {
    state,
    maps,
    sidebarSignal,
    panelSignal,
    timelineSignal,
    missionControlSignal,
    Sessions,
    Server,
    Layout,
    Menu,
    Diff,
    System,
    Toast,
    rpc,
    app,
    filterEditor,
    replyEditor,
    threadViewCallbacks,
    contextViewCallbacks,
    openNewProjectDialog,
    openNewThreadDialog,
    openProjectSettings,
    openProject,
    openThreadInPanel,
    setListDensity,
    clearArtifactPreview,
    storeSnapshot,
    firePanel,
  } = deps;

  // Home screen pinned projects card grid
  ctx.AddSlot({
    id: "projects-home",
    at: "home.main",
    order: 5,
    render: (view) => {
      const sideVer = sidebarSignal.Version();
      const projects = state.projects.filter((p) => p.archived !== true);
      const pinnedProjects = projects.filter((p) => p.pinned);
      const visibleProjects = pinnedProjects.length > 0 ? pinnedProjects : projects;
      const heading = pinnedProjects.length > 0 ? "Proyectos fijados" : "Proyectos";
      const digest = visibleProjects
        .map(
          (p) =>
            `${p.id}:${p.name}:${p.icon ?? ""}:${p.color ?? ""}:${p.workingCount}:${p.waitingCount}:${p.paused ? 1 : 0}:${p.totalThreads}`,
        )
        .join(",");

      return view.Memo(
        "home-projects",
        `${sideVer}:${digest}`,
        () =>
          ui.col({ w: "full", maxW: 760, px: 16, py: 12, gap: 10 }, [
            ui.row({ w: "full", align: "center", justify: "between", gap: 8 }, [
              ui.row({ align: "center", gap: 6 }, [
                ui.icon("folder", { size: 13, color: "icon-weak" }),
                ui.text(heading, { size: 12, weight: "semibold", color: "text-muted" }),
              ]),
              ui.button({
                text: "+ Nuevo proyecto",
                size: "small",
                variant: "outline",
                onPress: view.Handler(openNewProjectDialog),
              }),
            ]),
            ...(visibleProjects.length === 0
              ? [
                  ui.frame(
                    {
                      direction: "row",
                      w: "full",
                      px: 14,
                      py: 12,
                      radius: 8,
                      fill: "surface-1",
                      border: "border-weak",
                      borderWidth: 1,
                      align: "center",
                      justify: "between",
                      gap: 10,
                    },
                    [
                      ui.col({ gap: 2, grow: 1, shrink: true, minW: 0 }, [
                        ui.text("Empieza creando un proyecto", {
                          size: 13,
                          weight: "medium",
                          color: "text-strong",
                        }),
                        ui.text(
                          "Coordina hilos en paralelo con memoria compartida, contexto y diffs.",
                          { size: 11, color: "text-weak", wrap: true },
                        ),
                      ]),
                      ui.button({
                        text: "Crear proyecto",
                        icon: "plus",
                        size: "small",
                        variant: "primary",
                        onPress: view.Handler(openNewProjectDialog),
                      }),
                    ],
                  ),
                ]
              : [
                  ui.row(
                    {
                      w: "full",
                      cols: visibleProjects.length === 1 ? 1 : 2,
                      gap: 8,
                      wrap: true,
                    },
                    visibleProjects.map((project) => {
                      const icon = resolveProjectIcon(project.icon);
                      const color = resolveProjectColor(project.color, project.name);
                      return ui.frame(
                        {
                          key: `home-project-${project.id}`,
                          direction: "col",
                          w: "full",
                          px: 12,
                          py: 10,
                          gap: 6,
                          radius: 8,
                          fill: "surface-1",
                          border: "border-weak",
                          borderWidth: 1,
                          hover: "surface-hover",
                          press: "surface-press",
                          cursor: "pointer",
                          help: project.directory || project.name,
                          onPress: view.Handler(() => openProject(project)),
                        },
                        [
                          ui.row({ w: "full", align: "center", justify: "between", gap: 8 }, [
                            ui.row({ align: "center", gap: 7, grow: 1, shrink: true, minW: 0 }, [
                              ui.icon(icon, { size: 14, color, shrink: false }),
                              ui.text(project.name, {
                                size: 13,
                                weight: "medium",
                                color: "text-strong",
                                noWrap: true,
                                truncate: true,
                                grow: 1,
                                shrink: true,
                                minW: 0,
                              }),
                            ]),
                            ui.row({ align: "center", gap: 5, shrink: false }, [
                              ...(project.workingCount > 0
                                ? [
                                    ui.row({ align: "center", gap: 3 }, [
                                      ui.loader({ size: 10 }),
                                      ui.text(String(project.workingCount), {
                                        size: 11,
                                        color: "text-muted",
                                        tabular: true,
                                      }),
                                    ]),
                                  ]
                                : []),
                              ...(project.waitingCount > 0
                                ? [
                                    ui.badge({
                                      text: `${project.waitingCount} esperando`,
                                      variant: "warning",
                                    }),
                                  ]
                                : []),
                              ...(project.workingCount === 0 && project.waitingCount === 0
                                ? [
                                    ui.text(
                                      project.paused ? "pausado" : `${project.totalThreads} hilos`,
                                      TEXT_FAINT,
                                    ),
                                  ]
                                : []),
                            ]),
                          ]),
                          ...(project.goal
                            ? [
                                ui.text(project.goal, {
                                  size: 11,
                                  color: "text-weak",
                                  noWrap: true,
                                  truncate: true,
                                }),
                              ]
                            : []),
                        ],
                      );
                    }),
                  ),
                ]),
          ]),
      );
    },
  });

  // Mission Control panel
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
      const totalWaiting = state.missionControlOverview
        ? state.missionControlOverview.totalWaiting
        : state.projects.reduce(
            (acc, p) =>
              acc + (p.archived === true || p.notifications === "off" ? 0 : Math.max(0, p.waitingCount)),
            0,
          );
      return totalWaiting > 0 ? `Mission Control (${totalWaiting})` : "Mission Control";
    },
    onFocus: () => rpc.loadWorkspaceOverview(state.missionControlOverview !== null),
    render: (view, props) => {
      const mcVer = missionControlSignal.Version();
      const sideVer = sidebarSignal.Version();
      const routedId = Sessions.Routed()?.id ?? props.sessionId;
      const activeProjectId = routedId ? (maps.snapshotsBySession.get(routedId)?.project.id ?? null) : null;
      if (!state.missionControlOverview && !state.missionControlLoading && !state.missionControlError) {
        rpc.loadWorkspaceOverview(false, true);
      }
      return view.Memo(
        "mission-control-panel",
        `${mcVer}:${sideVer}:${state.missionControlRevision}:${state.missionControlLoading}:${state.missionControlError ?? ""}:${activeProjectId ?? ""}`,
        () =>
          renderMissionControlView(
            view,
            {
              overview: state.missionControlOverview,
              loading: state.missionControlLoading,
              error: state.missionControlError,
              activeProjectID: activeProjectId,
            },
            {
              onRefresh: () => rpc.loadWorkspaceOverview(false),
              onNewProject: openNewProjectDialog,
              onOpenAttentionThread: (projectID, thread) => {
                if (maps.snapshotsByProject.has(projectID)) { openThreadInPanel(thread); return; }
                task.spawn(async () => {
                  const res = await Server.RpcAsync<unknown>("projects", "getProject", { projectID });
                  if (res.ok) {
                    const rawSnap = getProp(unwrapRpc(res.json), "snapshot");
                    if (isProjectSnapshot(rawSnap)) {
                      storeSnapshot(rawSnap);
                      openThreadInPanel(thread);
                      return;
                    }
                  }
                  Toast.Show({ title: "No se pudo abrir el hilo seleccionado", variant: "error" });
                });
              },
              onOpenProject: openProject,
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
      const snap = maps.snapshotsBySession.get(sessionId);
      if (!snap) return "Hilos";
      const notificationsMuted = snap.project.notifications === "off" || snap.project.archived === true;
      const waiting = notificationsMuted
        ? 0
        : snap.threads.filter((t) => t.status === "waiting_on_you").length;
      const working = snap.threads.filter((t) => t.status === "working").length;
      if (waiting > 0) return `Hilos (${waiting})`;
      if (working > 0) return `Hilos · ${working}`;
      return "Hilos";
    },
    render: (view, props) => {
      const panelVer = panelSignal.Version();
      const sideVer = sidebarSignal.Version();
      if (props.sessionId && props.sessionId !== state.lastLoadedSessionId && !state.loading) {
        rpc.refreshAll(props.sessionId);
      }
      const snap = maps.snapshotsBySession.get(props.sessionId);
      const activeSelectedId = snap ? (maps.selectedThreadByProject.get(snap.project.id) ?? null) : null;
      const selectedThread = snap && activeSelectedId ? (snap.threads.find((t) => t.id === activeSelectedId) ?? null) : null;
      const isPreviewOpen = Boolean(
        state.artifactPreview && snap && (!state.artifactPreviewProjectId || state.artifactPreviewProjectId === snap.project.id),
      );
      const isThreadDetailOpen = Boolean(selectedThread && !isPreviewOpen);
      const timelineVer = isThreadDetailOpen ? timelineSignal.Version() : 0;
      const workingTick = isThreadDetailOpen && selectedThread?.status === "working" ? state.liveElapsedTick : 0;
      const filterText = filterEditor.Text();
      const autoState = snap && state.activeTab === "automations" ? maps.automationsByProject.get(snap.project.id) : undefined;
      const autoKey = autoState
        ? `${autoState.loading}:${autoState.loaded}:${autoState.disabled}:${autoState.items.length}:${autoState.error ?? ""}`
        : "";
      const previewKey = state.artifactPreview
        ? `${state.artifactPreviewRevision}:${state.artifactPreview.artifact.id}:${state.artifactPreview.loading}:${state.artifactPreview.missing}:${state.artifactPreview.error ?? ""}`
        : "none";
      const bannerOpts = {
        rpcBlocked: state.rpcBlocked,
        lastError: state.lastError,
        onOpenSettings: () => Layout.OpenSettings(),
        onRetry: () => { state.rpcBlocked = false; rpc.refreshAll(props.sessionId); },
      };

      return view.Memo(
        "overview-panel",
        `${props.sessionId}:${snap?.project.id ?? ""}:${state.activeTab}:${state.threadSubTab}:${activeSelectedId ?? ""}:${state.listDensity}:${state.threadFilterMode}:${state.threadSortMode}:${previewKey}:${filterEditor.Version()}:${isThreadDetailOpen ? replyEditor.Version() : 0}:${panelVer}:${sideVer}:${timelineVer}:${isThreadDetailOpen ? state.timelineRevision : 0}:${state.modelsCatalogVersion}:${isThreadDetailOpen ? state.diffRevision : 0}:${isThreadDetailOpen ? Diff.Mode() : ""}:${workingTick}:${state.projects.length}:${state.loading}:${state.sendingReply}:${state.cleaningMode ?? ""}:${state.settingModelThreadId ?? ""}:${state.deletingThreadId ?? ""}:${state.removingContextId ?? ""}:${state.deletingAutomationId ?? ""}:${state.memoryBusyKey ?? ""}:${autoKey}:${maps.pendingPermissionBusy.size}:${state.rpcBlocked}:${state.lastError ?? ""}`,
        () => {
          if (!snap) {
            return ui.col({ w: "full", h: "full", fill: "bg-base" }, [
              ui.col({ w: "full", shrink: false }, [
                ui.row({ w: "full", px: 12, py: 8, align: "center", justify: "between" }, [
                  ui.text("Proyectos", { size: 13, weight: "semibold", color: "text-strong" }),
                  ui.iconButton({
                    icon: "refresh", size: "small", variant: "ghost", label: "Refrescar",
                    help: "Refrescar lista de proyectos", disabled: state.loading,
                    onPress: view.Handler(() => rpc.refreshAll(props.sessionId)),
                  }),
                ]),
                ui.divider(),
              ]),
              ui.col({ w: "full", grow: 1, shrink: true, minH: 0, scrollY: true, pad: 12, gap: 10 }, [
                renderConnectionBanner(view, bannerOpts),
                ui.text(
                  state.projects.length > 0 ? "Selecciona un proyecto o crea uno nuevo:" : "Esta sesión no pertenece a un proyecto todavía.",
                  { size: 12, color: "text-weak", wrap: true },
                ),
                ...state.projects.map((project) =>
                  ui.row(
                    {
                      key: project.id, w: "full", px: 8, py: 7, radius: 6,
                      align: "center", justify: "between", gap: 8,
                      hover: "surface-hover", cursor: "pointer",
                      onPress: view.Handler(() => openProject(project)),
                    },
                    [
                      ui.row({ align: "center", gap: 7, grow: 1, shrink: true, minW: 0 }, [
                        ui.icon("folder", { size: 13, color: "icon-weak" }),
                        ui.text(project.name, { size: 12, weight: "medium", color: "text-strong", noWrap: true, truncate: true }),
                      ]),
                      ui.text(`${project.totalThreads} hilos`, TEXT_FAINT),
                    ],
                  ),
                ),
                ui.box({ pt: 4 }, [
                  ui.button({ text: "Nuevo proyecto", icon: "plus", variant: "outline", size: "small", onPress: view.Handler(openNewProjectDialog) }),
                ]),
              ]),
            ]);
          }

          if (state.artifactPreview && (!state.artifactPreviewProjectId || state.artifactPreviewProjectId === snap.project.id)) {
            const currentPreview = state.artifactPreview;
            return renderArtifactPreview(view, currentPreview, {
              onBack: () => { clearArtifactPreview(); state.artifactPreviewRevision += 1; firePanel(); },
              onCopy: (content) => { System.CopyText(content); Toast.Show({ title: "Contenido copiado al portapapeles", variant: "success" }); },
              onOpenFile: (art) => {
                if (art.path) {
                  rpc.handleOpenContextTarget(art.path, "file", snap.project.directory, state.artifactPreviewSessionId || props.sessionId);
                } else if (currentPreview.content) {
                  System.CopyText(currentPreview.content);
                  Toast.Show({ title: "Contenido copiado al portapapeles", variant: "success" });
                }
              },
            });
          }

          if (selectedThread) {
            return renderThreadDetail(view, app, snap, selectedThread, props.sessionId, threadViewCallbacks);
          }

          const idleCount = snap.threads.filter((t) => t.status === "idle").length;
          const resolvedCount = snap.threads.filter((t) => t.status === "resolved").length;
          const activeCount = snap.threads.filter((t) => t.status !== "resolved").length;
          const threadsLabel = activeCount > 0 ? `Hilos (${activeCount})` : `Hilos (${snap.threads.length})`;

          return ui.col({ w: "full", h: "full", fill: "bg-base" }, [
            ui.col({ w: "full", shrink: false }, [
              ui.row({ w: "full", px: 10, pt: 4, pb: 0, align: "center", justify: "between", gap: 4 }, [
                ui.tabs({
                  value: state.activeTab,
                  variant: "underline",
                  size: "small",
                  items: [
                    { id: "threads", label: threadsLabel },
                    { id: "context", label: "Contexto" },
                    { id: "automations", label: "Programadas" },
                  ],
                  onChange: view.Handler((ev) => {
                    const nextTab: PanelTab = ev.value === "context" ? "context" : ev.value === "automations" ? "automations" : "threads";
                    state.activeTab = nextTab;
                    if (nextTab === "automations") rpc.loadAutomations(snap.project.id);
                    firePanel();
                  }),
                }),
                ui.row({ align: "center", gap: 1, pb: 4, shrink: false }, [
                  ui.iconButton({
                    icon: "plus", size: "small", variant: "ghost", label: "Nuevo hilo", help: "Lanzar nuevo hilo manual",
                    onPress: view.Handler(() => openNewThreadDialog(snap.project.id)),
                  }),
                  ui.iconButton({
                    icon: "refresh", size: "small", variant: "ghost", label: "Refrescar", help: "Refrescar proyecto", disabled: state.loading,
                    onPress: view.Handler(() => {
                      rpc.refreshAll(props.sessionId);
                      if (state.activeTab === "automations") rpc.loadAutomations(snap.project.id, true);
                    }),
                  }),
                  ui.iconButton({
                    icon: "settings-gear", size: "small", variant: "ghost", label: "Ajustes", help: "Ajustes del proyecto",
                    onPress: view.Handler(() => openProjectSettings(snap)),
                  }),
                  ui.iconButton({
                    key: "panel-more-menu", icon: "outline-dots", size: "small", variant: "ghost",
                    label: "Más acciones", help: "Acciones del proyecto", menuTrigger: true,
                    onPress: view.Handler(async () => {
                      const picked = await Menu.OpenAsync({
                        anchorKey: "panel-more-menu", side: "bottom", align: "end", label: "Acciones del proyecto",
                        items: [
                          { id: "new-thread", title: "Nuevo hilo manual", icon: "plus" },
                          { id: "settings", title: "Ajustes del proyecto", icon: "settings-gear" },
                          { id: "refresh", title: "Refrescar", icon: "refresh" },
                          { id: "toggle-density", title: state.listDensity === "compact" ? "Densidad: Cómoda" : "Densidad: Compacta", icon: "bullet-list" },
                          { kind: "separator" },
                          { id: "cleanup-idle", title: idleCount > 0 ? `Limpiar inactivos (${idleCount})` : "Limpiar inactivos", icon: "archive", enabled: idleCount > 0 && state.cleaningMode === null },
                          { id: "delete-resolved", title: resolvedCount > 0 ? `Borrar resueltos (${resolvedCount})` : "Borrar resueltos", icon: "trash", danger: true, enabled: resolvedCount > 0 && state.cleaningMode === null },
                        ],
                      });
                      if (picked === "new-thread") openNewThreadDialog(snap.project.id);
                      else if (picked === "settings") openProjectSettings(snap);
                      else if (picked === "refresh") rpc.refreshAll(props.sessionId);
                      else if (picked === "toggle-density") setListDensity(state.listDensity === "compact" ? "comfortable" : "compact");
                      else if (picked === "cleanup-idle") rpc.handleCleanupIdle(snap.project.id, props.sessionId);
                      else if (picked === "delete-resolved") rpc.handleDeleteResolved(snap.project.id, resolvedCount, props.sessionId);
                    }),
                  }),
                ]),
              ]),
              ui.divider(),
              ...(state.activeTab === "threads"
                ? [
                    ui.box({ w: "full", px: 10, pt: 8, pb: 4 }, [
                      ui.field({ key: "filter-threads", editor: filterEditor, placeholder: "Buscar hilos...", icon: "magnifying-glass", clearable: filterText.length > 0 }),
                    ]),
                  ]
                : []),
            ]),
            ui.col(
              { key: `panel-scroll-${state.activeTab}`, w: "full", grow: 1, shrink: true, minH: 0, scrollY: true, px: 10, py: 8, gap: 10 },
              [
                renderConnectionBanner(view, bannerOpts),
                ...(state.activeTab === "threads"
                  ? renderThreadsList(view, app, snap, filterText, props.sessionId, threadViewCallbacks)
                  : state.activeTab === "context"
                    ? renderContextTab(view, app, snap, props.sessionId, contextViewCallbacks)
                    : renderAutomationsTab(view, app, snap)),
              ],
            ),
          ]);
        },
      );
    },
  });

}
