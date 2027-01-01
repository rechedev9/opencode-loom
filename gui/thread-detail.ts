import ui from "@opencode/ui";
import { renderDetailBanners, renderDetailCards, renderDetailLive, renderDetailMessages, renderDetailStreaming } from "./thread-detail-zones";
import { renderThreadChangesView } from "./thread-changes";
import { emptyTimelineState, formatDayTimeHeader, formatElapsedTime, formatPrBadgeText, formatQueuedLabel, formatShortModelName, getPrPillFill, getPrStatusColor, getPrStatusTone, statusIcon } from "./format";
import {
  cachedMessagesSignature,
  collisionsDigest,
  detailBannersKey,
  detailCardsKey,
  detailChangesKey,
  detailComposerKey,
  detailErrorKey,
  detailHeaderKey,
  detailLiveKey,
  detailMessagesKey,
  detailStreamingKey,
  formsDigest,
  hashText,
  permissionsDigest,
  prDigest,
  todosSignature,
} from "./memo-keys";
import { formatModelRef } from "./parsers-common";
import { t, localeId } from "./i18n";
import { displaySubtitle } from "./stored-text";
import { extractPendingForms, extractPendingPermissions, mergePendingForms, mergePermissions } from "./parsers-threads";
import { threadActionBusyKey } from "./thread-action-state";
import type {
  ProjectSnapshot,
  ProjectsApp,
  ThreadRecord,
  ThreadViewActions,
} from "./types";

export function renderThreadDetail(
  view: View,
  app: ProjectsApp,
  snap: ProjectSnapshot,
  thread: ThreadRecord,
  sessionId: string,
  callbacks?: ThreadViewActions,
): UiNode {
  const { Models, Menu, Links, Diff, System, Toast, I18n } = app.services;
  const { replyEditor } = app.editors;
  const onRefreshPrStatus = callbacks?.onRefreshPrStatus ?? app.onRefreshPrStatus;
  const isThreadActionBusy = (action: "stop" | "resolve" | "reopen" | "snooze" | "unsnooze"): boolean =>
    app.pendingPermissionBusy.has(threadActionBusyKey(thread.id, action));
  const actionBusy = {
    stop: isThreadActionBusy("stop"),
    resolve: isThreadActionBusy("resolve"),
    reopen: isThreadActionBusy("reopen"),
    snooze: isThreadActionBusy("snooze"),
    unsnooze: isThreadActionBusy("unsnooze"),
  };
  const actionBusyDigest = [
    actionBusy.stop ? 1 : 0,
    actionBusy.resolve ? 1 : 0,
    actionBusy.reopen ? 1 : 0,
    actionBusy.snooze ? 1 : 0,
    actionBusy.unsnooze ? 1 : 0,
  ].join("");

  const timeline = app.timelinesByThread.get(thread.id) ?? emptyTimelineState();
  const threadSubTab = app.getThreadSubTab();
  const diffSummary = thread.sessionID ? Diff.Summary(thread.sessionID) : null;
  const changedFilesCount = diffSummary ? diffSummary.files : 0;
  const changesLabel =
    changedFilesCount > 0 ? t(I18n, "detail.changesCount", { count: changedFilesCount }) : t(I18n, "detail.changes");

  // Reactive read only: typing re-runs this outer function, while each region
  // Memo below decides whether its own subtree rebuilds.
  replyEditor.Version();

  const combinedPermissions = mergePermissions(
    extractPendingPermissions(thread),
    timeline.pendingPermissions,
  );
  const combinedForms = mergePendingForms(
    extractPendingForms(thread),
    timeline.pendingForms ?? [],
  );
  const permissionBusyDigest = hashText(
    Array.from(app.pendingPermissionBusy)
      .filter((key) => combinedPermissions.some((perm) => perm.requestID === key))
      .sort()
      .join(","),
  );
  const projectDefaultModel = formatModelRef(snap.project.threadModel);
  const activeModelRef =
    formatModelRef(thread.model) || timeline.model || projectDefaultModel;
  const modelCatalog = Models.List();
  const shortModelLabel = formatShortModelName(activeModelRef, modelCatalog, I18n);
  const modelAnchorKey = `thread-model-btn-${thread.id}`;
  const menuAnchorKey = `thread-more-menu-${thread.id}`;

  const streamingText = timeline.streamingText ?? "";
  const hasStreamingText = streamingText.trim().length > 0;
  const firstMsgTimestamp =
    timeline.messages.find((item) => item.createdAt !== undefined && item.createdAt > 0)
      ?.createdAt ??
    (thread.createdAt > 0 ? thread.createdAt : thread.updatedAt);
  const dayTimeLabel = formatDayTimeHeader(firstMsgTimestamp, I18n);
  const sendingReply = app.isSendingReply();
  const hasReplyText = replyEditor.Text().trim().length > 0;
  const activeLabel =
    timeline.activeToolLabel ||
    displaySubtitle(timeline.activeStep?.label || thread.subtitle, I18n) ||
    t(I18n, "detail.working");
  const elapsedSince =
    timeline.streamingStartedAt ??
    timeline.activeStep?.startedAt ??
    thread.updatedAt;
  const busyModel = app.getSettingModelThreadId() === thread.id;
  const busyDeleting = app.getDeletingThreadId() === thread.id;
  const queuedLabel = formatQueuedLabel(thread, snap.threads, I18n);
  const prDigestValue = prDigest(thread);
  const nowMs = Date.now();
  const liveElapsedTick = app.getLiveElapsedTick();

  // ZONE 1: Fixed slim header + compact Chat | Cambios bar
  const headerZone = (): UiNode =>
    ui.col({ w: "full", shrink: false }, [
      ui.row({ w: "full", px: 8, py: 7, align: "center", justify: "between", gap: 6 }, [
        ui.row({ align: "center", gap: 6, grow: 1, shrink: true, minW: 0 }, [
          ui.iconButton({
            icon: "chevron-left",
            size: "small",
            variant: "ghost",
            label: t(I18n, "detail.backToThreads"),
            help: t(I18n, "detail.backHelp"),
            onPress: view.Handler(() => app.closeSelectedThread(snap.project.id)),
          }),
          statusIcon(thread.status),
          ui.text(thread.title, {
            size: 12,
            weight: "semibold",
            color: "text-strong",
            noWrap: true,
            truncate: true,
            grow: 1,
            shrink: true,
            minW: 0,
          }),
        ]),
        ui.iconButton({
          key: menuAnchorKey,
          icon: "outline-dots",
          size: "small",
          variant: "ghost",
          label: t(I18n, "detail.threadOptions"),
          help: t(I18n, "detail.threadOptions"),
          disabled:
            busyDeleting ||
            isThreadActionBusy("stop") ||
            isThreadActionBusy("resolve") ||
            isThreadActionBusy("reopen") ||
            isThreadActionBusy("snooze") ||
            isThreadActionBusy("unsnooze"),
          menuTrigger: true,
          onPress: view.Handler(async () => {
            const items: MenuEntry[] = [
              {
                id: "open-tab",
                title: t(I18n, "detail.openInTab"),
                icon: "square-arrow-top-right",
              },
            ];

            if ((thread.prUrl || thread.prNumber) && onRefreshPrStatus) {
              items.push({
                id: "refresh-pr",
                title: t(I18n, "detail.refreshPr"),
                icon: "refresh",
              });
            }

            if (thread.status === "working") {
              items.push({
                id: "stop",
                title: t(I18n, "detail.stop"),
                icon: "stop",
              });
            }

            if (thread.status !== "resolved") {
              items.push({
                id: "resolve",
                title: t(I18n, "detail.resolve"),
                icon: "check",
              });
            } else {
              items.push({
                id: "reopen",
                title: t(I18n, "detail.reopen"),
                icon: "refresh",
              });
            }

            items.push({ kind: "separator" });
            if (thread.status !== "snoozed") {
              items.push({
                id: "snooze-30",
                title: t(I18n, "detail.snooze30"),
                icon: "clock",
              });
              items.push({
                id: "snooze-120",
                title: t(I18n, "detail.snooze120"),
                icon: "clock",
              });
              items.push({
                id: "snooze-720",
                title: t(I18n, "detail.snooze720"),
                icon: "clock",
              });
            } else {
              items.push({
                id: "unsnooze",
                title: t(I18n, "detail.unsnooze"),
                icon: "refresh",
              });
            }

            items.push({ kind: "separator" });
            items.push({
              id: "delete",
              title: t(I18n, "detail.deleteThread"),
              icon: "trash",
              danger: true,
            });

            const picked = await Menu.OpenAsync({
              anchorKey: menuAnchorKey,
              side: "bottom",
              align: "end",
              label: t(I18n, "detail.threadOptions"),
              items,
            });

            if (picked === "open-tab") {
              app.openThreadTab(thread);
            } else if (picked === "refresh-pr") {
              if (onRefreshPrStatus) {
                onRefreshPrStatus(snap.project.id, thread.id, sessionId);
              }
            } else if (picked === "stop") {
              callbacks?.onStopThread?.(thread.id, sessionId);
            } else if (picked === "resolve") {
              callbacks?.onResolveThread?.(thread.id, sessionId);
            } else if (picked === "reopen") {
              callbacks?.onReopenThread?.(thread.id, sessionId);
            } else if (picked === "snooze-30" || picked === "snooze-120" || picked === "snooze-720") {
              const minutes = picked === "snooze-30" ? 30 : picked === "snooze-120" ? 120 : 720;
              callbacks?.onSnoozeForMinutes?.(thread.id, minutes);
            } else if (picked === "unsnooze") {
              if (callbacks?.onUnsnoozeById) {
                callbacks.onUnsnoozeById(thread.id);
              } else {
                callbacks?.onUnsnoozeThread?.(thread, sessionId);
              }
            } else if (picked === "delete") {
              app.handleDeleteThread(thread, sessionId);
            }
          }),
        }),
      ]),
      ui.row({ w: "full", px: 10, pb: 6, align: "center", justify: "between", gap: 8 }, [
        ui.segmented({
          key: `thread-subtab-${thread.id}`,
          value: threadSubTab,
          showLabels: true,
          items: [
            { id: "chat", label: t(I18n, "detail.chat"), icon: "speech-bubble" },
            { id: "changes", label: changesLabel, icon: "code-lines" },
          ],
          onChange: view.Handler((ev) => {
            app.setThreadSubTab(ev.value === "changes" ? "changes" : "chat");
          }),
        }),
        ...(thread.tier
          ? [
              ui.badge({
                text: thread.tier,
                variant: "subtle",
              }),
            ]
          : []),
      ]),
      ui.divider(),
    ]);

  // ZONE 2 (chat): top banners + checklist, confirmed messages, live stream, cards, live status
  const bannersZone = (): UiNode | null => renderDetailBanners({
    view, app, snap, thread, sessionId, callbacks, timeline,
    combinedPermissions, combinedForms, hasStreamingText, streamingText,
    dayTimeLabel, activeLabel, elapsedSince, queuedLabel, unsnoozeBusy: actionBusy.unsnooze, nowMs,
  });
  const messagesZone = (): UiNode => renderDetailMessages({
    view, app, snap, thread, sessionId, callbacks, timeline,
    combinedPermissions, combinedForms, hasStreamingText, streamingText,
    dayTimeLabel, activeLabel, elapsedSince, queuedLabel, unsnoozeBusy: actionBusy.unsnooze,
  });
  const streamingZone = (): UiNode | null => renderDetailStreaming({
    view, app, snap, thread, sessionId, callbacks, timeline,
    combinedPermissions, combinedForms, hasStreamingText, streamingText,
    dayTimeLabel, activeLabel, elapsedSince, queuedLabel, unsnoozeBusy: actionBusy.unsnooze,
  });
  const cardsZone = (): UiNode | null => renderDetailCards({
    view, app, snap, thread, sessionId, callbacks, timeline,
    combinedPermissions, combinedForms, hasStreamingText, streamingText,
    dayTimeLabel, activeLabel, elapsedSince, queuedLabel, unsnoozeBusy: actionBusy.unsnooze,
  });
  const liveZone = (): UiNode | null => renderDetailLive({
    view, app, snap, thread, sessionId, callbacks, timeline,
    combinedPermissions, combinedForms, hasStreamingText, streamingText,
    dayTimeLabel, activeLabel, elapsedSince, queuedLabel, unsnoozeBusy: actionBusy.unsnooze,
  });
  // ZONE 3: Fixed bottom (floating #PR pill + compact composer + model selector)
  const composerZone = (): UiNode => {
    const busyModelNow = app.getSettingModelThreadId() === thread.id;
    const hasPrPill = Boolean(thread.prNumber || thread.prUrl || thread.prInfo);
    const prFill = getPrPillFill(thread.prInfo);
    const prColor = getPrStatusColor(thread.prInfo);
    const prTone = getPrStatusTone(thread.prInfo);
    const prBadgeText = formatPrBadgeText(thread.prNumber, thread.prInfo, I18n);
    const prHelpParts: string[] = [];
    if (thread.prInfo?.title) prHelpParts.push(thread.prInfo.title);
    if (thread.prUrl) {
      prHelpParts.push(thread.prUrl);
    } else if (thread.prNumber !== undefined) {
      prHelpParts.push(t(I18n, "detail.pullRequestNumber", { number: thread.prNumber }));
    } else {
      prHelpParts.push(t(I18n, "detail.pullRequest"));
    }
    const prHelpText = prHelpParts.join(" — ");
    return ui.col({ w: "full", shrink: false, fill: "bg-base" }, [
      ...(hasPrPill
        ? [
            ui.row({ w: "full", px: 10, pt: 6, pb: 4, align: "center", justify: "start" }, [
              ui.row(
                {
                  key: `pr-pill-${thread.id}`,
                  align: "center",
                  gap: 5,
                  px: 9,
                  py: 3,
                  radius: 12,
                  fill: prFill,
                  border: "border-weak",
                  borderWidth: 1,
                  ...(thread.prUrl ? { hover: "surface-hover" } : {}),
                  cursor: thread.prUrl ? "pointer" : "default",
                  help: prHelpText,
                  ...(thread.prUrl
                    ? {
                        onPress: view.Handler(() => {
                          const url = thread.prUrl;
                          if (url) Links.Open({ href: url, sessionId });
                        }),
                      }
                    : {}),
                },
                [
                  ui.icon(
                    "github",
                    prTone
                      ? { size: 12, tone: prTone }
                      : { size: 12, color: "icon-weak" },
                  ),
                  ui.text(prBadgeText, {
                    size: 11,
                    weight: "semibold",
                    color: prColor,
                    mono: true,
                    noWrap: true,
                    truncate: true,
                    maxW: 260,
                  }),
                  ...(thread.prUrl
                    ? [
                        ui.icon(
                          "arrow-up-right",
                          prTone
                            ? { size: 11, tone: prTone }
                            : { size: 11, color: "icon-weak" },
                        ),
                      ]
                    : []),
                ],
              ),
            ]),
          ]
        : []),
      ui.divider(),
      ui.col({ w: "full", px: 10, py: 8, gap: 6 }, [
        ui.row({ w: "full", align: "end", gap: 6 }, [
          ui.box({ grow: 1, shrink: true, minW: 0 }, [
            ui.field({
              key: `thread-reply-${thread.id}`,
              editor: replyEditor,
              placeholder: t(I18n, "detail.replyPlaceholder"),
              multiline: true,
              maxH: 96,
              onSubmit: view.Handler(() => app.submitThreadReply(thread, sessionId)),
            }),
          ]),
          ...(showStopAction
            ? [
                ui.button({
                  text: isThreadActionBusy("stop") ? t(I18n, "detail.stopping") : t(I18n, "detail.stop"),
                  icon: "stop",
                  size: "small",
                  variant: "outline",
                  disabled: isThreadActionBusy("stop"),
                  loading: isThreadActionBusy("stop"),
                  help: t(I18n, "detail.stopHelp"),
                  onPress: view.Handler(() => {
                    callbacks?.onStopThread?.(thread.id, sessionId);
                  }),
                }),
              ]
            : [
                ui.button({
                  text: t(I18n, "detail.send"),
                  icon: "arrow-up",
                  size: "small",
                  variant: "primary",
                  disabled: !canSend,
                  loading: sendingReply,
                  onPress: view.Handler(() => app.submitThreadReply(thread, sessionId)),
                }),
              ]),
        ]),
        ui.row({ w: "full", align: "center", justify: "between", gap: 8 }, [
          ui.row({ align: "center", gap: 6, grow: 1, shrink: true, minW: 0 }, [
            ui.row({ align: "center", gap: 4, shrink: false }, [
              ui.keybind({ keys: "Mod+Enter", help: t(I18n, "detail.sendMessage") }),
              ...(!thread.branch
                ? [ui.text(t(I18n, "detail.send"), { size: 10, color: "text-weaker", noWrap: true })]
                : []),
            ]),
            ...(thread.branch
              ? [
                  ui.row({ align: "center", gap: 4, grow: 1, shrink: true, minW: 0 }, [
                    ui.icon("branch", { size: 10, color: "icon-weaker", shrink: false }),
                    ui.text(thread.branch, {
                      size: 10,
                      color: "text-weaker",
                      mono: true,
                      noWrap: true,
                      truncate: true,
                      grow: 1,
                      shrink: true,
                      minW: 0,
                    }),
                  ]),
                ]
              : []),
          ]),
          ui.row(
            {
              key: modelAnchorKey,
              align: "center",
              gap: 4,
              px: 6,
              py: 3,
              radius: 5,
              hover: "surface-hover",
              cursor: busyModelNow ? "default" : "pointer",
              disabled: busyModelNow,
              menuTrigger: true,
              shrink: false,
              help: activeModelRef || t(I18n, "detail.selectThreadModel"),
              onPress: view.Handler(() =>
                app.openThreadModelPicker(
                  thread,
                  activeModelRef,
                  projectDefaultModel,
                  modelAnchorKey,
                  sessionId,
                ),
              ),
            },
            [
              busyModelNow
                ? ui.loader({ size: 10 })
                : ui.icon("models", { size: 11, color: "icon-weaker" }),
              ui.text(shortModelLabel, {
                size: 11,
                color: "text-weak",
                noWrap: true,
                truncate: true,
                maxW: 170,
              }),
              ui.icon("chevron-down", { size: 10, color: "icon-weaker" }),
            ],
          ),
        ]),
      ]),
    ]);
  };

  // Error card for a failed timeline load (replaces the goal fallback).
  const errorZone = (): UiNode | null => {
    if (!timeline.error || timeline.loading || timeline.messages.length > 0) return null;
    return ui.frame(
      {
        key: `timeline-error-${thread.id}`,
        direction: "col",
        w: "full",
        px: 10,
        py: 8,
        gap: 6,
        radius: 8,
        fill: "status-danger-bg",
        border: "border-weak",
        borderWidth: 1,
      },
      [
        ui.row({ align: "center", gap: 6 }, [
          ui.icon("circle-exclamation", { size: 12, tone: "danger", shrink: false }),
          ui.text(t(I18n, "detail.conversationLoadFailed"), {
            size: 12,
            weight: "semibold",
            color: "status-danger-strong",
            grow: 1,
            shrink: true,
            minW: 0,
          }),
        ]),
        ui.text(timeline.error, {
          size: 11,
          color: "text-weak",
          wrap: true,
          selectable: true,
        }),
        ui.row({ align: "center", gap: 6 }, [
          ui.button({
            key: `timeline-retry-${thread.id}`,
            text: t(I18n, "detail.retry"),
            icon: "refresh",
            size: "small",
            variant: "outline",
            onPress: view.Handler(() => callbacks?.onRetryTimeline?.(thread.id)),
          }),
        ]),
      ],
    );
  };

  const chatColumn = (): UiNode =>
    ui.col(
      {
        key: `thread-timeline-${thread.id}`,
        w: "full",
        grow: 1,
        shrink: true,
        minH: 0,
        scrollY: true,
        stickBottom: true,
        px: 12,
        py: 10,
        gap: 10,
      },
      [
        view.Memo(
          `thread-banners-${thread.id}`,
          detailBannersKey({
            threadId: thread.id,
            sessionId,
            status: thread.status,
            waitingReason: thread.waitingReason ?? "",
            collisionsDigest: collisionsDigest(thread),
            rateLimitedUntil: thread.rateLimitedUntil ?? 0,
            snoozedUntil: thread.snoozedUntil ?? 0,
            snoozeNote: thread.snoozeNote ?? "",
            queuedLabel,
            todosDigest: todosSignature(timeline.todos),
            permissionsCount: combinedPermissions.length,
            formsCount: combinedForms.length,
            actionBusy: actionBusyDigest,
            liveElapsedTick,
            nowMs,
          locale: localeId(I18n),
          }),
          bannersZone,
        ),
        view.Memo(
          `thread-error-${thread.id}`,
          detailErrorKey({
            threadId: thread.id,
            error: timeline.error ?? "",
            loading: timeline.loading,
            hasMessages: timeline.messages.length > 0,
          locale: localeId(I18n),
          }),
          errorZone,
        ),
        view.Memo(
          `thread-messages-${thread.id}`,
          detailMessagesKey({
            threadId: thread.id,
            messagesSignature: cachedMessagesSignature(thread.id, timeline.messages),
            loading: timeline.loading,
            loaded: timeline.loaded,
            error: timeline.error ?? "",
            hasStreamingText,
            lastReportedSummary: thread.lastReportedSummary ?? "",
            goal: thread.goal ?? "",
            dayTimeLabel,
          locale: localeId(I18n),
          }),
          messagesZone,
        ),
        view.Memo(
          `thread-streaming-${thread.id}`,
          detailStreamingKey({ threadId: thread.id, streamingText, locale: localeId(I18n) }),
          streamingZone,
        ),
        ...(timeline.sessionMissing && !timeline.error
          ? [
              ui.row({ key: `session-archived-${thread.id}`, w: "full", align: "center", gap: 6, py: 2 }, [
                ui.icon("info", { size: 11, color: "icon-weaker" }),
                ui.text(t(I18n, "detail.sessionArchived"), {
                  size: 11,
                  color: "text-weaker",
                  wrap: true,
                }),
              ]),
            ]
          : []),
        view.Memo(
          `thread-cards-${thread.id}`,
          detailCardsKey({
            threadId: thread.id,
            sessionId,
            permissionsDigest: permissionsDigest(combinedPermissions),
            formsDigest: formsDigest(combinedForms),
            pendingPermissionBusy: permissionBusyDigest,
          locale: localeId(I18n),
          }),
          cardsZone,
        ),
        view.Memo(
          `thread-live-${thread.id}`,
          detailLiveKey({
            threadId: thread.id,
            status: thread.status,
            activeLabel,
            elapsedSince,
            liveElapsedTick,
          locale: localeId(I18n),
          }),
          liveZone,
        ),
      ],
    );

  const canSend = !sendingReply && hasReplyText;
  const showStopAction = thread.status === "working" && !hasReplyText;

  return ui.col({ w: "full", h: "full", fill: "bg-base" }, [
    view.Memo(
      `thread-header-${thread.id}`,
      detailHeaderKey({
        threadId: thread.id,
        sessionId,
        title: thread.title,
        status: thread.status,
        tier: thread.tier ?? "",
        threadSubTab,
        changesLabel,
        busyDeleting,
        prDigest: prDigestValue,
        actionBusy: actionBusyDigest,
      locale: localeId(I18n),
      }),
      headerZone,
    ),
    ...(threadSubTab === "changes"
      ? [
          view.Memo(
            `thread-changes-${thread.id}`,
            detailChangesKey({
              threadId: thread.id,
              sessionId: thread.sessionID,
              diffRevision: app.getDiffRevision(),
              diffMode: Diff.Mode(),
              sessionMissing: timeline.sessionMissing,
            locale: localeId(I18n),
            }),
            () => renderThreadChangesView(view, app, thread, timeline.sessionMissing),
          ),
        ]
      : [chatColumn()]),
    view.Memo(
      `thread-composer-${thread.id}`,
      detailComposerKey({
        threadId: thread.id,
        sessionId,
        status: thread.status,
        hasReplyText,
        sendingReply,
        branch: thread.branch ?? "",
        activeModelRef,
        projectDefaultModel,
        shortModelLabel,
        busyModel,
        prDigest: prDigestValue,
        actionBusy: actionBusyDigest,
      locale: localeId(I18n),
      }),
      composerZone,
    ),
  ]);
}
