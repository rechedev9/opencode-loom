import ui from "@opencode/ui";
import { LABEL_MUTED, TEXT_HINT } from "./constants";
import { renderChecklistCard, renderCollisionsBanner, renderFormCard, renderPermissionCard } from "./thread-cards";
import { formatCountdown, formatElapsedTime, formatRelativeTime, formatSnoozedUntilLabel } from "./format";
import { t } from "./i18n";
import type { PendingFormInfo, PendingPermission, ProjectSnapshot, ProjectsApp, ThreadRecord, ThreadTimelineState, ThreadViewActions } from "./types";
import { displaySubtitle } from "./stored-text";

export interface DetailZonesContext {
  unsnoozeBusy: boolean;
  nowMs?: number;
  view: View;
  app: ProjectsApp;
  snap: ProjectSnapshot;
  thread: ThreadRecord;
  sessionId: string;
  callbacks?: ThreadViewActions;
  timeline: ThreadTimelineState;
  combinedPermissions: PendingPermission[];
  combinedForms: PendingFormInfo[];
  hasStreamingText: boolean;
  streamingText: string;
  dayTimeLabel: string;
  activeLabel: string;
  elapsedSince: number;
  queuedLabel: string;
}

export function renderDetailBanners(ctx: DetailZonesContext): UiNode | null {
  const { view, app, snap, thread, sessionId, callbacks, timeline, combinedPermissions, combinedForms, hasStreamingText, streamingText, dayTimeLabel, activeLabel, elapsedSince, queuedLabel } = ctx;
  const { I18n } = app.services;
    const nodes: UiNode[] = [];
    if (
      thread.status === "waiting_on_you" &&
      thread.waitingReason &&
      combinedPermissions.length === 0 &&
      combinedForms.length === 0
    ) {
      nodes.push(
        ui.frame(
          {
            key: `waiting-${thread.id}`,
            direction: "row",
            w: "full",
            px: 10,
            py: 7,
            gap: 6,
            radius: 6,
            align: "center",
            fill: "status-warning-bg",
            border: "border-weak",
            borderWidth: 1,
          },
          [
            ui.icon("circle-exclamation", { size: 12, tone: "warning" }),
            ui.text(displaySubtitle(thread.waitingReason, I18n), {
              size: 11,
              color: "text-strong",
              wrap: true,
              grow: 1,
              shrink: true,
              minW: 0,
            }),
          ],
        ),
      );
    }
    if (thread.collisions && thread.collisions.length > 0) {
      nodes.push(renderCollisionsBanner(view, app, snap, thread, callbacks));
    }
    if (thread.rateLimitedUntil && thread.rateLimitedUntil > (ctx.nowMs ?? Date.now())) {
      nodes.push(
        ui.frame(
          {
            key: `rate-limit-${thread.id}`,
            direction: "row",
            w: "full",
            px: 10,
            py: 6,
            gap: 6,
            radius: 6,
            align: "center",
            fill: "status-warning-bg",
            border: "border-weak",
            borderWidth: 1,
          },
          [
            ui.icon("clock", { size: 12, tone: "warning", shrink: false }),
            ui.text(
              t(I18n, "list.waitingQuotaReset", { countdown: formatCountdown(thread.rateLimitedUntil, I18n) }),
              {
                size: 11,
                color: "status-warning",
                wrap: true,
                grow: 1,
                shrink: true,
                minW: 0,
              },
            ),
          ],
        ),
      );
    }
    if (thread.status === "snoozed") {
      nodes.push(
        ui.frame(
          {
            key: `snoozed-${thread.id}`,
            direction: "row",
            w: "full",
            px: 10,
            py: 7,
            gap: 6,
            radius: 6,
            align: "center",
            justify: "between",
            fill: "surface-1",
            border: "border-weak",
            borderWidth: 1,
          },
          [
            ui.row({ align: "center", gap: 6, grow: 1, shrink: true, minW: 0 }, [
              ui.icon("clock", { size: 12, color: "icon-weak", shrink: false }),
              ui.col({ grow: 1, shrink: true, minW: 0, gap: 1 }, [
                ui.text(formatSnoozedUntilLabel(thread.snoozedUntil, I18n), {
                  size: 11,
                  weight: "medium",
                  color: "text-strong",
                  wrap: true,
                }),
                ...(thread.snoozeNote
                  ? [
                      ui.text(thread.snoozeNote, {
                        size: 10,
                        color: "text-weak",
                        wrap: true,
                      }),
                    ]
                  : []),
              ]),
            ]),
            ui.button({
              text: ctx.unsnoozeBusy ? t(I18n, "detail.wakingUp") : t(I18n, "detail.unsnooze"),
              size: "small",
              variant: "outline",
              disabled: ctx.unsnoozeBusy,
              loading: ctx.unsnoozeBusy,
              onPress: view.Handler(() => {
                if (callbacks?.onUnsnoozeById) {
                  callbacks.onUnsnoozeById(thread.id);
                } else {
                  callbacks?.onUnsnoozeThread?.(thread, sessionId);
                }
              }),
            }),
          ],
        ),
      );
    }
    if (thread.status === "queued") {
      nodes.push(
        ui.frame(
          {
            key: `queued-${thread.id}`,
            direction: "row",
            w: "full",
            px: 10,
            py: 7,
            gap: 6,
            radius: 6,
            align: "center",
            fill: "surface-1",
            border: "border-weak",
            borderWidth: 1,
          },
          [
            ui.icon("bullet-list", { size: 12, color: "icon-weak", shrink: false }),
            ui.text(queuedLabel, {
              size: 11,
              color: "text-weak",
              wrap: true,
              grow: 1,
              shrink: true,
              minW: 0,
            }),
          ],
        ),
      );
    }
    if (timeline.todos.length > 0) {
      nodes.push(renderChecklistCard(timeline.todos, I18n));
    }
    if (nodes.length === 0) return null;
    return ui.col({ w: "full", gap: 10 }, nodes);
}

export function renderDetailMessages(ctx: DetailZonesContext): UiNode {
  const { view, app, snap, thread, sessionId, callbacks, timeline, combinedPermissions, combinedForms, hasStreamingText, streamingText, dayTimeLabel, activeLabel, elapsedSince, queuedLabel } = ctx;
  const { System, Toast, I18n } = app.services;
    const timelineNodes: UiNode[] = [];
    if (dayTimeLabel && (timeline.messages.length > 0 || thread.lastReportedSummary || hasStreamingText)) {
      timelineNodes.push(
        ui.row(
          {
            key: `day-time-${thread.id}`,
            w: "full",
            align: "center",
            justify: "center",
            gap: 8,
            py: 2,
          },
          [
            ui.text(dayTimeLabel, {
              size: 10,
              color: "text-weaker",
              tabular: true,
              noWrap: true,
            }),
          ],
        ),
      );
    }

    if (timeline.messages.length > 0) {
      for (const msg of timeline.messages) {
        if (msg.role === "user") {
          timelineNodes.push(
            ui.frame(
              {
                key: msg.id,
                direction: "col",
                w: "full",
                px: 10,
                py: 8,
                gap: 4,
                radius: 8,
                fill: "surface-1",
                border: "border-weak",
                borderWidth: 1,
              },
              [
                ui.row({ w: "full", align: "center", justify: "between" }, [
                  ui.text(t(I18n, "detail.you"), { size: 11, weight: "semibold", color: "text-muted" }),
                  ...(msg.createdAt
                    ? [
                        ui.text(formatRelativeTime(msg.createdAt, I18n), {
                          size: 10,
                          color: "text-weaker",
                          tabular: true,
                        }),
                      ]
                    : []),
                ]),
                ui.text(msg.text, {
                  size: 12,
                  color: "text-strong",
                  wrap: true,
                  selectable: true,
                }),
              ],
            ),
          );
        } else {
          const messageText = msg.text;
          timelineNodes.push(
            ui.col({ key: msg.id, w: "full", gap: 4, py: 2, hoverGroup: true }, [
              ...(msg.tools.length > 0
                ? [
                    ui.row(
                      { w: "full", align: "center", gap: 4, wrap: true, pr: messageText ? 26 : 0 },
                      [
                        ui.icon("code", { size: 11, color: "icon-weaker" }),
                        ui.text(msg.tools.join(" · "), {
                          size: 10,
                          color: "text-weaker",
                          mono: true,
                        }),
                      ],
                    ),
                  ]
                : []),
              ...(messageText
                ? [
                    ui.markdown({
                      source: messageText,
                      size: 12,
                      selectable: true,
                    }),
                    ui.box(
                      {
                        pin: { top: 0, right: 0 },
                        revealOnHover: true,
                        radius: 5,
                        fill: "bg-base",
                        shrink: false,
                      },
                      [
                        ui.iconButton({
                          key: `copy-msg-${msg.id}`,
                          icon: "copy",
                          size: "small",
                          variant: "ghost",
                          label: t(I18n, "detail.copyReply"),
                          help: t(I18n, "detail.copyReply"),
                          onPress: view.Handler(() => {
                            System.CopyText(messageText);
                            Toast.Info(t(I18n, "detail.replyCopied"));
                          }),
                        }),
                      ],
                    ),
                  ]
                : []),
            ]),
          );
        }
      }
    } else {
      if (timeline.loading) {
        timelineNodes.push(
          ui.row({ w: "full", align: "center", gap: 8, py: 6 }, [
            ui.loader({ size: 12 }),
            ui.text(t(I18n, "detail.loadingConversation"), TEXT_HINT),
          ]),
        );
      }

      if (timeline.error) {
        // The error card rendered by renderThreadDetail replaces the goal
        // fallback so a failed load never looks like an empty conversation.
      } else if (thread.lastReportedSummary) {
        timelineNodes.push(
          ui.frame(
            {
              key: `summary-${thread.id}`,
              direction: "col",
              w: "full",
              px: 10,
              py: 8,
              gap: 6,
              radius: 8,
              fill: "surface-1",
              border: "border-weak",
              borderWidth: 1,
            },
            [
              ui.text(t(I18n, "detail.lastSummary"), LABEL_MUTED),
              ui.markdown({
                source: thread.lastReportedSummary,
                size: 12,
                selectable: true,
              }),
            ],
          ),
        );
      } else if (!timeline.loading && !hasStreamingText) {
        timelineNodes.push(
          ui.frame(
            {
              key: `goal-${thread.id}`,
              direction: "col",
              w: "full",
              px: 10,
              py: 8,
              gap: 4,
              radius: 8,
              fill: "surface-1",
              border: "border-weak",
              borderWidth: 1,
            },
            [
              ui.text(t(I18n, "detail.threadGoal"), LABEL_MUTED),
              ui.text(thread.goal || t(I18n, "detail.noRecentMessages"), {
                size: 12,
                color: "text-weak",
                wrap: true,
                selectable: true,
              }),
            ],
          ),
        );
      }
    }
    return ui.col({ w: "full", gap: 10 }, timelineNodes);
}

export function renderDetailStreaming(ctx: DetailZonesContext): UiNode | null {
  const { view, app, snap, thread, sessionId, callbacks, timeline, combinedPermissions, combinedForms, hasStreamingText, streamingText, dayTimeLabel, activeLabel, elapsedSince, queuedLabel } = ctx;
  const { I18n } = app.services;
    if (!hasStreamingText) return null;
    return ui.col({ key: `streaming-${thread.id}`, w: "full", gap: 4, py: 2 }, [
      ui.markdown({
        key: `streaming-md-${thread.id}`,
        source: streamingText,
        streaming: true,
        size: 12,
        selectable: true,
      }),
    ]);
}

export function renderDetailCards(ctx: DetailZonesContext): UiNode | null {
  const { view, app, snap, thread, sessionId, callbacks, timeline, combinedPermissions, combinedForms, hasStreamingText, streamingText, dayTimeLabel, activeLabel, elapsedSince, queuedLabel } = ctx;
  const { I18n } = app.services;
    if (combinedPermissions.length === 0 && combinedForms.length === 0) return null;
    return ui.col({ w: "full", gap: 10 }, [
      ...combinedPermissions.map((perm) =>
        renderPermissionCard(view, app, thread.id, perm, sessionId, false),
      ),
      ...combinedForms.map((form) =>
        renderFormCard(view, app, thread.id, form, sessionId, false, callbacks),
      ),
    ]);
}

export function renderDetailLive(ctx: DetailZonesContext): UiNode | null {
  const { view, app, snap, thread, sessionId, callbacks, timeline, combinedPermissions, combinedForms, hasStreamingText, streamingText, dayTimeLabel, activeLabel, elapsedSince, queuedLabel } = ctx;
  const { I18n } = app.services;
    if (thread.status !== "working") return null;
    return ui.row(
      {
        key: `live-status-${thread.id}`,
        w: "full",
        align: "center",
        justify: "between",
        gap: 8,
        px: 8,
        py: 6,
        radius: 6,
        fill: "surface-1",
      },
      [
        ui.row({ align: "center", gap: 6, grow: 1, shrink: true, minW: 0 }, [
          ui.loader({ size: 12 }),
          ui.text(activeLabel, {
            size: 11,
            color: "text-weak",
            noWrap: true,
            truncate: true,
            grow: 1,
            shrink: true,
            minW: 0,
          }),
        ]),
        ui.text(formatElapsedTime(elapsedSince, I18n), {
          size: 11,
          color: "text-weaker",
          tabular: true,
          noWrap: true,
          shrink: false,
        }),
      ],
    );
}
