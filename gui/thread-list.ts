import ui from "@opencode/ui";
import { GROUP_ORDER, groupSpecs, LABEL_FIELD, LABEL_MUTED } from "./constants";
import { t, localeId, addLocalized } from "./i18n";
import { displaySubtitle } from "./stored-text";
import { formatCountdown, formatQueuedLabel, formatRelativeTime, formatSnoozedUntilLabel, getPrStatusColor, renderEmptyState, statusIcon } from "./format";
import { formatModelRef, isModelTier } from "./parsers-common";
import { extractPendingForms, extractPendingPermissions, mergePendingForms, mergePermissions } from "./parsers-threads";
import { filterModeLabel, matchesThreadFilter, renderCompactPrBadge, renderPrListIndicator, sortModeLabel, sortThreads } from "./thread-list-toolbar";
import { parsePendingCrossProjectApprovals, renderCrossApprovalCard } from "./cross-approval-card";
import { renderFormCard, renderPermissionCard } from "./thread-cards";
import { renderSuggestionsSection } from "./suggested-threads";
import { threadActionBusyKey } from "./thread-action-state";
import type {
  ListDensity,
  ModelTier,
  ProjectSnapshot,
  ProjectsApp,
  ThreadFilterMode,
  ThreadRecord,
  ThreadSortMode,
  ThreadViewActions,
} from "./types";

const expandedGroups = new Set<string>();
const expandedArtifacts = new Set<string>();
let localFilterMode: ThreadFilterMode = "all";
let localSortMode: ThreadSortMode = "recent";

function renderArtifactsCollapse(
  view: View,
  app: ProjectsApp,
  snap: ProjectSnapshot,
  sessionId: string,
  callbacks?: ThreadViewActions,
 ): UiNode {
  const { I18n } = app.services;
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
          ui.text(t(I18n, "list.artifacts", { count }), LABEL_MUTED),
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
  const { I18n } = app.services;
  const cachedTimeline = app.timelinesByThread.get(thread.id);
  const cachedPerms = cachedTimeline?.pendingPermissions ?? [];
  const threadPerms = mergePermissions(extractPendingPermissions(thread), cachedPerms);
  const threadForms = mergePendingForms(
    extractPendingForms(thread),
    cachedTimeline?.pendingForms ?? [],
  );
  const subtitleText =
    thread.status === "snoozed"
      ? formatSnoozedUntilLabel(thread.snoozedUntil, I18n)
      : thread.status === "queued"
        ? formatQueuedLabel(thread, snap.threads, I18n)
        : displaySubtitle(thread.waitingReason ?? thread.subtitle, I18n);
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
      ? t(I18n, "list.collisionOne", { path: firstCollision.filePath, thread: firstCollision.otherThreadTitle })
      : t(I18n, "list.collisionMany", { count: collisions.length, path: firstCollision.filePath, thread: firstCollision.otherThreadTitle })
    : "";
  const isResolved = thread.status === "resolved";
  const isWorking = thread.status === "working";
  const canQuickResolve = thread.status === "idle" || thread.status === "ready_for_review";
  const reopenBusy = app.pendingPermissionBusy.has(threadActionBusyKey(thread.id, "reopen"));
  const stopBusy = app.pendingPermissionBusy.has(threadActionBusyKey(thread.id, "stop"));
  const resolveBusy = app.pendingPermissionBusy.has(threadActionBusyKey(thread.id, "resolve"));

  const quickActionButton = isResolved
    ? ui.box({ revealOnHover: true, shrink: false }, [
        ui.iconButton({
          key: `reopen-${thread.id}`,
          icon: "refresh",
          size: "small",
          variant: "ghost",
          label: t(I18n, "list.reopen", { title: thread.title }),
          help: reopenBusy ? t(I18n, "list.reopening") : t(I18n, "list.reopenThread"),
          disabled: reopenBusy,
          onPress: view.Handler(() => {
            callbacks?.onReopenThread?.(thread.id, sessionId);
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
            label: t(I18n, "list.stop", { title: thread.title }),
            help: stopBusy ? t(I18n, "list.stopping") : t(I18n, "list.stopThread"),
            disabled: stopBusy,
            onPress: view.Handler(() => {
              callbacks?.onStopThread?.(thread.id, sessionId);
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
              label: t(I18n, "list.resolve", { title: thread.title }),
              help: resolveBusy ? t(I18n, "list.resolving") : t(I18n, "list.resolveThread"),
              disabled: resolveBusy,
              onPress: view.Handler(() => {
                callbacks?.onResolveThread?.(thread.id, sessionId);
              }),
            }),
          ])
        : null;

  if (isCompact) {
    const compactHelpParts: string[] = [];
    if (collisionHelp) compactHelpParts.push(collisionHelp);
    if (isRateLimited && thread.rateLimitedUntil) {
      compactHelpParts.push(t(I18n, "list.quotaLimited", { countdown: formatCountdown(thread.rateLimitedUntil, I18n) }));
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
              ui.text(formatRelativeTime(thread.updatedAt, I18n), {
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
                      help: collisionHelp || t(I18n, "list.collisionFiles"),
                    }),
                  ]
                : []),
              ui.text(formatRelativeTime(thread.updatedAt, I18n), {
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
                      t(I18n, "list.waitingQuotaReset", { countdown: formatCountdown(thread.rateLimitedUntil, I18n) }),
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
                          ...renderPrListIndicator(thread.prInfo, I18n),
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
  const { Menu, I18n } = app.services;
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
      displaySubtitle(t.waitingReason ?? t.subtitle, I18n).toLowerCase().includes(query) ||
      (t.branch ?? "").toLowerCase().includes(query) ||
      prStr.includes(query)
    );
  });

  const nodes: UiNode[] = [];
  const pendingApprovals =
    !query && (activeFilter === "all" || activeFilter === "waiting")
      ? parsePendingCrossProjectApprovals(snap.project)
      : [];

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
                    help: t(I18n, "list.removeActiveFilter"),
                    onPress: view.Handler(() => setFilterMode("all")),
                  },
                  [
                    ui.text(filterModeLabel(activeFilter, I18n), {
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
                ui.text(t(I18n, "list.orderBy", { mode: sortModeLabel(activeSort, I18n) }), {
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
          label: t(I18n, "list.filterSortThreads"),
          help: t(I18n, "list.filterSortThreads"),
          menuTrigger: true,
          onPress: view.Handler(async () => {
            const picked = await Menu.OpenAsync({
              anchorKey: filterMenuAnchorKey,
              side: "bottom",
              align: "end",
              label: t(I18n, "list.filterSort"),
              items: [
                { id: "filter:all", title: t(I18n, "filter.all"), checked: activeFilter === "all" },
                {
                  id: "filter:waiting",
                  title: t(I18n, "filter.waiting"),
                  checked: activeFilter === "waiting",
                },
                {
                  id: "filter:working",
                  title: t(I18n, "filter.working"),
                  checked: activeFilter === "working",
                },
                { id: "filter:pr", title: t(I18n, "filter.pr"), checked: activeFilter === "pr" },
                {
                  id: "filter:collisions",
                  title: t(I18n, "filter.collisions"),
                  checked: activeFilter === "collisions",
                },
                { kind: "separator" },
                { id: "sort:recent", title: t(I18n, "sort.recent"), checked: activeSort === "recent" },
                { id: "sort:priority", title: t(I18n, "sort.priority"), checked: activeSort === "priority" },
                { id: "sort:oldest", title: t(I18n, "sort.oldest"), checked: activeSort === "oldest" },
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

  const suggestionsSection = renderSuggestionsSection(view, app, snap);
  if (suggestionsSection) {
    nodes.push(suggestionsSection);
  }

  if (snap.project.artifacts.length > 0 && !hasAnyFilter) {
    nodes.push(renderArtifactsCollapse(view, app, snap, sessionId, callbacks));
  }

  let activeThreadCount = 0;

  for (const group of groupSpecs(I18n)) {
    if (group.status === "resolved") continue;
    const items = sortThreads(
      filteredThreads.filter((t) => t.status === group.status),
      activeSort,
    );
    const approvals = group.status === "waiting_on_you" ? pendingApprovals : [];
    if (items.length === 0 && approvals.length === 0) continue;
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
          text: cleaningMode === "idle" ? t(I18n, "list.cleaning") : t(I18n, "panels.cleanupIdlePlain"),
          size: "small",
          variant: "ghost-muted",
          disabled: cleaningMode !== null,
          help: t(I18n, "list.cleanupHelp"),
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
              ui.text(`${group.label} · ${items.length + approvals.length}`, LABEL_MUTED),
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
              ...approvals.map((approval) =>
                renderCrossApprovalCard(view, app, approval, sessionId),
              ),
              ...visibleItems.map((thread) =>
                renderThreadRow(view, app, snap, thread, sessionId, isCompact, callbacks),
              ),
              ...(hiddenInGroup > 0
                ? [
                    ui.box({ pl: 20, pt: 2 }, [
                      ui.button({
                        text: t(I18n, "list.showMore", { count: hiddenInGroup }),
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

  if (filteredThreads.length === 0 && pendingApprovals.length === 0) {
    if (hasAnyFilter) {
      const hiddenCount = snap.threads.length;
      const emptyTitle = query
        ? t(I18n, "list.noMatchQuery", { query: filterText.trim() })
        : t(I18n, "list.noMatchFilter", { filter: filterModeLabel(activeFilter, I18n) });
      nodes.push(
        renderEmptyState({
          icon: query ? "magnifying-glass" : "sliders",
          title: emptyTitle,
          body:
            hiddenCount > 0
              ? t(I18n, "list.hiddenByFilter", { count: hiddenCount })
              : t(I18n, "list.tryAnother"),
          actionLabel: query ? t(I18n, "list.clearFilters") : t(I18n, "list.clearFilter"),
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
          title: t(I18n, "list.noThreadsYet"),
          body: t(I18n, "list.noThreadsBody"),
          actionLabel: t(I18n, "list.launchFirst"),
          actionIcon: "plus",
          onAction: view.Handler(() => app.openNewThreadDialog(snap.project.id)),
        }),
      );
    }
  } else if (activeThreadCount === 0 && pendingApprovals.length === 0 && resolvedItems.length > 0 && !hasAnyFilter) {
    nodes.push(
      renderEmptyState({
        icon: "check",
        title: t(I18n, "list.allCaughtUp"),
        body: t(I18n, "list.noActiveThreads"),
        actionLabel: t(I18n, "list.newThread"),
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
              ui.text(t(I18n, "list.resolvedHeader", { count: resolvedItems.length }), {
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
                  text: cleaningMode === "resolved" ? t(I18n, "list.deleting") : t(I18n, "panels.deleteResolvedPlain"),
                  size: "small",
                  variant: "ghost-muted",
                  disabled: cleaningMode !== null,
                  help: t(I18n, "list.deleteResolvedHelp"),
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
                        text: t(I18n, "list.showMore", { count: hiddenResolved }),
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
  const { Dialog, I18n } = app.services;
  const { newThreadTitleEditor, newThreadPromptEditor } = app.editors;

  addLocalized(I18n.Changed, () => ctx.AddDialog({
    id: "new-thread",
    title: t(I18n, "dialog.newThread"),
    size: "medium",
    render: (view) =>
      view.Memo(
        "new-thread-dialog",
        `${app.changed.Version()}:${app.getNewThreadProjectId() ?? ""}:${app.getNewThreadTier()}:${app.getNewThreadIsolate()}:${app.isSpawningThread()}:${newThreadTitleEditor.Version()}:${newThreadPromptEditor.Version()}:${localeId(I18n)}`,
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
              title: t(I18n, "dialog.launchNewThread"),
              description: snap
                ? t(I18n, "dialog.projectLine", { name: snap.project.name })
                : t(I18n, "dialog.startParallel"),
            }),
            ui.divider(),
            ui.col({ w: "full", pad: 16, gap: 12 }, [
              ui.col({ w: "full", gap: 4 }, [
                ui.text(t(I18n, "dialog.threadTitle"), LABEL_FIELD),
                ui.field({
                  key: "new-thread-title",
                  editor: newThreadTitleEditor,
                  placeholder: t(I18n, "dialog.threadTitleExample"),
                }),
              ]),
              ui.col({ w: "full", gap: 4 }, [
                ui.text(t(I18n, "dialog.promptInstructions"), LABEL_FIELD),
                ui.field({
                  key: "new-thread-prompt",
                  editor: newThreadPromptEditor,
                  placeholder: t(I18n, "dialog.promptPlaceholder"),
                  multiline: true,
                  minH: 88,
                  maxH: 180,
                }),
              ]),
              ui.col({ w: "full", gap: 4 }, [
                ui.text(t(I18n, "dialog.modelTier"), LABEL_FIELD),
                ui.select({
                  key: "new-thread-tier",
                  w: "full",
                  value: tier,
                  options: [
                    { value: "fast", label: t(I18n, "dialog.tierFast") },
                    { value: "standard", label: t(I18n, "dialog.tierStandard") },
                    { value: "heavy", label: t(I18n, "dialog.tierHeavy") },
                  ],
                  onChange: view.Handler((ev) => {
                    if (isModelTier(ev.value)) {
                      app.setNewThreadTier(ev.value);
                    }
                  }),
                }),
                ...(tierHintModel
                  ? [
                      ui.text(t(I18n, "dialog.configuredModel", { model: tierHintModel }), {
                        size: 11,
                        color: "text-weaker",
                        mono: true,
                      }),
                    ]
                  : []),
              ]),
              ui.checkbox({
                key: "new-thread-isolate",
                text: t(I18n, "dialog.isolatedWorktree"),
                description: t(I18n, "dialog.isolatedWorktreeDesc"),
                checked: isolate,
                onChange: view.Handler((ev) => {
                  app.setNewThreadIsolate(Boolean(ev.checked));
                }),
              }),
            ]),
            ui.divider(),
            ui.row({ w: "full", px: 16, py: 12, justify: "end", gap: 8 }, [
              ui.button({
                text: t(I18n, "common.cancel"),
                variant: "ghost",
                onPress: view.Handler(() => Dialog.Close()),
              }),
              ui.button({
                text: spawning ? t(I18n, "dialog.launching") : t(I18n, "dialog.launchThread"),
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
  }));
}
