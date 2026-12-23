import ui from "@opencode/ui";
import {
  GROUP_ORDER,
  LABEL_FIELD,
  LABEL_MUTED,
  TEXT_HINT,
  emptyTimelineState,
  extractPendingPermissions,
  formatCountdown,
  formatElapsedTime,
  formatModelRef,
  formatPrBadgeText,
  formatRelativeTime,
  formatShortModelName,
  getPrPillFill,
  getPrStatusColor,
  getPrStatusTone,
  isModelTier,
  mergePermissions,
  renderEmptyState,
  statusIcon,
} from "./helpers";
import type {
  FileCollisionWarning,
  ListDensity,
  ModelTier,
  PendingPermission,
  ProjectSnapshot,
  ProjectsApp,
  ThreadPrInfo,
  ThreadRecord,
  ThreadViewCallbacks,
  TimelineTodo,
} from "./types";

export interface ThreadViewActions extends ThreadViewCallbacks {
  onSnoozeForMinutes?: (threadId: string, minutes: number) => void;
  onUnsnoozeById?: (threadId: string) => void;
}

const expandedGroups = new Set<string>();

function formatSnoozedUntilLabel(snoozedUntil?: number): string {
  if (!snoozedUntil || !Number.isFinite(snoozedUntil)) return "Pospuesto";
  const d = new Date(snoozedUntil);
  const hh = d.getHours();
  const mm = d.getMinutes();
  const timeStr = `${hh < 10 ? `0${hh}` : String(hh)}:${mm < 10 ? `0${mm}` : String(mm)}`;
  const countdown = formatCountdown(snoozedUntil);
  return countdown && countdown !== "ahora"
    ? `Pospuesto hasta ${timeStr} (${countdown})`
    : `Pospuesto hasta ${timeStr}`;
}

function formatQueuedLabel(thread: ThreadRecord, allThreads: ThreadRecord[]): string {
  const deps = thread.dependsOn ?? [];
  if (deps.length === 0) return "En cola esperando turno";
  const names = deps.map((depId) => {
    const match = allThreads.find((t) => t.id === depId);
    return match ? match.title : depId;
  });
  return `En cola · esperando a: ${names.join(", ")}`;
}

function renderCollisionsBanner(
  view: View,
  app: ProjectsApp,
  snap: ProjectSnapshot,
  thread: ThreadRecord,
  callbacks?: ThreadViewActions,
): UiNode {
  const collisions: FileCollisionWarning[] = thread.collisions ?? [];
  const primary = collisions[0];
  const rivalThread = primary
    ? snap.threads.find((item) => item.id === primary.otherThreadID)
    : undefined;
  const resolveCollision = callbacks?.onResolveCollision ?? app.onResolveCollision;

  return ui.frame(
    {
      key: `collisions-${thread.id}`,
      direction: "col",
      w: "full",
      px: 10,
      py: 7,
      gap: 5,
      radius: 6,
      fill: "status-warning-bg",
      border: "border-weak",
      borderWidth: 1,
    },
    [
      ui.row({ align: "center", gap: 6 }, [
        ui.icon("warning", { size: 12, tone: "warning", shrink: false }),
        ui.text(
          collisions.length === 1
            ? "Colisión de archivo detectada"
            : `${collisions.length} colisiones de archivos detectadas`,
          {
            size: 11,
            weight: "semibold",
            color: "status-warning",
          },
        ),
      ]),
      ...collisions.map((col, idx) =>
        ui.row(
          {
            key: `collision-${thread.id}-${idx}-${col.otherThreadID}`,
            w: "full",
            align: "center",
            justify: "between",
            gap: 6,
          },
          [
            ui.text(col.filePath, {
              size: 11,
              color: "text-strong",
              mono: true,
              noWrap: true,
              truncate: true,
              grow: 1,
              shrink: true,
              minW: 0,
            }),
            ui.text(`↔ ${col.otherThreadTitle}`, {
              size: 11,
              color: "status-danger",
              noWrap: true,
              truncate: true,
              maxW: 160,
              shrink: false,
            }),
          ],
        ),
      ),
      ...(primary
        ? [
            ui.row({ w: "full", align: "center", gap: 4, pt: 2, wrap: true }, [
              ui.button({
                text: "Esperar al hermano",
                icon: "clock",
                size: "small",
                variant: "outline",
                onPress: view.Handler(() => {
                  if (resolveCollision) {
                    resolveCollision(thread.id, "wait", primary.otherThreadID);
                  }
                }),
              }),
              ui.button({
                text: "Aislar en worktree",
                icon: "branch",
                size: "small",
                variant: "outline",
                onPress: view.Handler(() => {
                  if (resolveCollision) {
                    resolveCollision(thread.id, "isolate", primary.otherThreadID);
                  }
                }),
              }),
              ui.button({
                text: "Abrir rival",
                icon: "square-arrow-top-right",
                size: "small",
                variant: "ghost",
                disabled: !rivalThread,
                help: rivalThread
                  ? `Abrir "${rivalThread.title}"`
                  : "El hilo rival ya no está en este proyecto",
                onPress: view.Handler(() => {
                  if (rivalThread) {
                    app.openThreadInPanel(rivalThread);
                  }
                }),
              }),
              ui.button({
                text: "Ignorar",
                size: "small",
                variant: "ghost-muted",
                onPress: view.Handler(() => {
                  if (resolveCollision) {
                    resolveCollision(thread.id, "dismiss", primary.otherThreadID);
                  }
                }),
              }),
            ]),
          ]
        : []),
    ],
  );
}

export function renderPermissionCard(
  view: View,
  app: ProjectsApp,
  threadID: string,
  perm: PendingPermission,
  sessionId: string,
  compact: boolean,
): UiNode {
  const busy = app.pendingPermissionBusy.has(perm.requestID);
  return ui.frame(
    {
      key: `perm-${threadID}-${perm.requestID}`,
      direction: "col",
      w: "full",
      px: compact ? 8 : 10,
      py: compact ? 6 : 8,
      gap: 6,
      radius: 6,
      fill: "status-warning-bg",
      border: "border-weak",
      borderWidth: 1,
    },
    [
      ui.row({ w: "full", align: "center", gap: 6 }, [
        ui.icon("shield", { size: 12, tone: "warning" }),
        ui.text(perm.title, {
          size: 11,
          weight: "semibold",
          color: "text-strong",
          noWrap: true,
          truncate: true,
          grow: 1,
          shrink: true,
          minW: 0,
        }),
      ]),
      ...(perm.detail
        ? [
            ui.text(perm.detail, {
              size: 11,
              color: "text-base",
              mono: true,
              maxLines: compact ? 2 : 4,
            }),
          ]
        : []),
      ui.row({ w: "full", align: "center", gap: 6 }, [
        ui.button({
          text: busy ? "..." : "Aprobar",
          icon: "check",
          size: "small",
          variant: "primary",
          disabled: busy,
          onPress: view.Handler(() =>
            app.handleReplyPermission(threadID, perm.requestID, "once", sessionId),
          ),
        }),
        ui.button({
          text: "Denegar",
          icon: "close",
          size: "small",
          variant: "ghost",
          disabled: busy,
          onPress: view.Handler(() =>
            app.handleReplyPermission(threadID, perm.requestID, "reject", sessionId),
          ),
        }),
      ]),
    ],
  );
}

export function renderChecklistCard(todos: TimelineTodo[]): UiNode {
  const completedCount = todos.filter((item) => item.status === "completed").length;
  return ui.frame(
    {
      key: "thread-checklist-card",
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
      ui.row({ w: "full", align: "center", justify: "between", gap: 6 }, [
        ui.row({ align: "center", gap: 5 }, [
          ui.icon("checklist", { size: 12, color: "icon-weak" }),
          ui.text("Pasos", LABEL_MUTED),
        ]),
        ui.text(`${completedCount}/${todos.length}`, {
          size: 11,
          color: "text-faint",
          tabular: true,
          noWrap: true,
        }),
      ]),
      ui.col({ w: "full", gap: 5 }, [
        ...todos.map((item) => {
          const indicator =
            item.status === "completed"
              ? ui.icon("circle-check", { size: 13, tone: "success" })
              : item.status === "in_progress"
                ? ui.loader({ size: 12 })
                : item.status === "cancelled"
                  ? ui.icon("circle-x", { size: 13, color: "icon-weaker" })
                  : ui.box({
                      w: 11,
                      h: 11,
                      mt: 2,
                      radius: 6,
                      border: "icon-weaker",
                      borderWidth: 1,
                      shrink: false,
                    });

          return ui.row({ key: item.id, w: "full", align: "start", gap: 7 }, [
            ui.box({ pt: 1, shrink: false }, [indicator]),
            ui.text(item.content, {
              size: 12,
              weight: item.status === "in_progress" ? "medium" : "regular",
              color:
                item.status === "in_progress"
                  ? "text-strong"
                  : item.status === "cancelled"
                    ? "text-weaker"
                    : "text-weak",
              wrap: true,
              grow: 1,
              shrink: true,
              minW: 0,
            }),
          ]);
        }),
      ]),
    ],
  );
}

function renderChangesEmptyState(
  view: View,
  app: ProjectsApp,
  opts: { icon: IconName; title: string; body: string },
): UiNode {
  return ui.col({ w: "full", grow: 1, shrink: true, minH: 0, center: true }, [
    renderEmptyState({
      icon: opts.icon,
      title: opts.title,
      body: opts.body,
      actionLabel: "Volver al chat",
      actionIcon: "speech-bubble",
      onAction: view.Handler(() => app.setThreadSubTab("chat")),
    }),
  ]);
}

function renderThreadChangesView(
  view: View,
  app: ProjectsApp,
  thread: ThreadRecord,
  sessionMissing: boolean,
): UiNode {
  const { Diff } = app.services;
  if (!thread.sessionID || sessionMissing) {
    return renderChangesEmptyState(view, app, {
      icon: "code-lines",
      title: "Sin cambios todavía",
      body: "Cuando este hilo modifique archivos aparecerán aquí para revisarlos.",
    });
  }

  const doc = app.getOrCreateThreadDiff(thread.sessionID);
  if (!doc) {
    return renderChangesEmptyState(view, app, {
      icon: "code-lines",
      title: "Sin cambios todavía",
      body: "Cuando este hilo modifique archivos aparecerán aquí para revisarlos.",
    });
  }

  const status = doc.Status();
  const files = doc.Files();
  const isLoading = doc.Loading();

  if (isLoading && status === "loading" && files.length === 0) {
    return ui.col(
      { w: "full", grow: 1, shrink: true, minH: 0, center: true, pad: 24, gap: 8 },
      [
        ui.loader({ size: 16 }),
        ui.text("Cargando cambios...", TEXT_HINT),
      ],
    );
  }

  if (status === "error" || status === "offline") {
    return ui.col(
      { w: "full", grow: 1, shrink: true, minH: 0, center: true, pad: 24, gap: 10 },
      [
        ui.icon("circle-exclamation", { size: 18, tone: "warning" }),
        ui.text(doc.Error() ?? "No se pudieron cargar los cambios", {
          size: 12,
          color: "text-weak",
          textAlign: "center",
          wrap: true,
        }),
        ui.button({
          text: "Reintentar",
          icon: "refresh",
          size: "small",
          variant: "outline",
          onPress: view.Handler(() => doc.Retry()),
        }),
      ],
    );
  }

  if (status === "no-vcs") {
    return renderChangesEmptyState(view, app, {
      icon: "branch",
      title: "Este directorio no usa Git",
      body: "Los diffs de código aparecen cuando el hilo trabaja dentro de un repositorio Git.",
    });
  }

  if (files.length === 0) {
    return renderChangesEmptyState(view, app, {
      icon: "code-lines",
      title: "Sin cambios todavía",
      body: "Cuando este hilo modifique archivos aparecerán aquí para revisarlos.",
    });
  }

  return ui.col(
    {
      key: `thread-diff-wrap-${thread.id}-${doc.Version()}`,
      w: "full",
      grow: 1,
      shrink: true,
      minH: 0,
      scrollY: true,
    },
    [
      ui.diffView({
        key: `thread-diff-${thread.id}`,
        diff: doc,
        mode: Diff.Mode(),
        list: true,
        w: "full",
        grow: 1,
        shrink: true,
        minH: 0,
      }),
    ],
  );
}

function renderPrListIndicator(prInfo?: ThreadPrInfo): UiNode[] {
  if (!prInfo) return [];
  if (prInfo.state === "MERGED") {
    return [
      ui.text("merged", {
        size: 10,
        color: "text-muted",
        mono: true,
        noWrap: true,
      }),
    ];
  }
  if (prInfo.state === "CLOSED") {
    return [
      ui.text("cerrada", {
        size: 10,
        color: "text-muted",
        mono: true,
        noWrap: true,
      }),
    ];
  }
  if (prInfo.checkStatus === "passing") {
    return [ui.icon("circle-check", { size: 11, tone: "success" })];
  }
  if (prInfo.checkStatus === "failing") {
    return [ui.icon("circle-exclamation", { size: 11, tone: "danger" })];
  }
  if (prInfo.checkStatus === "pending") {
    return [ui.icon("clock", { size: 11, tone: "warning" })];
  }
  return [];
}

export function renderThreadDetail(
  view: View,
  app: ProjectsApp,
  snap: ProjectSnapshot,
  thread: ThreadRecord,
  sessionId: string,
  callbacks?: ThreadViewActions,
): UiNode {
  const { Server, Models, Menu, Links, Diff } = app.services;
  const { replyEditor } = app.editors;
  const onRefreshPrStatus = callbacks?.onRefreshPrStatus ?? app.onRefreshPrStatus;

  const timeline = app.timelinesByThread.get(thread.id) ?? emptyTimelineState();
  const combinedPermissions = mergePermissions(
    extractPendingPermissions(thread),
    timeline.pendingPermissions,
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
        timelineNodes.push(
          ui.col({ key: msg.id, w: "full", gap: 4, py: 2 }, [
            ...(msg.tools.length > 0
              ? [
                  ui.row({ align: "center", gap: 4, wrap: true }, [
                    ui.icon("code", { size: 11, color: "icon-weaker" }),
                    ui.text(msg.tools.join(" · "), {
                      size: 10,
                      color: "text-weaker",
                      mono: true,
                    }),
                  ]),
                ]
              : []),
            ...(msg.text
              ? [
                  ui.markdown({
                    source: msg.text,
                    size: 12,
                    selectable: true,
                  }),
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
              combinedPermissions.length === 0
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
                  hover: thread.prUrl ? "surface-hover" : undefined,
                  cursor: thread.prUrl ? "pointer" : "default",
                  help: prHelpText,
                  onPress: thread.prUrl
                    ? view.Handler(() => {
                        const url = thread.prUrl;
                        if (url) Links.Open({ href: url, sessionId });
                      })
                    : undefined,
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

function renderCompactPrBadge(prLabel: string, prInfo?: ThreadPrInfo): UiNode {
  let variant: "neutral" | "accent" | "subtle" | "warning" | "danger" | "success" = "subtle";
  let icon: IconName | undefined;
  if (prInfo && prInfo.state === "OPEN") {
    if (prInfo.checkStatus === "passing") {
      variant = "success";
      icon = "circle-check";
    } else if (prInfo.checkStatus === "failing") {
      variant = "danger";
      icon = "circle-exclamation";
    } else if (prInfo.checkStatus === "pending") {
      variant = "warning";
      icon = "clock";
    }
  }
  return ui.badge({
    text: prLabel,
    variant,
    ...(icon ? { icon } : {}),
    mono: true,
  });
}

export function renderThreadsList(
  view: View,
  app: ProjectsApp,
  snap: ProjectSnapshot,
  filterText: string,
  sessionId: string,
  callbacks?: ThreadViewActions,
): UiNode[] {
  const cleaningMode = app.getCleaningMode();
  const density: ListDensity =
    callbacks?.getListDensity?.() ?? app.getListDensity?.() ?? "comfortable";
  const isCompact = density === "compact";
  const query = filterText.trim().toLowerCase();
  const filteredThreads = query
    ? snap.threads.filter((t) => {
        const prStr = t.prNumber !== undefined ? `#${t.prNumber}` : "";
        return (
          t.title.toLowerCase().includes(query) ||
          t.subtitle.toLowerCase().includes(query) ||
          (t.goal ?? "").toLowerCase().includes(query) ||
          (t.waitingReason ?? "").toLowerCase().includes(query) ||
          (t.branch ?? "").toLowerCase().includes(query) ||
          prStr.includes(query)
        );
      })
    : snap.threads;

  const nodes: UiNode[] = [];

  if (snap.project.artifacts.length > 0 && !query) {
    nodes.push(
      ui.col({ key: "threads-artifacts-strip", w: "full", gap: 5, pb: 4 }, [
        ui.text(`Artefactos (${snap.project.artifacts.length})`, LABEL_MUTED),
        ui.row({ w: "full", align: "center", gap: 5, wrap: true }, [
          ...snap.project.artifacts.map((artifact) =>
            ui.row(
              {
                key: `strip-artifact-${artifact.id}`,
                align: "center",
                gap: 5,
                px: 8,
                py: 3,
                radius: 10,
                fill: "surface-1",
                hover: "surface-hover",
                press: "surface-press",
                border: "border-weak",
                borderWidth: 1,
                cursor: "pointer",
                help: artifact.summary
                  ? `${artifact.title} — ${artifact.summary}`
                  : artifact.path,
                onPress: view.Handler(() => {
                  if (callbacks?.onPreviewArtifact) {
                    callbacks.onPreviewArtifact(artifact, snap.project.id, sessionId);
                  } else {
                    app.handleOpenContextTarget(
                      artifact.path,
                      "file",
                      snap.project.directory,
                      sessionId,
                    );
                  }
                }),
              },
              [
                ui.icon("file-document", { size: 11, color: "icon-weak", shrink: false }),
                ui.text(artifact.title, {
                  size: 11,
                  weight: "medium",
                  color: "text-strong",
                  noWrap: true,
                  truncate: true,
                  maxW: 165,
                }),
              ],
            ),
          ),
        ]),
      ]),
    );
  }

  for (const group of GROUP_ORDER) {
    const items = filteredThreads.filter((t) => t.status === group.status);
    if (items.length === 0) continue;

    const isOpen = app.openGroups[group.status] ?? group.defaultOpen;
    const isIdleGroup = group.status === "idle";
    const isResolvedGroup = group.status === "resolved";
    const groupExpandKey = `${snap.project.id}:${group.status}`;
    const isGroupExpanded = expandedGroups.has(groupExpandKey);
    const visibleItems =
      items.length > 8 && !isGroupExpanded ? items.slice(0, 8) : items;
    const hiddenInGroup = items.length - visibleItems.length;

    const groupAction = isIdleGroup
      ? ui.button({
          text: cleaningMode === "idle" ? "Limpiando..." : "Limpiar inactivos",
          size: "small",
          variant: "ghost-muted",
          disabled: cleaningMode !== null,
          help: "Archivar los hilos inactivos como resueltos",
          onPress: view.Handler(() => app.handleCleanupIdle(snap.project.id, sessionId)),
        })
      : isResolvedGroup
        ? ui.button({
            text: cleaningMode === "resolved" ? "Borrando..." : "Borrar resueltos",
            size: "small",
            variant: "ghost-muted",
            disabled: cleaningMode !== null,
            help: "Eliminar hilos resueltos y sus sesiones",
            onPress: view.Handler(() =>
              app.handleDeleteResolved(snap.project.id, items.length, sessionId),
            ),
          })
        : null;

    nodes.push(
      ui.col({ key: `group-${group.status}`, w: "full", gap: 2 }, [
        ui.row({ w: "full", align: "center", justify: "between", gap: 4, py: 2 }, [
          ui.row(
            {
              align: "center",
              gap: 5,
              px: 4,
              py: 3,
              radius: 5,
              hover: "surface-hover",
              cursor: "pointer",
              onPress: view.Handler(() => {
                app.openGroups[group.status] = !isOpen;
                app.notifyChanged();
              }),
            },
            [
              ui.text(group.label, LABEL_MUTED),
              ui.text(String(items.length), {
                size: 11,
                color: "text-faint",
                tabular: true,
              }),
              ui.icon(isOpen ? "chevron-down" : "chevron-right", {
                size: 11,
                color: "icon-weaker",
              }),
            ],
          ),
          ...(groupAction ? [groupAction] : []),
        ]),

        ...(isOpen
          ? [
              ...visibleItems.map((thread) => {
                const cachedPerms =
                  app.timelinesByThread.get(thread.id)?.pendingPermissions ?? [];
                const threadPerms = mergePermissions(
                  extractPendingPermissions(thread),
                  cachedPerms,
                );
                const subtitleText =
                  thread.status === "snoozed"
                    ? formatSnoozedUntilLabel(thread.snoozedUntil)
                    : thread.status === "queued"
                      ? formatQueuedLabel(thread, snap.threads)
                      : thread.waitingReason ?? thread.subtitle;
                const trimmedSubtitle = subtitleText.trim();
                const collisions = thread.collisions ?? [];
                const firstCollision = collisions.length > 0 ? collisions[0] : undefined;
                const isRateLimited = Boolean(
                  thread.rateLimitedUntil && thread.rateLimitedUntil > Date.now(),
                );
                const prLabel =
                  thread.prNumber !== undefined
                    ? `#${thread.prNumber}`
                    : thread.prUrl || thread.prInfo
                      ? "PR"
                      : "";
                const hasGitLine = Boolean(prLabel || thread.branch);
                const collisionHelp = firstCollision
                  ? collisions.length === 1
                    ? `Colisión en ${firstCollision.filePath} con ${firstCollision.otherThreadTitle}`
                    : `${collisions.length} colisiones (${firstCollision.filePath} con ${firstCollision.otherThreadTitle})`
                  : "";

                if (isCompact) {
                  const compactHelpParts: string[] = [];
                  if (collisionHelp) compactHelpParts.push(collisionHelp);
                  if (isRateLimited && thread.rateLimitedUntil) {
                    compactHelpParts.push(
                      `Cuota limitada (${formatCountdown(thread.rateLimitedUntil)})`,
                    );
                  }
                  if (trimmedSubtitle) compactHelpParts.push(trimmedSubtitle);
                  const compactHelp = compactHelpParts.join(" · ");

                  return ui.col({ key: thread.id, w: "full", gap: 3 }, [
                    ui.box(
                      {
                        w: "full",
                        px: 8,
                        py: 4,
                        radius: 6,
                        hover: "surface-hover",
                        press: "surface-press",
                        cursor: "pointer",
                        ...(compactHelp ? { help: compactHelp } : {}),
                        onPress: view.Handler(() => app.selectThread(thread)),
                      },
                      [
                        ui.row({ w: "full", align: "center", justify: "between", gap: 6 }, [
                          ui.row({ align: "center", gap: 6, grow: 1, shrink: true, minW: 0 }, [
                            statusIcon(thread.status),
                            ui.text(thread.title, {
                              size: 12,
                              weight: "medium",
                              color: thread.status === "resolved" ? "text-weak" : "text-strong",
                              noWrap: true,
                              truncate: true,
                              grow: 1,
                              shrink: true,
                              minW: 0,
                            }),
                          ]),
                          ui.row({ align: "center", gap: 5, shrink: false }, [
                            ...(prLabel ? [renderCompactPrBadge(prLabel, thread.prInfo)] : []),
                            ui.text(formatRelativeTime(thread.updatedAt), {
                              size: 11,
                              color: "text-weaker",
                              tabular: true,
                              noWrap: true,
                              shrink: false,
                            }),
                          ]),
                        ]),
                      ],
                    ),
                    ...(thread.status === "waiting_on_you" && threadPerms.length > 0
                      ? [
                          ui.col({ w: "full", pl: 20, pr: 4, gap: 4 }, [
                            ...threadPerms.map((perm) =>
                              renderPermissionCard(view, app, thread.id, perm, sessionId, true),
                            ),
                          ]),
                        ]
                      : []),
                  ]);
                }

                return ui.col({ key: thread.id, w: "full", gap: 4 }, [
                  ui.box(
                    {
                      w: "full",
                      px: 8,
                      py: 6,
                      radius: 6,
                      hover: "surface-hover",
                      press: "surface-press",
                      cursor: "pointer",
                      onPress: view.Handler(() => app.selectThread(thread)),
                    },
                    [
                      ui.col({ w: "full", gap: 2 }, [
                        ui.row({ w: "full", align: "center", justify: "between", gap: 8 }, [
                          ui.row({ align: "center", gap: 7, grow: 1, shrink: true, minW: 0 }, [
                            statusIcon(thread.status),
                            ui.text(thread.title, {
                              size: 12,
                              weight: "medium",
                              color: thread.status === "resolved" ? "text-weak" : "text-strong",
                              noWrap: true,
                              truncate: true,
                              grow: 1,
                              shrink: true,
                              minW: 0,
                            }),
                          ]),
                          ui.row({ align: "center", gap: 5, shrink: false }, [
                            ...(collisions.length > 0
                              ? [
                                  ui.icon("warning", {
                                    size: 11,
                                    tone: "danger",
                                    help: collisionHelp || "Colisión de archivos",
                                  }),
                                ]
                              : []),
                            ui.text(formatRelativeTime(thread.updatedAt), {
                              size: 11,
                              color: "text-weaker",
                              tabular: true,
                              noWrap: true,
                              shrink: false,
                            }),
                          ]),
                        ]),
                        ...(trimmedSubtitle
                          ? [
                              ui.box({ pl: 20 }, [
                                ui.text(trimmedSubtitle, {
                                  size: 11,
                                  color:
                                    thread.status === "waiting_on_you"
                                      ? "status-warning"
                                      : "text-weak",
                                  noWrap: true,
                                  truncate: true,
                                }),
                              ]),
                            ]
                          : []),
                        ...(isRateLimited && thread.rateLimitedUntil
                          ? [
                              ui.box({ pl: 20, pt: 1 }, [
                                ui.row({ align: "center", gap: 4 }, [
                                  ui.icon("clock", { size: 10, tone: "warning", shrink: false }),
                                  ui.text(
                                    `Esperando reset de cuota... (${formatCountdown(thread.rateLimitedUntil)})`,
                                    {
                                      size: 10,
                                      color: "status-warning",
                                      noWrap: true,
                                      truncate: true,
                                    },
                                  ),
                                ]),
                              ]),
                            ]
                          : []),
                        ...(hasGitLine
                          ? [
                              ui.box({ pl: 20, pt: 1 }, [
                                ui.row({ align: "center", gap: 5 }, [
                                  ui.text("└", { size: 11, color: "text-weaker" }),
                                  ...(prLabel
                                    ? [
                                        ui.text(prLabel, {
                                          size: 11,
                                          weight: "medium",
                                          color: getPrStatusColor(thread.prInfo),
                                          mono: true,
                                          noWrap: true,
                                        }),
                                        ...renderPrListIndicator(thread.prInfo),
                                      ]
                                    : []),
                                  ...(prLabel && thread.branch
                                    ? [ui.text("/", { size: 11, color: "text-weaker" })]
                                    : []),
                                  ...(thread.branch
                                    ? [
                                        ui.text(thread.branch, {
                                          size: 11,
                                          color: "text-weaker",
                                          mono: true,
                                          noWrap: true,
                                          truncate: true,
                                          shrink: true,
                                          minW: 0,
                                        }),
                                      ]
                                    : []),
                                ]),
                              ]),
                            ]
                          : []),
                      ]),
                    ],
                  ),
                  ...(thread.status === "waiting_on_you" && threadPerms.length > 0
                    ? [
                        ui.col({ w: "full", pl: 20, pr: 4, gap: 4 }, [
                          ...threadPerms.map((perm) =>
                            renderPermissionCard(view, app, thread.id, perm, sessionId, true),
                          ),
                        ]),
                      ]
                    : []),
                ]);
              }),
              ...(hiddenInGroup > 0
                ? [
                    ui.box({ pl: 20, pt: 2 }, [
                      ui.button({
                        text: `Mostrar ${hiddenInGroup} más`,
                        size: "small",
                        variant: "ghost-muted",
                        onPress: view.Handler(() => {
                          expandedGroups.add(groupExpandKey);
                          app.notifyChanged();
                        }),
                      }),
                    ]),
                  ]
                : []),
            ]
          : []),
      ]),
    );
  }

  if (filteredThreads.length === 0) {
    if (query) {
      const hiddenCount = snap.threads.length;
      nodes.push(
        renderEmptyState({
          icon: "magnifying-glass",
          title: `Sin hilos que coincidan con "${filterText.trim()}"`,
          body:
            hiddenCount > 0
              ? `Hay ${hiddenCount} ${hiddenCount === 1 ? "hilo oculto" : "hilos ocultos"} por el filtro actual.`
              : "Prueba con otro término de búsqueda.",
          actionLabel: "Limpiar búsqueda",
          actionIcon: "close",
          onAction: view.Handler(() => {
            if (callbacks?.onClearFilter) {
              callbacks.onClearFilter();
            } else if (app.onClearFilter) {
              app.onClearFilter();
            } else {
              app.editors.filterEditor.SetText("");
              app.notifyChanged();
            }
          }),
        }),
      );
    } else {
      nodes.push(
        renderEmptyState({
          icon: "branch",
          title: "Todavía no hay hilos",
          body: "Pídele al coordinador que delegue tareas en paralelo o lanza el primero manualmente.",
          actionLabel: "Lanzar primer hilo",
          actionIcon: "plus",
          onAction: view.Handler(() => app.openNewThreadDialog(snap.project.id)),
        }),
      );
    }
  }

  return nodes;
}

export function registerNewThreadDialog(ctx: WindowContext, app: ProjectsApp): void {
  const { Dialog } = app.services;
  const { newThreadTitleEditor, newThreadPromptEditor } = app.editors;

  ctx.AddDialog({
    id: "new-thread",
    title: "Nuevo hilo",
    size: "medium",
    render: (view) =>
      view.Memo(
        "new-thread-dialog",
        `${app.changed.Version()}:${app.getNewThreadProjectId() ?? ""}:${app.getNewThreadTier()}:${app.getNewThreadIsolate()}:${app.isSpawningThread()}:${newThreadTitleEditor.Version()}:${newThreadPromptEditor.Version()}`,
        () => {
          const projectId = app.getNewThreadProjectId();
          const snap = projectId ? app.snapshotsByProject.get(projectId) : undefined;
          const tier: ModelTier = app.getNewThreadTier();
          const isolate = app.getNewThreadIsolate();
          const spawning = app.isSpawningThread();
          const canSubmit =
            !spawning &&
            newThreadTitleEditor.Text().trim().length > 0 &&
            newThreadPromptEditor.Text().trim().length > 0;

          const tierHintModel =
            snap && snap.project.modelTiers
              ? tier === "fast"
                ? formatModelRef(snap.project.modelTiers.fast)
                : tier === "heavy"
                  ? formatModelRef(snap.project.modelTiers.heavy)
                  : formatModelRef(snap.project.modelTiers.standard)
              : "";

          return ui.col({ w: "full" }, [
            ui.dialogHeader({
              title: "Lanzar nuevo hilo",
              description: snap
                ? `Proyecto: ${snap.project.name}`
                : "Inicia un hilo paralelo en este proyecto.",
            }),
            ui.divider(),
            ui.col({ w: "full", pad: 16, gap: 12 }, [
              ui.col({ w: "full", gap: 4 }, [
                ui.text("Título del hilo", LABEL_FIELD),
                ui.field({
                  key: "new-thread-title",
                  editor: newThreadTitleEditor,
                  placeholder: "Ej. Refactorizar módulo de autenticación",
                }),
              ]),
              ui.col({ w: "full", gap: 4 }, [
                ui.text("Prompt / instrucciones", LABEL_FIELD),
                ui.field({
                  key: "new-thread-prompt",
                  editor: newThreadPromptEditor,
                  placeholder: "Describe el objetivo concreto, archivos y criterios de verificación...",
                  multiline: true,
                  minH: 88,
                  maxH: 180,
                }),
              ]),
              ui.col({ w: "full", gap: 4 }, [
                ui.text("Tier de modelo", LABEL_FIELD),
                ui.select({
                  key: "new-thread-tier",
                  w: "full",
                  value: tier,
                  options: [
                    { value: "fast", label: "Fast — rápido y económico" },
                    { value: "standard", label: "Standard — equilibrado" },
                    { value: "heavy", label: "Heavy — razonamiento profundo" },
                  ],
                  onChange: view.Handler((ev) => {
                    if (isModelTier(ev.value)) {
                      app.setNewThreadTier(ev.value);
                    }
                  }),
                }),
                ...(tierHintModel
                  ? [
                      ui.text(`Modelo configurado: ${tierHintModel}`, {
                        size: 11,
                        color: "text-weaker",
                        mono: true,
                      }),
                    ]
                  : []),
              ]),
              ui.checkbox({
                key: "new-thread-isolate",
                text: "Worktree aislado (isolate)",
                description:
                  "Crea una rama y worktree Git propio para editar código en paralelo sin conflictos.",
                checked: isolate,
                onChange: view.Handler((ev) => {
                  app.setNewThreadIsolate(Boolean(ev.checked));
                }),
              }),
            ]),
            ui.divider(),
            ui.row({ w: "full", px: 16, py: 12, justify: "end", gap: 8 }, [
              ui.button({
                text: "Cancelar",
                variant: "ghost",
                onPress: view.Handler(() => Dialog.Close()),
              }),
              ui.button({
                text: spawning ? "Lanzando..." : "Lanzar hilo",
                icon: "plus",
                variant: "primary",
                disabled: !canSubmit,
                loading: spawning,
                onPress: view.Handler(() => app.handleCreateManualThread()),
              }),
            ]),
          ]);
        },
      ),
  });
}
