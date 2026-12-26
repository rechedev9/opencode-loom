import { emptyTimelineState } from "./format";
import { extractEventSessionId, getNumber, getProp, getString } from "./parsers-common";
import type { GuiMaps, GuiMutableState } from "./rpc-bridge";
import type { ThreadRecord } from "./types";

const RPC_PROJECTS_DEBOUNCE_SEC = 0.15;

export interface InitEventsDeps {
  App: AppService;
  Server: ServerService;
  Sessions: SessionsService;
  state: GuiMutableState;
  maps: GuiMaps;
  refreshAll: () => void;
  loadWorkspaceOverview: (silent?: boolean) => void;
  refreshBackgroundProject: (projectID: string) => void;
  scheduleLiveTimelineReload: (threadID: string) => void;
  applyIncrementalThreadPatch: (
    evProjectId: string | undefined,
    evThreadId: string | undefined,
    rawThread: unknown,
  ) => boolean;
  getOpenThreadForActiveProject: () => ThreadRecord | null;
  fireTimeline: () => void;
  onSessionEvent?: (sessionId: string, eventType: string) => void;
}

export function registerInitEvents(deps: InitEventsDeps): { cancelPendingRefresh: () => void } {
  const { App, Server, Sessions, state, maps, applyIncrementalThreadPatch, getOpenThreadForActiveProject, fireTimeline } = deps;
  const rpc = {
    refreshAll: deps.refreshAll,
    loadWorkspaceOverview: deps.loadWorkspaceOverview,
    refreshBackgroundProject: deps.refreshBackgroundProject,
    scheduleLiveTimelineReload: deps.scheduleLiveTimelineReload,
  };
  const pendingRpcProjectIds = new Set<string>();
  let rpcProjectsDebounceTask: TaskHandle | null = null;

  function scheduleRpcRefresh(evProjectId?: string): void {
    if (evProjectId) pendingRpcProjectIds.add(evProjectId);
    if (rpcProjectsDebounceTask) rpcProjectsDebounceTask.cancel();
    rpcProjectsDebounceTask = task.delay(RPC_PROJECTS_DEBOUNCE_SEC, () => {
      rpcProjectsDebounceTask = null;
      const bgProjectIds = Array.from(pendingRpcProjectIds);
      pendingRpcProjectIds.clear();
      rpc.refreshAll();
      if (state.missionControlOverview !== null) rpc.loadWorkspaceOverview(true);
      const routedId = Sessions.Routed()?.id;
      const activeProjectId = routedId ? maps.snapshotsBySession.get(routedId)?.project.id : undefined;
      for (const projectId of bgProjectIds) {
        if (projectId !== activeProjectId) rpc.refreshBackgroundProject(projectId);
      }
    });
  }

// Event wiring
  App.VisibilityChanged.Connect((visible) => { state.windowVisible = visible; });
  Server.Connected.Connect((connected) => { if (connected) rpc.refreshAll(); });

  Server.OnEvent("rpc.projects.", { allServers: true }).Connect((event) => {
    const evProjectId = getString(event.data, "projectID");
    const evThreadId = getString(event.data, "threadID");
    const rawThread = getProp(event.data, "thread");
    if (applyIncrementalThreadPatch(evProjectId, evThreadId, rawThread)) {
      return;
    }
    scheduleRpcRefresh(evProjectId);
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
    const existing = maps.timelinesByThread.get(openThread.id) ?? emptyTimelineState();
    maps.timelinesByThread.set(openThread.id, {
      ...existing,
      streamingText: (existing.streamingText ?? "") + delta,
      streamingStartedAt: existing.streamingStartedAt ?? getNumber(data, "startedAt") ?? getNumber(data, "timestamp") ?? Date.now(),
    });
    state.timelineRevision += 1;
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
    const existing = maps.timelinesByThread.get(openThread.id) ?? emptyTimelineState();
    const startedAt = existing.streamingStartedAt ?? getNumber(data, "startedAt") ?? getNumber(data, "timestamp") ?? Date.now();
    if (isStepEnd) {
      maps.timelinesByThread.set(openThread.id, { ...existing, activeToolLabel: undefined });
      state.timelineRevision += 1;
      fireTimeline();
      rpc.scheduleLiveTimelineReload(openThread.id);
      return;
    }
    maps.timelinesByThread.set(openThread.id, {
      ...existing,
      activeStep: toolName
        ? { label: toolName, tool: getString(data, "tool") ?? getString(stepObj, "tool"), startedAt }
        : existing.activeStep,
      activeToolLabel: toolName ?? existing.activeToolLabel,
      streamingStartedAt: startedAt,
    });
    state.timelineRevision += 1;
    fireTimeline();
  });

  Server.OnEvent("session.", { allServers: true }).Connect((event) => {
    if (event.type === "session.text.delta" || event.type.startsWith("session.step.")) return;
    const eventSessionId = extractEventSessionId(event);
    if (eventSessionId && deps.onSessionEvent) deps.onSessionEvent(eventSessionId, event.type);
    const openThread = getOpenThreadForActiveProject();
    if (!openThread) return;
    if (!eventSessionId || eventSessionId !== openThread.sessionID) return;
    rpc.scheduleLiveTimelineReload(openThread.id);
  });

  const cancelPendingRefresh = (): void => {
    if (rpcProjectsDebounceTask) {
      rpcProjectsDebounceTask.cancel();
      rpcProjectsDebounceTask = null;
    }
  };

  return { cancelPendingRefresh };
}
