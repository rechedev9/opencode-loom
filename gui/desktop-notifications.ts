import { normalizeNotificationSetting, shouldNotifyThreadTransition, shouldSuppressDesktopNotification } from "./notifications";
import type { GuiMaps, GuiMutableState } from "./rpc-bridge";
import type { ProjectNotificationSetting, ThreadRecord, ThreadStatus } from "./types";
import { t } from "./i18n.ts";
import { displaySubtitle } from "./stored-text.ts";

export interface DesktopNotificationDeps {
  state: GuiMutableState;
  maps: GuiMaps;
  Sessions: SessionsService;
  Tabs: TabsService;
  Layout: LayoutService;
  Notifications: NotificationsService;
  I18n: I18nService;
  openThreadInPanel: (thread: ThreadRecord) => void;
  isWindowFocused: () => boolean;
}

export function createDesktopNotifier(deps: DesktopNotificationDeps) {
  const { state, maps, Sessions, Tabs, Layout, Notifications, I18n, openThreadInPanel, isWindowFocused } = deps;
  const lastCoordinatorNotifyAtBySession = new Map<string, number>();

  function getOpenProjectId(): string | null {
    const routedId = Sessions.Routed()?.id;
    if (!routedId) return null;
    return maps.snapshotsBySession.get(routedId)?.project.id ?? null;
  }

  function shouldSilence(notifiedProjectID: string): boolean {
    return shouldSuppressDesktopNotification({
      notifiedProjectID,
      openProjectID: getOpenProjectId(),
      windowVisible: state.windowVisible,
      windowFocused: isWindowFocused(),
    });
  }

  function notifyCoordinatorPublished(sessionId: string): void {
    const snap = maps.snapshotsBySession.get(sessionId);
    if (!snap || snap.project.coordinatorSessionID !== sessionId) return;
    if (snap.project.archived === true) return;
    const level = normalizeNotificationSetting(snap.project.notifications);
    if (level === "off" || shouldSilence(snap.project.id)) return;
    const now = Date.now();
    const last = lastCoordinatorNotifyAtBySession.get(sessionId) ?? 0;
    if (now - last < 30000) return;
    lastCoordinatorNotifyAtBySession.set(sessionId, now);
    Notifications.Notify({
      id: `coordinator-${sessionId}-${now}`,
      title: t(I18n, "notif.coordinatorTitle", { name: snap.project.name }),
      body: t(I18n, "notif.coordinatorBody"),
      sessionId,
      variant: "default",
      sound: true,
      onClick: () => {
        Tabs.Open({ sessionId, focus: true });
        Layout.OpenPanel("overview");
      },
    });
  }

  function notifyThreadTransition(
    projectID: string,
    projectName: string,
    coordinatorSessionID: string,
    prevStatus: ThreadStatus | undefined,
    thread: ThreadRecord,
    projectInitialized: boolean,
    notificationSetting: ProjectNotificationSetting | undefined,
  ): void {
    if (!projectInitialized) return;
    const becameWaiting = thread.status === "waiting_on_you" && prevStatus !== "waiting_on_you";
    const finishedAfterWorking =
      prevStatus === "working" &&
      (thread.status === "ready_for_review" || thread.status === "idle" || thread.status === "resolved");
    if (!shouldNotifyThreadTransition(notificationSetting, becameWaiting, finishedAfterWorking)) return;
    if (shouldSilence(projectID)) return;

    Notifications.Notify({
      id: `thread-${thread.id}-${thread.status}-${thread.updatedAt}`,
      title: becameWaiting ? `${projectName}: ${thread.title}` : t(I18n, "notif.threadCompleted", { title: thread.title }),
      body: becameWaiting
        ? displaySubtitle(thread.waitingReason ?? thread.subtitle, I18n) || t(I18n, "notif.waitingFallback")
        : displaySubtitle(thread.subtitle, I18n) || t(I18n, "notif.finishedFallback"),
      sessionId: coordinatorSessionID,
      variant: "default",
      sound: true,
      onClick: () => openThreadInPanel(thread),
    });
  }

  return { notifyCoordinatorPublished, notifyThreadTransition };
}
