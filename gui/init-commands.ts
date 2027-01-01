import { getProp, isProjectSnapshot, unwrapRpc } from "./parsers-common";
import { t, addLocalized } from "./i18n";
import type { createRpcBridge, GuiMaps, GuiMutableState } from "./rpc-bridge";
import type { ListDensity, ProjectSnapshot, ThreadRecord } from "./types";

export interface InitCommandsDeps {
  I18n: I18nService;
  Layout: LayoutService;
  Toast: ToastService;
  Sessions: SessionsService;
  Server: ServerService;
  state: GuiMutableState;
  maps: GuiMaps;
  filterEditor: Editor;
  rpc: ReturnType<typeof createRpcBridge>;
  setListDensity: (density: ListDensity) => void;
  openNewProjectDialog: () => void;
  openProjectSettings: (snap: ProjectSnapshot) => void;
  openNewThreadDialog: (projectID: string) => void;
  openThreadInPanel: (thread: ThreadRecord) => void;
  getOpenThreadForActiveProject: () => ThreadRecord | null;
  focusReplyEditorDeferred: () => void;
  ensureLiveElapsedTicker: () => void;
  clearArtifactPreview: () => void;
  firePanel: () => void;
  storeSnapshot: (snapshot: ProjectSnapshot) => void;
}

export function registerInitCommands(ctx: WindowContext, deps: InitCommandsDeps): void {
  const {
    I18n,
    Layout,
    Toast,
    Sessions,
    Server,
    state,
    maps,
    filterEditor,
    rpc,
    setListDensity,
    openNewProjectDialog,
    openProjectSettings,
    openNewThreadDialog,
    openThreadInPanel,
    getOpenThreadForActiveProject,
    focusReplyEditorDeferred,
    ensureLiveElapsedTicker,
    clearArtifactPreview,
    firePanel,
    storeSnapshot,
  } = deps;

  // Commands
  addLocalized(I18n.Changed, () => ctx.AddCommand({ id: "new", title: t(I18n, "commands.newProject"), slash: { name: "new-project" }, run: openNewProjectDialog }));
  addLocalized(I18n.Changed, () => ctx.AddCommand({
    id: "overview",
    title: t(I18n, "commands.openThreadsPanel"),
    bind: "mod+shift+p",
    run: () => { Layout.TogglePanel("overview"); rpc.refreshAll(); },
  }));
  addLocalized(I18n.Changed, () => ctx.AddCommand({
    id: "mission-control",
    title: t(I18n, "commands.openMissionControl"),
    bind: "mod+shift+m",
    run: () => { Layout.TogglePanel("mission-control"); rpc.loadWorkspaceOverview(false); },
  }));
  addLocalized(I18n.Changed, () => ctx.AddCommand({
    id: "settings",
    title: t(I18n, "commands.projectSettings"),
    run: () => {
      const routedId = Sessions.Routed()?.id;
      const snap = routedId ? maps.snapshotsBySession.get(routedId) : undefined;
      if (!snap) { Toast.Show({ title: t(I18n, "commands.settingsNeedProject") }); return; }
      openProjectSettings(snap);
    },
  }));
  addLocalized(I18n.Changed, () => ctx.AddCommand({
    id: "new-thread",
    title: t(I18n, "commands.newThread"),
    run: () => {
      const routedId = Sessions.Routed()?.id;
      const snap = routedId ? maps.snapshotsBySession.get(routedId) : undefined;
      if (!snap) { Toast.Show({ title: t(I18n, "commands.newThreadNeedProject") }); return; }
      openNewThreadDialog(snap.project.id);
    },
  }));
  addLocalized(I18n.Changed, () => ctx.AddCommand({
    id: "next-waiting",
    title: t(I18n, "commands.nextWaiting"),
    bind: "mod+alt+w",
    editable: true,
    run: () => {
      const routedId = Sessions.Routed()?.id;
      const activeSnap = routedId ? maps.snapshotsBySession.get(routedId) : undefined;
      const waitingThreads: ThreadRecord[] = [];
      const seen = new Set<string>();
      const pushWaiting = (snap: ProjectSnapshot): void => {
        for (const thread of snap.threads) {
          if (thread.status === "waiting_on_you" && !seen.has(thread.id)) {
            seen.add(thread.id);
            waitingThreads.push(thread);
          }
        }
      };
      if (activeSnap) pushWaiting(activeSnap);
      for (const snap of maps.snapshotsByProject.values()) {
        if (!activeSnap || snap.project.id !== activeSnap.project.id) pushWaiting(snap);
      }
      if (waitingThreads.length > 0) {
        const currentOpen = getOpenThreadForActiveProject();
        const currentIdx = currentOpen ? waitingThreads.findIndex((t) => t.id === currentOpen.id) : -1;
        const target = waitingThreads[currentIdx >= 0 ? (currentIdx + 1) % waitingThreads.length : 0];
        if (target) { openThreadInPanel(target); focusReplyEditorDeferred(); return; }
      }
      const projectWithWaiting = state.projects.find((p) => p.waitingCount > 0);
      if (!projectWithWaiting) { Toast.Show({ title: t(I18n, "commands.noWaitingThreads") }); return; }
      task.spawn(async () => {
        const res = await Server.RpcAsync<unknown>("projects", "getProject", { projectID: projectWithWaiting.id });
        if (res.ok) {
          const rawSnap = getProp(unwrapRpc(res.json), "snapshot");
          if (isProjectSnapshot(rawSnap)) {
            storeSnapshot(rawSnap);
            const target = rawSnap.threads.find((t) => t.status === "waiting_on_you");
            if (target) { openThreadInPanel(target); focusReplyEditorDeferred(); return; }
          }
        }
        Toast.Show({ title: t(I18n, "commands.noWaitingThreads") });
      });
    },
  }));
  addLocalized(I18n.Changed, () => ctx.AddCommand({
    id: "focus-search",
    title: t(I18n, "commands.searchThreads"),
    bind: "mod+alt+f",
    editable: true,
    run: () => {
      const routedId = Sessions.Routed()?.id;
      const activeSnap = routedId ? maps.snapshotsBySession.get(routedId) : undefined;
      if (activeSnap) maps.selectedThreadByProject.delete(activeSnap.project.id);
      state.selectedThreadId = null;
      clearArtifactPreview();
      state.activeTab = "threads";
      Layout.OpenPanel("overview");
      ensureLiveElapsedTicker();
      firePanel();
      task.delay(0.02, () => filterEditor.Focus());
    },
  }));
  addLocalized(I18n.Changed, () => ctx.AddCommand({
    id: "toggle-subtab",
    title: t(I18n, "commands.toggleSubtab"),
    bind: "mod+alt+c",
    editable: true,
    run: () => {
      if (!getOpenThreadForActiveProject()) {
        Toast.Show({ title: t(I18n, "commands.toggleSubtabNeedThread") });
        return;
      }
      state.threadSubTab = state.threadSubTab === "chat" ? "changes" : "chat";
      Layout.OpenPanel("overview");
      firePanel();
    },
  }));
  addLocalized(I18n.Changed, () => ctx.AddCommand({
    id: "toggle-density",
    title: t(I18n, "commands.toggleDensity"),
    bind: "mod+alt+d",
    editable: true,
    run: () => {
      const next: ListDensity = state.listDensity === "compact" ? "comfortable" : "compact";
      setListDensity(next);
      Toast.Show({ title: t(I18n, next === "compact" ? "commands.densityCompact" : "commands.densityComfortable") });
    },
  }));

}
