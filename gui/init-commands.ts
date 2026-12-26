import { getProp, isProjectSnapshot, unwrapRpc } from "./parsers-common";
import type { createRpcBridge, GuiMaps, GuiMutableState } from "./rpc-bridge";
import type { ListDensity, ProjectSnapshot, ThreadRecord } from "./types";

export interface InitCommandsDeps {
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
  ctx.AddCommand({ id: "new", title: "Proyectos: Nuevo proyecto", slash: { name: "new-project" }, run: openNewProjectDialog });
  ctx.AddCommand({
    id: "overview",
    title: "Proyectos: Abrir panel de hilos",
    bind: "mod+shift+p",
    run: () => { Layout.TogglePanel("overview"); rpc.refreshAll(); },
  });
  ctx.AddCommand({
    id: "mission-control",
    title: "Proyectos: Abrir Mission Control",
    bind: "mod+shift+m",
    run: () => { Layout.TogglePanel("mission-control"); rpc.loadWorkspaceOverview(false); },
  });
  ctx.AddCommand({
    id: "settings",
    title: "Proyectos: Ajustes del proyecto",
    run: () => {
      const routedId = Sessions.Routed()?.id;
      const snap = routedId ? maps.snapshotsBySession.get(routedId) : undefined;
      if (!snap) { Toast.Show({ title: "Abre un proyecto para ver sus ajustes" }); return; }
      openProjectSettings(snap);
    },
  });
  ctx.AddCommand({
    id: "new-thread",
    title: "Proyectos: Nuevo hilo manual",
    run: () => {
      const routedId = Sessions.Routed()?.id;
      const snap = routedId ? maps.snapshotsBySession.get(routedId) : undefined;
      if (!snap) { Toast.Show({ title: "Abre un proyecto para lanzar un hilo" }); return; }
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
      if (!projectWithWaiting) { Toast.Show({ title: "No hay hilos esperando tu respuesta" }); return; }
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
        Toast.Show({ title: "No hay hilos esperando tu respuesta" });
      });
    },
  });
  ctx.AddCommand({
    id: "focus-search",
    title: "Proyectos: Buscar en hilos",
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
  });
  ctx.AddCommand({
    id: "toggle-subtab",
    title: "Proyectos: Alternar Chat / Cambios en el hilo",
    bind: "mod+alt+c",
    editable: true,
    run: () => {
      if (!getOpenThreadForActiveProject()) {
        Toast.Show({ title: "Abre un hilo para alternar entre Chat y Cambios" });
        return;
      }
      state.threadSubTab = state.threadSubTab === "chat" ? "changes" : "chat";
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
      const next: ListDensity = state.listDensity === "compact" ? "comfortable" : "compact";
      setListDensity(next);
      Toast.Show({ title: next === "compact" ? "Densidad compacta activada" : "Densidad cómoda activada" });
    },
  });

}
