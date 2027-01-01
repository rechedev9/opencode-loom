import { shouldRunLiveTicker, threadPatchIsVisible } from "./memo-keys";
import { getString } from "./parsers-common";
import { planProjectOwners } from "./project-badge";
import { mergeThreadFromPayload, parseThreadRecord } from "./parsers-threads";
import type { GuiMaps, GuiMutableState } from "./rpc-bridge";
import type {
  ProjectNotificationSetting,
  ProjectSnapshot,
  ProjectSummary,
  ThreadRecord,
  ThreadStatus,
} from "./types";

export interface SnapshotPatchesDeps {
  state: GuiMutableState;
  maps: GuiMaps;
  App: AppService;
  Sessions: SessionsService;
  I18n: I18nService;
  fireSidebar: () => void;
  firePanel: () => void;
  fireLive: () => void;
  notifyThreadTransition: (
    projectID: string,
    projectName: string,
    coordinatorSessionID: string,
    prevStatus: ThreadStatus | undefined,
    thread: ThreadRecord,
    projectInitialized: boolean,
    notificationSetting: ProjectNotificationSetting | undefined,
  ) => void;
}

export interface SnapshotPatches {
  storeSnapshot(snapshot: ProjectSnapshot): void;
  recomputeProjectSummaryFromSnapshot(snap: ProjectSnapshot): void;
  applyThreadSnapshotUpdate(threadID: string, rawThread: unknown): void;
  applyIncrementalThreadPatch(
    evProjectId: string | undefined,
    evThreadId: string | undefined,
    rawThread: unknown,
  ): boolean;
  getOpenThreadForActiveProject(): ThreadRecord | null;
  ensureLiveElapsedTicker(): void;
  updateAppBadge(): void;
  disposeTicker(): void;
}

export function createSnapshotPatches(deps: SnapshotPatchesDeps): SnapshotPatches {
  const { state, maps, App, Sessions, I18n, fireSidebar, firePanel, fireLive, notifyThreadTransition } = deps;
  const registeredOwners = new Map<string, string>();
  let projectOwners = new Set<string>();
  let lastBadgeValue = -1;
  let liveElapsedTask: TaskHandle | null = null;

  /** Labels each project's row in the host's list, and clears the rows of deleted projects. */
  function syncProjectOwners(): void {
    const next = planProjectOwners(state.projects, I18n);
    for (const [sessionID, owner] of next) setOwnerOnce(sessionID, owner.badge, owner.hideFromList);
    for (const sessionID of projectOwners) {
      if (next.has(sessionID)) continue;
      registeredOwners.delete(sessionID);
      Sessions.SetOwner(sessionID);
    }
    projectOwners = new Set(next.keys());
  }

  function updateAppBadge(): void {
    syncProjectOwners();
    let totalWaiting = 0;
    if (state.projects.length > 0) {
      for (const project of state.projects) {
        if (project.notifications === "off") continue;
        totalWaiting += Math.max(0, project.waitingCount);
      }
    } else {
      for (const snap of maps.snapshotsByProject.values()) {
        if (snap.project.notifications === "off") continue;
        for (const thread of snap.threads) {
          if (thread.status === "waiting_on_you") totalWaiting += 1;
        }
      }
    }
    const nextBadge = totalWaiting > 0 ? totalWaiting : 0;
    if (nextBadge === lastBadgeValue) return;
    lastBadgeValue = nextBadge;
    App.SetBadge(nextBadge);
  }

  function setOwnerOnce(sessionID: string, badge: string, hideFromList: boolean): void {
    if (!sessionID) return;
    const key = `${badge}|${hideFromList ? 1 : 0}`;
    if (registeredOwners.get(sessionID) === key) return;
    registeredOwners.set(sessionID, key);
    Sessions.SetOwner(sessionID, { badge, hideFromList });
  }

  function storeSnapshot(snapshot: ProjectSnapshot): void {
    const projectInitialized = maps.initializedProjects.has(snapshot.project.id);
    const projectArchived = snapshot.project.archived === true;
    for (const thread of snapshot.threads) {
      if (!projectArchived) {
        notifyThreadTransition(
          snapshot.project.id,
          snapshot.project.name,
          snapshot.project.coordinatorSessionID,
          maps.lastKnownThreadStatuses.get(thread.id),
          thread,
          projectInitialized,
          snapshot.project.notifications,
        );
      }
      maps.lastKnownThreadStatuses.set(thread.id, thread.status);
    }
    maps.initializedProjects.add(snapshot.project.id);
    maps.snapshotsByProject.set(snapshot.project.id, snapshot);
    maps.snapshotsBySession.set(snapshot.project.coordinatorSessionID, snapshot);
    if (!state.projects.some((item) => item.id === snapshot.project.id)) {
      setOwnerOnce(snapshot.project.coordinatorSessionID, I18n.T("badge.project"), projectArchived);
    }
    for (const thread of snapshot.threads) {
      maps.snapshotsBySession.set(thread.sessionID, snapshot);
      setOwnerOnce(thread.sessionID, snapshot.project.name, true);
    }
    updateAppBadge();
  }

  function findThreadById(threadID: string): ThreadRecord | null {
    const routedId = Sessions.Routed()?.id;
    const routedSnap = routedId ? maps.snapshotsBySession.get(routedId) : undefined;
    if (routedSnap) {
      const match = routedSnap.threads.find((t) => t.id === threadID);
      if (match) return match;
    }
    for (const snap of maps.snapshotsByProject.values()) {
      const match = snap.threads.find((t) => t.id === threadID);
      if (match) return match;
    }
    return null;
  }

  function recomputeProjectSummaryFromSnapshot(snap: ProjectSnapshot): void {
    const idx = state.projects.findIndex((item) => item.id === snap.project.id);
    if (idx === -1) return;
    const prev = state.projects[idx];
    if (!prev) return;
    let waitingCount = 0;
    let workingCount = 0;
    let reviewCount = 0;
    let maxUpdatedAt = prev.updatedAt;
    for (const thread of snap.threads) {
      if (thread.status === "waiting_on_you") waitingCount += 1;
      else if (thread.status === "working") workingCount += 1;
      else if (thread.status === "ready_for_review") reviewCount += 1;
      if (thread.updatedAt > maxUpdatedAt) maxUpdatedAt = thread.updatedAt;
    }
    const nextIcon = snap.project.icon !== undefined ? snap.project.icon : prev.icon;
    const nextColor = snap.project.color !== undefined ? snap.project.color : prev.color;
    const unchanged =
      prev.name === snap.project.name &&
      prev.goal === snap.project.goal &&
      prev.pinned === snap.project.pinned &&
      prev.paused === snap.project.paused &&
      prev.icon === nextIcon &&
      prev.color === nextColor &&
      prev.waitingCount === waitingCount &&
      prev.workingCount === workingCount &&
      prev.reviewCount === reviewCount &&
      prev.totalThreads === snap.threads.length &&
      prev.updatedAt === maxUpdatedAt;
    if (unchanged) return;
    const nextSummary: ProjectSummary = {
      ...prev,
      name: snap.project.name,
      goal: snap.project.goal,
      pinned: snap.project.pinned,
      paused: snap.project.paused,
      ...(snap.project.icon !== undefined ? { icon: snap.project.icon } : {}),
      ...(snap.project.color !== undefined ? { color: snap.project.color } : {}),
      waitingCount,
      workingCount,
      reviewCount,
      totalThreads: snap.threads.length,
      updatedAt: maxUpdatedAt,
    };
    state.projects = state.projects.map((item, i) => (i === idx ? nextSummary : item));
  }

  function ensureLiveElapsedTicker(): void {
    const activeThread = getOpenThreadForActiveProject();
    if (!activeThread || !shouldRunLiveTicker(activeThread.status, activeThread.rateLimitedUntil, Date.now())) {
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
      if (!current) return;
      const keepTicking = shouldRunLiveTicker(current.status, current.rateLimitedUntil, Date.now());
      const hadRateLimit = typeof current.rateLimitedUntil === "number" && current.rateLimitedUntil > 0;
      if (!keepTicking && !hadRateLimit) return;
      state.liveElapsedTick += 1;
      // Only the live-status / rate-limit countdown regions consume the tick.
      fireLive();
      if (keepTicking) ensureLiveElapsedTicker();
    });
  }

  function applyThreadSnapshotUpdate(threadID: string, rawThread: unknown): void {
    if (typeof rawThread !== "object" || rawThread === null) return;
    for (const [projectId, snap] of maps.snapshotsByProject.entries()) {
      const idx = snap.threads.findIndex((t) => t.id === threadID);
      if (idx === -1) continue;
      const prev = snap.threads[idx];
      if (!prev) continue;
      const merged = mergeThreadFromPayload(prev, rawThread);
      notifyThreadTransition(
        projectId,
        snap.project.name,
        snap.project.coordinatorSessionID,
        maps.lastKnownThreadStatuses.get(merged.id) ?? prev.status,
        merged,
        maps.initializedProjects.has(projectId),
        snap.project.notifications,
      );
      maps.lastKnownThreadStatuses.set(merged.id, merged.status);
      const nextThreads = snap.threads.map((t, i) => (i === idx ? merged : t));
      const nextSnap: ProjectSnapshot = { project: snap.project, threads: nextThreads };
      maps.snapshotsByProject.set(projectId, nextSnap);
      maps.snapshotsBySession.set(nextSnap.project.coordinatorSessionID, nextSnap);
      for (const item of nextThreads) {
        if (item.sessionID) maps.snapshotsBySession.set(item.sessionID, nextSnap);
      }
      recomputeProjectSummaryFromSnapshot(nextSnap);
      updateAppBadge();
      if (prev.status !== merged.status) ensureLiveElapsedTicker();
      if (threadPatchIsVisible(prev, merged)) {
        fireSidebar();
        firePanel();
      }
      return;
    }
  }

  function applyIncrementalThreadPatch(
    evProjectId: string | undefined,
    evThreadId: string | undefined,
    rawThread: unknown,
  ): boolean {
    if (typeof rawThread !== "object" || rawThread === null) return false;
    const threadId = evThreadId ?? getString(rawThread, "id");
    if (!threadId) return false;

    const targetProjectId = evProjectId ?? getString(rawThread, "projectID");
    let matchedProjectId: string | undefined;
    let matchedSnap: ProjectSnapshot | undefined;
    let matchedIdx = -1;

    if (targetProjectId) {
      const candidate = maps.snapshotsByProject.get(targetProjectId);
      if (candidate) {
        matchedProjectId = targetProjectId;
        matchedSnap = candidate;
        matchedIdx = candidate.threads.findIndex((t) => t.id === threadId);
      }
    }
    if (!matchedSnap) {
      for (const [projectId, snap] of maps.snapshotsByProject.entries()) {
        const idx = snap.threads.findIndex((t) => t.id === threadId);
        if (idx !== -1) {
          matchedProjectId = projectId;
          matchedSnap = snap;
          matchedIdx = idx;
          break;
        }
      }
    }
    if (!matchedSnap || !matchedProjectId) return false;

    let nextThreads: ThreadRecord[];
    let patchedThread: ThreadRecord;
    let prevStatus: ThreadStatus | undefined;
    let visibleChange = true;
    let statusChanged = true;

    if (matchedIdx !== -1) {
      const prev = matchedSnap.threads[matchedIdx];
      if (!prev) return false;
      prevStatus = maps.lastKnownThreadStatuses.get(prev.id) ?? prev.status;
      patchedThread = mergeThreadFromPayload(prev, rawThread);
      visibleChange = threadPatchIsVisible(prev, patchedThread);
      statusChanged = prev.status !== patchedThread.status;
      nextThreads = matchedSnap.threads.map((t, i) => (i === matchedIdx ? patchedThread : t));
    } else {
      const parsed = parseThreadRecord(rawThread, matchedProjectId);
      if (!parsed) return false;
      prevStatus = maps.lastKnownThreadStatuses.get(parsed.id);
      patchedThread = parsed;
      nextThreads = [...matchedSnap.threads, parsed];
      if (parsed.sessionID) {
        setOwnerOnce(parsed.sessionID, matchedSnap.project.name, true);
      }
    }

    notifyThreadTransition(
      matchedProjectId,
      matchedSnap.project.name,
      matchedSnap.project.coordinatorSessionID,
      prevStatus,
      patchedThread,
      maps.initializedProjects.has(matchedProjectId),
      matchedSnap.project.notifications,
    );
    maps.lastKnownThreadStatuses.set(patchedThread.id, patchedThread.status);

    const nextSnap: ProjectSnapshot = { project: matchedSnap.project, threads: nextThreads };
    maps.snapshotsByProject.set(matchedProjectId, nextSnap);
    maps.snapshotsBySession.set(nextSnap.project.coordinatorSessionID, nextSnap);
    for (const item of nextThreads) {
      if (item.sessionID) maps.snapshotsBySession.set(item.sessionID, nextSnap);
    }
    recomputeProjectSummaryFromSnapshot(nextSnap);
    updateAppBadge();
    if (statusChanged) ensureLiveElapsedTicker();
    if (visibleChange) {
      fireSidebar();
      firePanel();
    }
    return true;
  }

  function getOpenThreadForActiveProject(): ThreadRecord | null {
    const routedId = Sessions.Routed()?.id;
    const routedSnap = routedId ? maps.snapshotsBySession.get(routedId) : undefined;
    if (routedSnap) {
      const remembered = maps.selectedThreadByProject.get(routedSnap.project.id);
      return remembered ? (routedSnap.threads.find((t) => t.id === remembered) ?? null) : null;
    }
    return state.selectedThreadId ? findThreadById(state.selectedThreadId) : null;
  }

  function disposeTicker(): void {
    if (liveElapsedTask) {
      liveElapsedTask.cancel();
      liveElapsedTask = null;
    }
  }

  return {
    storeSnapshot,
    recomputeProjectSummaryFromSnapshot,
    applyThreadSnapshotUpdate,
    applyIncrementalThreadPatch,
    getOpenThreadForActiveProject,
    ensureLiveElapsedTicker,
    updateAppBadge,
    disposeTicker,
  };
}
