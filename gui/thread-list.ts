import ui from "@opencode/ui";
import {
  GROUP_ORDER,
  LABEL_FIELD,
  LABEL_MUTED,
  extractPendingForms,
  extractPendingPermissions,
  formatCountdown,
  formatModelRef,
  formatQueuedLabel,
  formatRelativeTime,
  formatSnoozedUntilLabel,
  getPrStatusColor,
  isModelTier,
  mergePendingForms,
  mergePermissions,
  renderEmptyState,
  statusIcon,
} from "./helpers";
import { renderFormCard, renderPermissionCard } from "./thread-detail";
import type {
  ListDensity,
  ModelTier,
  ProjectSnapshot,
  ProjectsApp,
  ThreadFilterMode,
  ThreadPrInfo,
  ThreadRecord,
  ThreadSortMode,
  ThreadStatus,
  ThreadViewActions,
} from "./types";

const expandedGroups = new Set<string>();
const expandedArtifacts = new Set<string>();
let localFilterMode: ThreadFilterMode = "all";
let localSortMode: ThreadSortMode = "recent";

function filterModeLabel(mode: ThreadFilterMode): string {
  if (mode === "waiting") return "Esperando";
  if (mode === "working") return "Trabajando";
  if (mode === "pr") return "Con PR";
  if (mode === "collisions") return "Colisiones";
  return "Todos";
}

function sortModeLabel(mode: ThreadSortMode): string {
  if (mode === "priority") return "Prioridad";
  if (mode === "oldest") return "Más antiguos";
  return "Recientes";
}

function matchesThreadFilter(thread: ThreadRecord, mode: ThreadFilterMode): boolean {
  if (mode === "waiting") return thread.status === "waiting_on_you";
  if (mode === "working") return thread.status === "working" || thread.status === "landing";
  if (mode === "pr") {
    return Boolean(thread.prNumber !== undefined || thread.prUrl || thread.prInfo);
  }
  if (mode === "collisions") {
    return Boolean(thread.collisions && thread.collisions.length > 0);
  }
  return true;
}

function statusSortRank(status: ThreadStatus): number {
  if (status === "waiting_on_you") return 0;
  if (status === "ready_for_review") return 1;
  if (status === "working") return 2;
  if (status === "landing") return 3;
  if (status === "queued") return 4;
  if (status === "idle") return 5;
  if (status === "snoozed") return 6;
  return 7;
}

function sortThreads(threads: ThreadRecord[], mode: ThreadSortMode): ThreadRecord[] {
  const copy = [...threads];
  copy.sort((a, b) => {
    if (mode === "oldest") {
      return a.updatedAt - b.updatedAt;
    }
    if (mode === "priority") {
      const rankDiff = statusSortRank(a.status) - statusSortRank(b.status);
      if (rankDiff !== 0) return rankDiff;
    }
    return b.updatedAt - a.updatedAt;
  });
  return copy;
}

function renderCompactPrBadge(prLabel: string, prInfo?: ThreadPrInfo): UiNode {
  let variant: "neutral" | "accent" | "subtle" | "warning" | "danger" | "success" = "success";
  let icon: IconName | undefined;
  if (prInfo) {
    if (prInfo.state === "MERGED" || prInfo.state === "CLOSED") {
      variant = "subtle";
    } else if (prInfo.checkStatus === "failing") {
      variant = "danger";
      icon = "circle-exclamation";
    } else if (prInfo.checkStatus === "pending") {
      variant = "warning";
      icon = "clock";
    } else {
      variant = "success";
      if (prInfo.checkStatus === "passing") {
        icon = "circle-check";
      }
    }
  }
  return ui.badge({
    text: prLabel,
    variant,
    ...(icon ? { icon } : {}),
    mono: true,
  });
}

function renderPrListIndicator(prInfo?: ThreadPrInfo): UiNode[] {
  if (!prInfo) return [];
  if (prInfo.state === "MERGED") {
    return [
      ui.text("merged", {
        size: 10,
        color: "avatar-purple",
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

function renderArtifactsCollapse(
  view: View,
  app: ProjectsApp,
  snap: ProjectSnapshot,
  sessionId: string,
  callbacks?: ThreadViewActions,
): UiNode {
  const isOpen = expandedArtifacts.has(snap.project.id);
  const count = snap.project.artifacts.length;

  return ui.col({ key: "threads-artifacts-strip", w: "full", gap: 4, pb: 2 }, [
    ui.row(
      {
        key: "threads-artifacts-toggle",
        w: "full",
        align: "center",
        justify: "between",
        px: 4,
        py: 3,
        radius: 5,
        hover: "surface-hover",
        cursor: "pointer",
        onPress: view.Handler(() => {
          if (isOpen) {
            expandedArtifacts.delete(snap.project.id);
          } else {
            expandedArtifacts.add(snap.project.id);
          }
          app.notifyChanged();
        }),
      },
      [
        ui.row({ align: "center", gap: 5 }, [
          ui.text(`Artefactos · ${count}`, LABEL_MUTED),
          ui.icon(isOpen ? "chevron-down" : "chevron-right", {
            size: 11,
            color: "icon-weaker",
          }),
        ]),
      ],
    ),
    ...(isOpen
      ? [
          ui.row({ w: "full", align: "center", gap: 5, pt: 2, pb: 2, wrap: true }, [
            ...snap.project.artifacts.map((artifact) =>
              ui.row(
                {
                  key: `strip-artifact-${artifact.id}`,
                  align: "center",
                  gap: 5,
                  px: 8,
                  py: 4,
                  radius: 8,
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
        ]
      : []),
  ]);
}

function renderThreadRow(
  view: View,
  app: ProjectsApp,
  snap: ProjectSnapshot,
  thread: ThreadRecord,
  sessionId: string,
  isCompact: boolean,
  callbacks?: ThreadViewActions,
): UiNode {
  const { Server } = app.services;
  const cachedTimeline = app.timelinesByThread.get(thread.id);
  const cachedPerms = cachedTimeline?.pendingPermissions ?? [];
  const threadPerms = mergePermissions(extractPendingPermissions(thread), cachedPerms);
  const threadForms = mergePendingForms(
    extractPendingForms(thread),
    cachedTimeline?.pendingForms ?? [],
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
  const isResolved = thread.status === "resolved";
  const isWorking = thread.status === "working";
  const canQuickResolve = thread.status === "idle" || thread.status === "ready_for_review";

  const quickActionButton = isResolved
    ? ui.box({ revealOnHover: true, shrink: false }, [
        ui.iconButton({
          key: `reopen-${thread.id}`,
          icon: "refresh",
          size: "small",
          variant: "ghost",
          label: `Reabrir ${thread.title}`,
          help: "Reabrir hilo",
          onPress: view.Handler(async () => {
            await Server.RpcAsync("projects", "setThreadStatus", {
              threadID: thread.id,
              status: "idle",
              subtitle: "Reabierto",
            });
            app.refreshAll(sessionId);
          }),
        }),
      ])
    : isWorking
      ? ui.box({ revealOnHover: true, shrink: false }, [
          ui.iconButton({
            key: `stop-${thread.id}`,
            icon: "stop",
            size: "small",
            variant: "ghost",
            label: `Parar ${thread.title}`,
            help: "Parar hilo",
            onPress: view.Handler(async () => {
              await Server.RpcAsync("projects", "stopThread", {
                threadID: thread.id,
              });
              app.refreshAll(sessionId);
            }),
          }),
        ])
      : canQuickResolve
        ? ui.box({ revealOnHover: true, shrink: false }, [
            ui.iconButton({
              key: `resolve-${thread.id}`,
              icon: "check",
              size: "small",
              variant: "ghost",
              label: `Resolver ${thread.title}`,
              help: "Marcar como resuelto",
              onPress: view.Handler(async () => {
                await Server.RpcAsync("projects", "setThreadStatus", {
                  threadID: thread.id,
                  status: "resolved",
                  subtitle: "Resuelto",
                });
                app.refreshAll(sessionId);
              }),
            }),
          ])
        : null;

  if (isCompact) {
    const compactHelpParts: string[] = [];
    if (collisionHelp) compactHelpParts.push(collisionHelp);
    if (isRateLimited && thread.rateLimitedUntil) {
      compactHelpParts.push(`Cuota limitada (${formatCountdown(thread.rateLimitedUntil)})`);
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
          hoverGroup: true,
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
                color: isResolved ? "text-weak" : "text-strong",
                noWrap: true,
                truncate: true,
                grow: 1,
                shrink: true,
                minW: 0,
              }),
            ]),
            ui.row({ align: "center", gap: 5, shrink: false }, [
              ...(quickActionButton ? [quickActionButton] : []),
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
      ...(thread.status === "waiting_on_you" && (threadPerms.length > 0 || threadForms.length > 0)
        ? [
            ui.col({ w: "full", pl: 20, pr: 4, gap: 4 }, [
              ...threadPerms.map((perm) =>
                renderPermissionCard(view, app, thread.id, perm, sessionId, true),
              ),
              ...threadForms.map((form) =>
                renderFormCard(view, app, thread.id, form, sessionId, true, callbacks),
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
        hoverGroup: true,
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
                color: isResolved ? "text-weak" : "text-strong",
                noWrap: true,
                truncate: true,
                grow: 1,
                shrink: true,
                minW: 0,
              }),
            ]),
            ui.row({ align: "center", gap: 5, shrink: false }, [
              ...(quickActionButton ? [quickActionButton] : []),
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
                ui.box({ pl: 19 }, [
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
                ui.box({ pl: 19, pt: 1 }, [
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
                ui.box({ pl: 19, pt: 1 }, [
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
    ...(thread.status === "waiting_on_you" && (threadPerms.length > 0 || threadForms.length > 0)
      ? [
          ui.col({ w: "full", pl: 20, pr: 4, gap: 4 }, [
            ...threadPerms.map((perm) =>
              renderPermissionCard(view, app, thread.id, perm, sessionId, true),
            ),
            ...threadForms.map((form) =>
              renderFormCard(view, app, thread.id, form, sessionId, true, callbacks),
            ),
          ]),
        ]
      : []),
  ]);
}

export function renderThreadsList(
  view: View,
  app: ProjectsApp,
  snap: ProjectSnapshot,
  filterText: string,
  sessionId: string,
  callbacks?: ThreadViewActions,
): UiNode[] {
  const { Menu } = app.services;
  const cleaningMode = app.getCleaningMode();
  const density: ListDensity =
    callbacks?.getListDensity?.() ?? app.getListDensity?.() ?? "comfortable";
  const isCompact = density === "compact";
  const activeFilter: ThreadFilterMode =
    callbacks?.getThreadFilterMode?.() ?? app.getThreadFilterMode?.() ?? localFilterMode;
  const activeSort: ThreadSortMode =
    callbacks?.getThreadSortMode?.() ?? app.getThreadSortMode?.() ?? localSortMode;

  const setFilterMode = (nextMode: ThreadFilterMode): void => {
    localFilterMode = nextMode;
    if (callbacks?.setThreadFilterMode) {
      callbacks.setThreadFilterMode(nextMode);
    } else if (app.setThreadFilterMode) {
      app.setThreadFilterMode(nextMode);
    } else {
      app.notifyChanged();
    }
  };

  const setSortMode = (nextSort: ThreadSortMode): void => {
    localSortMode = nextSort;
    if (callbacks?.setThreadSortMode) {
      callbacks.setThreadSortMode(nextSort);
    } else if (app.setThreadSortMode) {
      app.setThreadSortMode(nextSort);
    } else {
      app.notifyChanged();
    }
  };

  const query = filterText.trim().toLowerCase();
  const hasAnyFilter = Boolean(query) || activeFilter !== "all";
  const filteredThreads = snap.threads.filter((t) => {
    if (!matchesThreadFilter(t, activeFilter)) return false;
    if (!query) return true;
    const prStr = t.prNumber !== undefined ? `#${t.prNumber}` : "";
    return (
      t.title.toLowerCase().includes(query) ||
      t.subtitle.toLowerCase().includes(query) ||
      (t.goal ?? "").toLowerCase().includes(query) ||
      (t.waitingReason ?? "").toLowerCase().includes(query) ||
      (t.branch ?? "").toLowerCase().includes(query) ||
      prStr.includes(query)
    );
  });

  const nodes: UiNode[] = [];

  const filterMenuAnchorKey = `threads-filter-menu-${snap.project.id}`;
  nodes.push(
    ui.row(
      {
        key: "threads-filter-toolbar",
        w: "full",
        align: "center",
        justify: "between",
        gap: 6,
        pb: 2,
      },
      [
        ui.row({ align: "center", gap: 5, grow: 1, shrink: true, minW: 0, wrap: true }, [
          ...(activeFilter !== "all"
            ? [
                ui.row(
                  {
                    key: `active-filter-chip-${activeFilter}`,
                    align: "center",
                    gap: 4,
                    px: 7,
                    py: 2,
                    radius: 10,
                    fill: "surface-1",
                    border: "border-weak",
                    borderWidth: 1,
                    hover: "surface-hover",
                    cursor: "pointer",
                    help: "Quitar filtro activo",
                    onPress: view.Handler(() => setFilterMode("all")),
                  },
                  [
                    ui.text(filterModeLabel(activeFilter), {
                      size: 10,
                      weight: "medium",
                      color: "text-strong",
                      noWrap: true,
                    }),
                    ui.icon("close-small", { size: 11, color: "icon-weak", shrink: false }),
                  ],
                ),
              ]
            : []),
          ...(activeSort !== "recent"
            ? [
                ui.text(`Orden: ${sortModeLabel(activeSort)}`, {
                  size: 10,
                  color: "text-weaker",
                  noWrap: true,
                }),
              ]
            : []),
        ]),
        ui.iconButton({
          key: filterMenuAnchorKey,
          icon: "sliders",
          size: "small",
          variant: activeFilter !== "all" || activeSort !== "recent" ? "neutral" : "ghost",
          label: "Filtrar y ordenar hilos",
          help: "Filtrar y ordenar hilos",
          menuTrigger: true,
          onPress: view.Handler(async () => {
            const picked = await Menu.OpenAsync({
              anchorKey: filterMenuAnchorKey,
              side: "bottom",
              align: "end",
              label: "Filtrar y ordenar",
              items: [
                { id: "filter:all", title: "Todos", checked: activeFilter === "all" },
                {
                  id: "filter:waiting",
                  title: "Esperando",
                  checked: activeFilter === "waiting",
                },
                {
                  id: "filter:working",
                  title: "Trabajando",
                  checked: activeFilter === "working",
                },
                { id: "filter:pr", title: "Con PR", checked: activeFilter === "pr" },
                {
                  id: "filter:collisions",
                  title: "Colisiones",
                  checked: activeFilter === "collisions",
                },
                { kind: "separator" },
                { id: "sort:recent", title: "Recientes", checked: activeSort === "recent" },
                { id: "sort:priority", title: "Prioridad", checked: activeSort === "priority" },
                { id: "sort:oldest", title: "Más antiguos", checked: activeSort === "oldest" },
              ],
            });
            if (picked === "filter:all") setFilterMode("all");
            else if (picked === "filter:waiting") setFilterMode("waiting");
            else if (picked === "filter:working") setFilterMode("working");
            else if (picked === "filter:pr") setFilterMode("pr");
            else if (picked === "filter:collisions") setFilterMode("collisions");
            else if (picked === "sort:recent") setSortMode("recent");
            else if (picked === "sort:priority") setSortMode("priority");
            else if (picked === "sort:oldest") setSortMode("oldest");
          }),
        }),
      ],
    ),
  );

  if (snap.project.artifacts.length > 0 && !hasAnyFilter) {
    nodes.push(renderArtifactsCollapse(view, app, snap, sessionId, callbacks));
  }

  let activeThreadCount = 0;

  for (const group of GROUP_ORDER) {
    if (group.status === "resolved") continue;
    const items = sortThreads(
      filteredThreads.filter((t) => t.status === group.status),
      activeSort,
    );
    if (items.length === 0) continue;
    activeThreadCount += items.length;

    const isOpen = app.openGroups[group.status] ?? group.defaultOpen;
    const isIdleGroup = group.status === "idle";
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
          help: "Archivar los hilos sin actividad como resueltos",
          onPress: view.Handler(() => app.handleCleanupIdle(snap.project.id, sessionId)),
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
              ui.text(`${group.label} · ${items.length}`, LABEL_MUTED),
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
              ...visibleItems.map((thread) =>
                renderThreadRow(view, app, snap, thread, sessionId, isCompact, callbacks),
              ),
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

  const resolvedItems = sortThreads(
    filteredThreads.filter((t) => t.status === "resolved"),
    activeSort,
  );

  if (filteredThreads.length === 0) {
    if (hasAnyFilter) {
      const hiddenCount = snap.threads.length;
      const emptyTitle = query
        ? `Sin hilos que coincidan con "${filterText.trim()}"`
        : `Sin hilos con el filtro "${filterModeLabel(activeFilter)}"`;
      nodes.push(
        renderEmptyState({
          icon: query ? "magnifying-glass" : "sliders",
          title: emptyTitle,
          body:
            hiddenCount > 0
              ? `Hay ${hiddenCount} ${hiddenCount === 1 ? "hilo oculto" : "hilos ocultos"} por el filtro actual.`
              : "Prueba con otro criterio de búsqueda o filtro.",
          actionLabel: query ? "Limpiar filtros" : "Quitar filtro",
          actionIcon: "close",
          onAction: view.Handler(() => {
            if (activeFilter !== "all") setFilterMode("all");
            if (query) {
              if (callbacks?.onClearFilter) {
                callbacks.onClearFilter();
              } else if (app.onClearFilter) {
                app.onClearFilter();
              } else {
                app.editors.filterEditor.SetText("");
                app.notifyChanged();
              }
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
  } else if (activeThreadCount === 0 && resolvedItems.length > 0 && !hasAnyFilter) {
    nodes.push(
      renderEmptyState({
        icon: "check",
        title: "Todo al día",
        body: "No hay hilos activos en este momento.",
        actionLabel: "Nuevo hilo",
        actionIcon: "plus",
        onAction: view.Handler(() => app.openNewThreadDialog(snap.project.id)),
      }),
    );
  }

  if (resolvedItems.length > 0) {
    const isResolvedOpen = app.openGroups.resolved ?? false;
    const resolvedExpandKey = `${snap.project.id}:resolved`;
    const isResolvedExpanded = expandedGroups.has(resolvedExpandKey);
    const visibleResolved =
      resolvedItems.length > 8 && !isResolvedExpanded
        ? resolvedItems.slice(0, 8)
        : resolvedItems;
    const hiddenResolved = resolvedItems.length - visibleResolved.length;

    nodes.push(
      ui.col({ key: "group-resolved", w: "full", gap: 2, pt: 4 }, [
        ui.row({ w: "full", align: "center", justify: "between", gap: 4 }, [
          ui.row(
            {
              key: "toggle-resolved-group",
              align: "center",
              gap: 5,
              px: 4,
              py: 3,
              radius: 5,
              hover: "surface-hover",
              cursor: "pointer",
              onPress: view.Handler(() => {
                app.openGroups.resolved = !isResolvedOpen;
                app.notifyChanged();
              }),
            },
            [
              ui.text(`Resuelto · ${resolvedItems.length}`, {
                size: 11,
                weight: "medium",
                color: "text-weaker",
              }),
              ui.icon(isResolvedOpen ? "chevron-down" : "chevron-right", {
                size: 11,
                color: "icon-weaker",
              }),
            ],
          ),
          ...(isResolvedOpen
            ? [
                ui.button({
                  text: cleaningMode === "resolved" ? "Borrando..." : "Borrar resueltos",
                  size: "small",
                  variant: "ghost-muted",
                  disabled: cleaningMode !== null,
                  help: "Eliminar permanentemente los hilos resueltos",
                  onPress: view.Handler(() =>
                    app.handleDeleteResolved(snap.project.id, resolvedItems.length, sessionId),
                  ),
                }),
              ]
            : []),
        ]),
        ...(isResolvedOpen
          ? [
              ...visibleResolved.map((thread) =>
                renderThreadRow(view, app, snap, thread, sessionId, isCompact, callbacks),
              ),
              ...(hiddenResolved > 0
                ? [
                    ui.box({ pl: 20, pt: 2 }, [
                      ui.button({
                        text: `Mostrar ${hiddenResolved} más`,
                        size: "small",
                        variant: "ghost-muted",
                        onPress: view.Handler(() => {
                          expandedGroups.add(resolvedExpandKey);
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
