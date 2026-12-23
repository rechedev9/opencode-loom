import ui from "@opencode/ui";
import { statusIcon } from "./helpers";
import type { ProjectsApp, ThreadRecord } from "./types";

function threadChipSymbol(thread: ThreadRecord): string {
  if (
    thread.status === "ready_for_review" ||
    thread.status === "waiting_on_you" ||
    thread.status === "resolved"
  ) {
    return "↩";
  }
  return "↳";
}

export function registerMessageFooterSlot(ctx: WindowContext, app: ProjectsApp): void {
  ctx.AddSlot({
    id: "message-threads",
    at: "session.message.footer",
    order: 10,
    render: (view, props) => {
      const version = app.changed.Version();
      const snap = app.snapshotsBySession.get(props.sessionId);
      if (!snap || props.sessionId !== snap.project.coordinatorSessionID) {
        return null;
      }

      const launchedThreads = snap.threads.filter(
        (thread) =>
          Boolean(thread.launchedByMessageID) &&
          thread.launchedByMessageID === props.messageId,
      );
      if (launchedThreads.length === 0) {
        return null;
      }

      const signature = launchedThreads
        .map((t) => `${t.id}:${t.status}:${t.title}:${t.prNumber ?? ""}`)
        .join("|");

      return view.Memo(
        `message-threads-${props.messageId}`,
        `${props.sessionId}:${props.messageId}:${version}:${signature}`,
        () =>
          ui.row(
            {
              w: "full",
              align: "center",
              gap: 6,
              wrap: true,
              pt: 4,
            },
            launchedThreads.map((thread) =>
              ui.row(
                {
                  key: `msg-thread-pill-${props.messageId}-${thread.id}`,
                  align: "center",
                  gap: 5,
                  px: 8,
                  py: 3,
                  radius: 12,
                  fill:
                    thread.status === "waiting_on_you"
                      ? "status-warning-bg"
                      : "surface-1",
                  hover: "surface-hover",
                  press: "surface-press",
                  border: "border-weak",
                  borderWidth: 1,
                  cursor: "pointer",
                  help: thread.waitingReason ?? thread.subtitle ?? thread.title,
                  onPress: view.Handler(() => app.openThreadInPanel(thread)),
                },
                [
                  ui.text(threadChipSymbol(thread), {
                    size: 11,
                    color: "text-weaker",
                    noWrap: true,
                  }),
                  statusIcon(thread.status),
                  ui.text(thread.title, {
                    size: 11,
                    weight: "medium",
                    color:
                      thread.status === "waiting_on_you"
                        ? "text-strong"
                        : "text-base",
                    noWrap: true,
                    truncate: true,
                    maxW: 220,
                  }),
                  ...(thread.prNumber
                    ? [
                        ui.text(`#${thread.prNumber}`, {
                          size: 10,
                          weight: "medium",
                          color: "status-success",
                          mono: true,
                          noWrap: true,
                        }),
                      ]
                    : []),
                ],
              ),
            ),
          ),
      );
    },
  });
}
