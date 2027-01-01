import ui from "@opencode/ui";
import { renderArtifactPreview } from "./artifact-viewer";
import { TEXT_FAINT } from "./constants";
import { renderAutomationsTab, renderContextTab, type ContextViewCallbacks } from "./context-view";
import {
  automationsDigest,
  automationsTabKey,
  contextTabKey,
  listProjectDigest,
  missionControlKey,
  overviewShellKey,
  panelHeaderKey,
  threadFilterKey,
  threadListRegionKey,
  threadsDigest,
  timelinePendingDigest,
} from "./memo-keys";
import { renderMissionControlView } from "./mission-control";
import { getProp, isProjectSnapshot, unwrapRpc } from "./parsers-common";
import { t, localeId } from "./i18n";
import { renderConnectionBanner, type createRpcBridge, type GuiMaps, type GuiMutableState } from "./rpc-bridge";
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
  I18n: I18nService;
  state: GuiMutableState;
  maps: GuiMaps;
  sidebarSignal: { Version(): number };
  panelSignal: { Version(): number };
  timelineSignal: { Version(): number };
  streamingSignal: { Version(): number };
  liveSignal: { Version(): number };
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
    I18n,
    state,
    maps,
    sidebarSignal,
    panelSignal,
    timelineSignal,
    streamingSignal,
    liveSignal,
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

  // Mission Control panel
  ctx.AddPanel({
    id: "mission-control",
    title: t(I18n, "panels.missionControl"),
    description: t(I18n, "panels.missionControlDesc"),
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
      return totalWaiting > 0 ? t(I18n, "panels.missionControl") + ` (${totalWaiting})` : t(I18n, "panels.missionControl");
    },
    onFocus: () => rpc.loadWorkspaceOverview(state.missionControlOverview !== null),
    render: (view, props) => {
      const mcVer = missionControlSignal.Version();
      void sidebarSignal.Version();
      const routedId = Sessions.Routed()?.id ?? props.sessionId;
      const activeProjectId = routedId ? (maps.snapshotsBySession.get(routedId)?.project.id ?? null) : null;
      if (!state.missionControlOverview && !state.missionControlLoading && !state.missionControlError) {
        rpc.loadWorkspaceOverview(false, true);
      }
      return view.Memo(
        "mission-control-panel",
        missionControlKey({
          mcVersion: mcVer,
          revision: state.missionControlRevision,
          loading: state.missionControlLoading,
          error: state.missionControlError ?? "",
          activeProjectId: activeProjectId ?? "",
          locale: localeId(I18n),
        }),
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
                  Toast.Show({ title: t(I18n, "panels.couldNotOpenThread"), variant: "error" });
                });
              },
              onOpenProject: openProject,
            },
            I18n,
          ),
      );
    },
  });

  // Right panel: Hilos | Contexto | Programadas + Embedded Thread Detail (Chat | Cambios)
  ctx.AddPanel({
    id: "overview",
    title: t(I18n, "panels.threads"),
    description: t(I18n, "panels.threadsDesc"),
    icon: "folder",
    first: true,
    width: 390,
    enabled: true,
    tabTitle: (sessionId) => {
      void panelSignal.Version();
      void sidebarSignal.Version();
      const snap = maps.snapshotsBySession.get(sessionId);
      if (!snap) return t(I18n, "panels.threads");
      const notificationsMuted = snap.project.notifications === "off" || snap.project.archived === true;
      const waiting = notificationsMuted
        ? 0
        : snap.threads.filter((t) => t.status === "waiting_on_you").length;
      const working = snap.threads.filter((t) => t.status === "working").length;
      if (waiting > 0) return t(I18n, "panels.threadsHeader", { count: waiting });
      if (working > 0) return t(I18n, "panels.workingHeader", { count: working });
      return t(I18n, "panels.threads");
    },
    render: (view, props) => {
      const panelVer = panelSignal.Version();
      const sideVer = sidebarSignal.Version();
      const timelineVer = timelineSignal.Version();
      const streamingVer = streamingSignal.Version();
      const liveVer = liveSignal.Version();
      const filterVer = filterEditor.Version();
      const replyVer = replyEditor.Version();
      if (props.sessionId && props.sessionId !== state.lastLoadedSessionId && !state.loading) {
        rpc.refreshAll(props.sessionId);
      }
      const snap = maps.snapshotsBySession.get(props.sessionId);
      const activeSelectedId = snap ? (maps.selectedThreadByProject.get(snap.project.id) ?? null) : null;
      const selectedThread = snap && activeSelectedId ? (snap.threads.find((t) => t.id === activeSelectedId) ?? null) : null;
      const filterText = filterEditor.Text();
      const autoState = snap && state.activeTab === "automations" ? maps.automationsByProject.get(snap.project.id) : undefined;
      const autoKey = autoState ? automationsDigest(autoState) : "";
      const previewKey = state.artifactPreview
        ? `${state.artifactPreviewRevision}:${state.artifactPreview.artifact.id}:${state.artifactPreview.loading}:${state.artifactPreview.missing}:${state.artifactPreview.error ?? ""}`
        : "none";
      const bannerOpts = {
        I18n,
        rpcBlocked: state.rpcBlocked,
        lastError: state.lastError,
        onOpenSettings: () => Layout.OpenSettings(),
        onRetry: () => { state.rpcBlocked = false; rpc.refreshAll(props.sessionId); },
      };

      return view.Memo(
        "overview-panel",
        overviewShellKey({
          sessionId: props.sessionId,
          projectId: snap?.project.id ?? "",
          activeTab: state.activeTab,
          threadSubTab: state.threadSubTab,
          selectedThreadId: activeSelectedId ?? "",
          previewKey,
          panelVersion: panelVer,
          sidebarVersion: sideVer,
          timelineVersion: timelineVer,
          streamingVersion: streamingVer,
          liveVersion: liveVer,
          modelsCatalogVersion: state.modelsCatalogVersion,
          diffRevision: state.diffRevision,
          diffMode: Diff.Mode(),
          filterEditorVersion: filterVer,
          replyEditorVersion: replyVer,
          loading: state.loading,
          sendingReply: state.sendingReply,
          cleaningMode: state.cleaningMode ?? "",
          settingModelThreadId: state.settingModelThreadId ?? "",
          deletingThreadId: state.deletingThreadId ?? "",
          removingContextId: state.removingContextId ?? "",
          deletingAutomationId: state.deletingAutomationId ?? "",
          memoryBusyKey: state.memoryBusyKey ?? "",
          autoKey,
          pendingPermissionBusy: maps.pendingPermissionBusy.size,
          rpcBlocked: state.rpcBlocked,
          lastError: state.lastError ?? "",
          projectsCount: state.projects.length,
          locale: localeId(I18n),
        }),
        () => {
          if (!snap) {
            return ui.col({ w: "full", h: "full", fill: "bg-base" }, [
              ui.col({ w: "full", shrink: false }, [
                ui.row({ w: "full", px: 12, py: 8, align: "center", justify: "between" }, [
                  ui.text(t(I18n, "panels.projects"), { size: 13, weight: "semibold", color: "text-strong" }),
                  ui.iconButton({
                    icon: "refresh", size: "small", variant: "ghost", label: t(I18n, "panels.refresh"),
                    help: t(I18n, "panels.refreshProjectsHelp"), disabled: state.loading,
                    onPress: view.Handler(() => rpc.refreshAll(props.sessionId)),
                  }),
                ]),
                ui.divider(),
              ]),
              ui.col({ w: "full", grow: 1, shrink: true, minH: 0, scrollY: true, pad: 12, gap: 10 }, [
                renderConnectionBanner(view, bannerOpts),
                ui.text(
                  state.projects.length > 0 ? t(I18n, "panels.selectProject") : t(I18n, "panels.noProjectSession"),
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
                      ui.text(t(I18n, "panels.threadsCount", { count: project.totalThreads }), TEXT_FAINT),
                    ],
                  ),
                ),
                ui.box({ pt: 4 }, [
                  ui.button({ text: t(I18n, "panels.newProject"), icon: "plus", variant: "outline", size: "small", onPress: view.Handler(openNewProjectDialog) }),
                ]),
              ]),
            ]);
          }

          if (state.artifactPreview && (!state.artifactPreviewProjectId || state.artifactPreviewProjectId === snap.project.id)) {
            const currentPreview = state.artifactPreview;
            return renderArtifactPreview(view, currentPreview, {
              onBack: () => { clearArtifactPreview(); state.artifactPreviewRevision += 1; firePanel(); },
              onCopy: (content) => { System.CopyText(content); Toast.Show({ title: t(I18n, "panels.copiedClipboard"), variant: "success" }); },
              onOpenFile: (art) => {
                if (art.path) {
                  rpc.handleOpenContextTarget(art.path, "file", snap.project.directory, state.artifactPreviewSessionId || props.sessionId);
                } else if (currentPreview.content) {
                  System.CopyText(currentPreview.content);
                  Toast.Show({ title: t(I18n, "panels.copiedClipboard"), variant: "success" });
                }
              },
            }, I18n);
          }

          if (selectedThread) {
            return renderThreadDetail(view, app, snap, selectedThread, props.sessionId, threadViewCallbacks);
          }

          let idleCount = 0;
          let resolvedCount = 0;
          let activeCount = 0;
          for (const thread of snap.threads) {
            if (thread.status === "idle") idleCount += 1;
            if (thread.status === "resolved") resolvedCount += 1;
            else activeCount += 1;
          }
          const threadsLabel = t(I18n, "panels.threadsHeader", { count: activeCount > 0 ? activeCount : snap.threads.length });
          const projectId = snap.project.id;
          const currentSnap = (): ProjectSnapshot => maps.snapshotsByProject.get(projectId) ?? snap;
          const activeTab = state.activeTab;
          const openGroupsDigest = Object.keys(app.openGroups)
            .map((key) => `${key}:${app.openGroups[key] ? 1 : 0}`)
            .join(",");

          return ui.col({ w: "full", h: "full", fill: "bg-base" }, [
            view.Memo(
              `panel-header-${projectId}`,
              panelHeaderKey({
                projectId,
                sessionId: props.sessionId,
                activeTab,
                threadsLabel,
                idleCount,
                resolvedCount,
                loading: state.loading,
                cleaningMode: state.cleaningMode ?? "",
                listDensity: state.listDensity,
                locale: localeId(I18n),
              }),
              () =>
                ui.col({ w: "full", shrink: false }, [
                  ui.row({ w: "full", px: 10, pt: 4, pb: 0, align: "center", justify: "between", gap: 4 }, [
                    ui.tabs({
                      value: activeTab,
                      variant: "underline",
                      size: "small",
                      items: [
                        { id: "threads", label: threadsLabel },
                        { id: "context", label: t(I18n, "panels.tabContext") },
                        { id: "automations", label: t(I18n, "panels.tabAutomations") },
                      ],
                      onChange: view.Handler((ev) => {
                        const nextTab: PanelTab = ev.value === "context" ? "context" : ev.value === "automations" ? "automations" : "threads";
                        state.activeTab = nextTab;
                        if (nextTab === "automations") rpc.loadAutomations(projectId);
                        firePanel();
                      }),
                    }),
                    ui.row({ align: "center", gap: 1, pb: 4, shrink: false }, [
                      ui.iconButton({
                        icon: "plus", size: "small", variant: "ghost", label: t(I18n, "panels.newThread"), help: t(I18n, "panels.newThreadHelp"),
                        onPress: view.Handler(() => openNewThreadDialog(projectId)),
                      }),
                      ui.iconButton({
                        icon: "refresh", size: "small", variant: "ghost", label: t(I18n, "panels.refresh"), help: t(I18n, "panels.refreshProjectHelp"), disabled: state.loading,
                        onPress: view.Handler(() => {
                          rpc.refreshAll(props.sessionId);
                          if (state.activeTab === "automations") rpc.loadAutomations(projectId, true);
                        }),
                      }),
                      ui.iconButton({
                        icon: "settings-gear", size: "small", variant: "ghost", label: t(I18n, "panels.settings"), help: t(I18n, "panels.settingsHelp"),
                        onPress: view.Handler(() => openProjectSettings(currentSnap())),
                      }),
                      ui.iconButton({
                        key: "panel-more-menu", icon: "outline-dots", size: "small", variant: "ghost",
                        label: t(I18n, "panels.moreActions"), help: t(I18n, "panels.projectActions"), menuTrigger: true,
                        onPress: view.Handler(async () => {
                          const picked = await Menu.OpenAsync({
                            anchorKey: "panel-more-menu", side: "bottom", align: "end", label: t(I18n, "panels.projectActions"),
                            items: [
                              { id: "new-thread", title: t(I18n, "panels.menuNewThread"), icon: "plus" },
                              { id: "settings", title: t(I18n, "panels.menuSettings"), icon: "settings-gear" },
                              { id: "refresh", title: t(I18n, "panels.refresh"), icon: "refresh" },
                              { id: "toggle-density", title: state.listDensity === "compact" ? t(I18n, "panels.densityComfortable") : t(I18n, "panels.densityCompact"), icon: "bullet-list" },
                              { kind: "separator" },
                              { id: "cleanup-idle", title: idleCount > 0 ? t(I18n, "panels.cleanupIdle", { count: idleCount }) : t(I18n, "panels.cleanupIdlePlain"), icon: "archive", enabled: idleCount > 0 && state.cleaningMode === null },
                              { id: "delete-resolved", title: resolvedCount > 0 ? t(I18n, "panels.deleteResolved", { count: resolvedCount }) : t(I18n, "panels.deleteResolvedPlain"), icon: "trash", danger: true, enabled: resolvedCount > 0 && state.cleaningMode === null },
                            ],
                          });
                          if (picked === "new-thread") openNewThreadDialog(projectId);
                          else if (picked === "settings") openProjectSettings(currentSnap());
                          else if (picked === "refresh") rpc.refreshAll(props.sessionId);
                          else if (picked === "toggle-density") setListDensity(state.listDensity === "compact" ? "comfortable" : "compact");
                          else if (picked === "cleanup-idle") rpc.handleCleanupIdle(projectId, props.sessionId);
                          else if (picked === "delete-resolved") rpc.handleDeleteResolved(projectId, resolvedCount, props.sessionId);
                        }),
                      }),
                    ]),
                  ]),
                  ui.divider(),
                ]),
            ),
            ...(activeTab === "threads"
              ? [
                  view.Memo(
                    `thread-filter-${projectId}`,
                    threadFilterKey({ projectId, clearable: filterText.length > 0, locale: localeId(I18n) }),
                    () => ui.box({ w: "full", px: 10, pt: 8, pb: 4 }, [
                      ui.field({ key: "filter-threads", editor: filterEditor, placeholder: t(I18n, "panels.searchThreadsPlaceholder"), icon: "magnifying-glass", clearable: filterText.length > 0 }),
                    ]),
                  ),
                ]
              : []),
            ui.col(
              { key: `panel-scroll-${activeTab}`, w: "full", grow: 1, shrink: true, minH: 0, scrollY: true, px: 10, py: 8, gap: 10 },
              [
                renderConnectionBanner(view, bannerOpts),
                ...(activeTab === "threads"
                  ? [
                      view.Memo(
                        `thread-list-${projectId}`,
                        threadListRegionKey({
                          projectId,
                          sessionId: props.sessionId,
                          threadsDigest: threadsDigest(snap.threads),
                          timelinePendingDigest: timelinePendingDigest(snap.threads, maps.timelinesByThread),
                          projectDigest: listProjectDigest(snap.project),
                          filterText,
                          filterMode: state.threadFilterMode,
                          sortMode: state.threadSortMode,
                          density: state.listDensity,
                          cleaningMode: state.cleaningMode ?? "",
                          pendingPermissionBusy: maps.pendingPermissionBusy.size,
                          openGroupsDigest,
                          localUiRevision: state.localUiRevision ?? 0,
                          locale: localeId(I18n),
                        }),
                        () =>
                          ui.col(
                            { w: "full", gap: 10 },
                            renderThreadsList(view, app, snap, filterText, props.sessionId, threadViewCallbacks),
                          ),
                      ),
                    ]
                  : activeTab === "context"
                    ? [
                        view.Memo(
                          `context-tab-${projectId}`,
                          contextTabKey({
                            projectId,
                            sessionId: props.sessionId,
                            projectDigest: listProjectDigest(snap.project),
                            removingContextId: state.removingContextId ?? "",
                            memoryBusyKey: state.memoryBusyKey ?? "",
                            modelsCatalogVersion: state.modelsCatalogVersion,
                            localUiRevision: state.localUiRevision ?? 0,
                            locale: localeId(I18n),
                          }),
                          () => ui.col({ w: "full", gap: 10 }, renderContextTab(view, app, snap, props.sessionId, contextViewCallbacks)),
                        ),
                      ]
                    : [
                        view.Memo(
                          `automations-tab-${projectId}`,
                          automationsTabKey({
                            projectId,
                            autoKey,
                            deletingAutomationId: state.deletingAutomationId ?? "",
                            localUiRevision: state.localUiRevision ?? 0,
                            locale: localeId(I18n),
                          }),
                          () => ui.col({ w: "full", gap: 10 }, renderAutomationsTab(view, app, snap)),
                        ),
                      ]),
              ],
            ),
          ]);
        },
      );
    },
  });
}
