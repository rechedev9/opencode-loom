import ui from "@opencode/ui";
import { LABEL_MUTED, TEXT_HINT } from "./constants";
import { renderChecklistCard, renderCollisionsBanner, renderFormCard, renderPermissionCard } from "./thread-cards";
import { renderThreadChangesView } from "./thread-changes";
import { emptyTimelineState, formatCountdown, formatDayTimeHeader, formatElapsedTime, formatPrBadgeText, formatQueuedLabel, formatRelativeTime, formatShortModelName, formatSnoozedUntilLabel, getPrPillFill, getPrStatusColor, getPrStatusTone, statusIcon } from "./format";
import { formatModelRef } from "./parsers-common";
import { extractPendingForms, extractPendingPermissions, mergePendingForms, mergePermissions } from "./parsers-threads";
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
  const { Server, Models, Menu, Links, Diff, System, Toast } = app.services;
  const { replyEditor } = app.editors;
  const onRefreshPrStatus = callbacks?.onRefreshPrStatus ?? app.onRefreshPrStatus;

  const timeline = app.timelinesByThread.get(thread.id) ?? emptyTimelineState();
  const combinedPermissions = mergePermissions(
    extractPendingPermissions(thread),
    timeline.pendingPermissions,
  );
  const combinedForms = mergePendingForms(
    extractPendingForms(thread),
    timeline.pendingForms ?? [],
  );
  const projectDefaultModel = formatModelRef(snap.project.threadModel);
  const activeModelRef =
    formatModelRef(thread.model) || timeline.model || projectDefaultModel;
  const modelCatalog = Models.List();
  const shortModelLabel = formatShortModelName(activeModelRef, modelCatalog);
  const modelAnchorKey = `thread-model-btn-${thread.id}`;
  const menuAnchorKey = `thread-more-menu-${thread.id}`;

  const threadSubTab = app.getThreadSubTab();
  const diffSummary = thread.sessionID ? Diff.Summary(thread.sessionID) : null;
  const changedFilesCount = diffSummary ? diffSummary.files : 0;
  const changesLabel =
    changedFilesCount > 0 ? `Cambios (${changedFilesCount})` : "Cambios";

  const timelineNodes: UiNode[] = [];
  const streamingText = timeline.streamingText ?? "";
  const hasStreamingText = streamingText.trim().length > 0;
  const firstMsgTimestamp =
    timeline.messages.find((item) => item.createdAt !== undefined && item.createdAt > 0)
      ?.createdAt ??
    (thread.createdAt > 0 ? thread.createdAt : thread.updatedAt);
  const dayTimeLabel = formatDayTimeHeader(firstMsgTimestamp);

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
                ui.text("Tú", { size: 11, weight: "semibold", color: "text-muted" }),
                ...(msg.createdAt
                  ? [
                      ui.text(formatRelativeTime(msg.createdAt), {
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
                        label: "Copiar respuesta",
                        help: "Copiar respuesta",
                        onPress: view.Handler(() => {
                          System.CopyText(messageText);
                          Toast.Info("Respuesta copiada");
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
    if (timeline.loading && !timeline.loaded) {
      timelineNodes.push(
        ui.row({ w: "full", align: "center", gap: 8, py: 6 }, [
          ui.loader({ size: 12 }),
          ui.text("Cargando conversación...", TEXT_HINT),
        ]),
      );
    }

    if (thread.lastReportedSummary) {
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
            ui.text("Último resumen", LABEL_MUTED),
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
            ui.text("Objetivo del hilo", LABEL_MUTED),
            ui.text(thread.goal || "Sin mensajes recientes todavía.", {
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

  if (hasStreamingText) {
    timelineNodes.push(
      ui.col({ key: `streaming-${thread.id}`, w: "full", gap: 4, py: 2 }, [
        ui.markdown({
          key: `streaming-md-${thread.id}`,
          source: streamingText,
          streaming: true,
          size: 12,
          selectable: true,
        }),
      ]),
    );
  }

  if (timeline.sessionMissing) {
    timelineNodes.push(
      ui.row({ key: `session-archived-${thread.id}`, w: "full", align: "center", gap: 6, py: 2 }, [
        ui.icon("info", { size: 11, color: "icon-weaker" }),
        ui.text("Sesión archivada · escribe abajo para continuar este hilo.", {
          size: 11,
          color: "text-weaker",
          wrap: true,
        }),
      ]),
    );
  }

  const sendingReply = app.isSendingReply();
  const hasReplyText = replyEditor.Text().trim().length > 0;
  const canSend = !sendingReply && hasReplyText;
  const showStopAction = thread.status === "working" && !hasReplyText;
  const activeLabel =
    timeline.activeToolLabel ||
    timeline.activeStep?.label ||
    thread.subtitle ||
    "Trabajando...";
  const elapsedSince =
    timeline.streamingStartedAt ??
    timeline.activeStep?.startedAt ??
    thread.updatedAt;
  const busyModel = app.getSettingModelThreadId() === thread.id;
  const busyDeleting = app.getDeletingThreadId() === thread.id;
  const hasPrPill = Boolean(thread.prNumber || thread.prUrl || thread.prInfo);
  const prFill = getPrPillFill(thread.prInfo);
  const prColor = getPrStatusColor(thread.prInfo);
  const prTone = getPrStatusTone(thread.prInfo);
  const prBadgeText = formatPrBadgeText(thread.prNumber, thread.prInfo);
  const prHelpParts: string[] = [];
  if (thread.prInfo?.title) prHelpParts.push(thread.prInfo.title);
  if (thread.prUrl) {
    prHelpParts.push(thread.prUrl);
  } else if (thread.prNumber !== undefined) {
    prHelpParts.push(`Pull Request #${thread.prNumber}`);
  } else {
    prHelpParts.push("Pull Request");
  }
  const prHelpText = prHelpParts.join(" — ");

  return ui.col({ w: "full", h: "full", fill: "bg-base" }, [
    // ZONE 1: Fixed slim header + compact Chat | Cambios bar
    ui.col({ w: "full", shrink: false }, [
      ui.row({ w: "full", px: 8, py: 7, align: "center", justify: "between", gap: 6 }, [
        ui.row({ align: "center", gap: 6, grow: 1, shrink: true, minW: 0 }, [
          ui.iconButton({
            icon: "chevron-left",
            size: "small",
            variant: "ghost",
            label: "Volver a hilos",
            help: "Volver a la lista de hilos",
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
          label: "Opciones del hilo",
          help: "Opciones del hilo",
          disabled: busyDeleting,
          menuTrigger: true,
          onPress: view.Handler(async () => {
            const items: MenuEntry[] = [
              {
                id: "open-tab",
                title: "Abrir en pestaña",
                icon: "square-arrow-top-right",
              },
            ];

            if ((thread.prUrl || thread.prNumber) && onRefreshPrStatus) {
              items.push({
                id: "refresh-pr",
                title: "Actualizar estado de PR",
                icon: "refresh",
              });
            }

            if (thread.status === "working") {
              items.push({
                id: "stop",
                title: "Parar",
                icon: "stop",
              });
            }

            if (thread.status !== "resolved") {
              items.push({
                id: "resolve",
                title: "Resolver",
                icon: "check",
              });
            } else {
              items.push({
                id: "reopen",
                title: "Reabrir",
                icon: "refresh",
              });
            }

            items.push({ kind: "separator" });
            if (thread.status !== "snoozed") {
              items.push({
                id: "snooze-30",
                title: "Posponer 30 min",
                icon: "clock",
              });
              items.push({
                id: "snooze-120",
                title: "Posponer 2 horas",
                icon: "clock",
              });
              items.push({
                id: "snooze-720",
                title: "Posponer hasta mañana (12h)",
                icon: "clock",
              });
            } else {
              items.push({
                id: "unsnooze",
                title: "Despertar ahora",
                icon: "refresh",
              });
            }

            items.push({ kind: "separator" });
            items.push({
              id: "delete",
              title: "Borrar hilo",
              icon: "trash",
              danger: true,
            });

            const picked = await Menu.OpenAsync({
              anchorKey: menuAnchorKey,
              side: "bottom",
              align: "end",
              label: "Opciones del hilo",
              items,
            });

            if (picked === "open-tab") {
              app.openThreadTab(thread);
            } else if (picked === "refresh-pr") {
              if (onRefreshPrStatus) {
                onRefreshPrStatus(snap.project.id, thread.id, sessionId);
              }
            } else if (picked === "stop") {
              await Server.RpcAsync("projects", "stopThread", { threadID: thread.id });
              app.refreshAll(sessionId);
            } else if (picked === "resolve") {
              await Server.RpcAsync("projects", "setThreadStatus", {
                threadID: thread.id,
                status: "resolved",
                subtitle: "Resuelto",
              });
              app.refreshAll(sessionId);
            } else if (picked === "reopen") {
              await Server.RpcAsync("projects", "setThreadStatus", {
                threadID: thread.id,
                status: "idle",
                subtitle: "Reabierto",
              });
              app.refreshAll(sessionId);
            } else if (picked === "snooze-30" || picked === "snooze-120" || picked === "snooze-720") {
              const minutes = picked === "snooze-30" ? 30 : picked === "snooze-120" ? 120 : 720;
              if (callbacks?.onSnoozeForMinutes) {
                callbacks.onSnoozeForMinutes(thread.id, minutes);
              } else {
                await Server.RpcAsync("projects", "snoozeThread", {
                  threadID: thread.id,
                  durationMinutes: minutes,
                });
                app.refreshAll(sessionId);
              }
            } else if (picked === "unsnooze") {
              if (callbacks?.onUnsnoozeById) {
                callbacks.onUnsnoozeById(thread.id);
              } else if (callbacks?.onUnsnoozeThread) {
                callbacks.onUnsnoozeThread(thread, sessionId);
              } else {
                await Server.RpcAsync("projects", "unsnoozeThread", {
                  threadID: thread.id,
                });
                app.refreshAll(sessionId);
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
            { id: "chat", label: "Chat", icon: "speech-bubble" },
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
    ]),

    // ZONE 2: Either Chat timeline OR native Changes diff view
    ...(threadSubTab === "changes"
      ? [renderThreadChangesView(view, app, thread, timeline.sessionMissing)]
      : [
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
              ...(thread.status === "waiting_on_you" &&
              thread.waitingReason &&
              combinedPermissions.length === 0 &&
              combinedForms.length === 0
                ? [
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
                        ui.text(thread.waitingReason, {
                          size: 11,
                          color: "text-strong",
                          wrap: true,
                          grow: 1,
                          shrink: true,
                          minW: 0,
                        }),
                      ],
                    ),
                  ]
                : []),
              ...(thread.collisions && thread.collisions.length > 0
                ? [renderCollisionsBanner(view, app, snap, thread, callbacks)]
                : []),
              ...(thread.rateLimitedUntil && thread.rateLimitedUntil > Date.now()
                ? [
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
                          `Esperando reset de cuota... (${formatCountdown(thread.rateLimitedUntil)})`,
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
                  ]
                : []),
              ...(thread.status === "snoozed"
                ? [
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
                            ui.text(formatSnoozedUntilLabel(thread.snoozedUntil), {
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
                          text: "Despertar ahora",
                          size: "small",
                          variant: "outline",
                          onPress: view.Handler(() => {
                            if (callbacks?.onUnsnoozeById) {
                              callbacks.onUnsnoozeById(thread.id);
                            } else if (callbacks?.onUnsnoozeThread) {
                              callbacks.onUnsnoozeThread(thread, sessionId);
                            } else {
                              task.spawn(async () => {
                                await Server.RpcAsync("projects", "unsnoozeThread", {
                                  threadID: thread.id,
                                });
                                app.refreshAll(sessionId);
                              });
                            }
                          }),
                        }),
                      ],
                    ),
                  ]
                : []),
              ...(thread.status === "queued"
                ? [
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
                        ui.text(formatQueuedLabel(thread, snap.threads), {
                          size: 11,
                          color: "text-weak",
                          wrap: true,
                          grow: 1,
                          shrink: true,
                          minW: 0,
                        }),
                      ],
                    ),
                  ]
                : []),
              ...(timeline.todos.length > 0 ? [renderChecklistCard(timeline.todos)] : []),
              ...timelineNodes,
              ...combinedPermissions.map((perm) =>
                renderPermissionCard(view, app, thread.id, perm, sessionId, false),
              ),
              ...combinedForms.map((form) =>
                renderFormCard(view, app, thread.id, form, sessionId, false, callbacks),
              ),
              ...(thread.status === "working"
                ? [
                    ui.row(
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
                        ui.text(formatElapsedTime(elapsedSince), {
                          size: 11,
                          color: "text-weaker",
                          tabular: true,
                          noWrap: true,
                          shrink: false,
                        }),
                      ],
                    ),
                  ]
                : []),
            ],
          ),
        ]),

    // ZONE 3: Fixed bottom (floating #PR pill + compact composer + model selector)
    ui.col({ w: "full", shrink: false, fill: "bg-base" }, [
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
              placeholder: "Responder en el hilo...",
              multiline: true,
              maxH: 96,
              onSubmit: view.Handler(() => app.submitThreadReply(thread, sessionId)),
            }),
          ]),
          ...(showStopAction
            ? [
                ui.button({
                  text: "Parar",
                  icon: "stop",
                  size: "small",
                  variant: "outline",
                  help: "Detener ejecución del hilo",
                  onPress: view.Handler(() => {
                    task.spawn(async () => {
                      await Server.RpcAsync("projects", "stopThread", {
                        threadID: thread.id,
                      });
                      app.refreshAll(sessionId);
                    });
                  }),
                }),
              ]
            : [
                ui.button({
                  text: sendingReply ? "..." : "Enviar",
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
              ui.keybind({ keys: "Mod+Enter", help: "Enviar mensaje" }),
              ...(!thread.branch
                ? [ui.text("Enviar", { size: 10, color: "text-weaker", noWrap: true })]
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
              cursor: busyModel ? "default" : "pointer",
              disabled: busyModel,
              menuTrigger: true,
              shrink: false,
              help: activeModelRef || "Seleccionar modelo del hilo",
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
              busyModel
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
    ]),
  ]);
}
