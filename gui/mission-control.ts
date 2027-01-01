import ui from "@opencode/ui";
import { LABEL_MUTED, TEXT_FAINT, TEXT_HINT } from "./constants";
import { formatPrBadgeText, formatRelativeTime, statusIcon } from "./format";
import { missionControlBodyMode } from "./mission-control-state";
import { t, type Translator } from "./i18n";
import { displaySubtitle } from "./stored-text";
import type {
  AttentionThreadItem,
  MissionControlCallbacks,
  MissionControlState,
  ProjectSummary,
  WorkspaceOverview,
} from "./types";

export type { MissionControlCallbacks, MissionControlState };

function emptyWorkspaceOverview(): WorkspaceOverview {
  return {
    totalProjects: 0,
    totalWorking: 0,
    totalWaiting: 0,
    totalReview: 0,
    totalQueued: 0,
    totalSnoozed: 0,
    projects: [],
    attentionThreads: [],
  };
}

function renderMetricChip(
  key: string,
  label: string,
  count: number,
  iconNode: UiNode,
  fill: Color,
  countColor: Color,
): UiNode {
  return ui.frame(
    {
      key,
      direction: "row",
      px: 9,
      py: 5,
      gap: 6,
      radius: 6,
      align: "center",
      fill,
      border: "border-weak",
      borderWidth: 1,
    },
    [
      iconNode,
      ui.text(String(count), {
        size: 12,
        weight: "semibold",
        color: countColor,
        tabular: true,
        noWrap: true,
      }),
      ui.text(label, {
        size: 11,
        color: "text-weak",
        noWrap: true,
      }),
    ],
  );
}

function renderAttentionCard(
  view: View,
  item: AttentionThreadItem,
  callbacks: MissionControlCallbacks,
  translator?: Translator,
): UiNode {
  const { thread } = item;
  const reasonText = (
    displaySubtitle(thread.waitingReason || thread.subtitle, translator) ||
    thread.lastReportedSummary ||
    thread.goal ||
    ""
  ).trim();
  const hasPr = Boolean(thread.prNumber !== undefined || thread.prUrl || thread.prInfo);
  const prText = hasPr ? formatPrBadgeText(thread.prNumber, thread.prInfo, translator) : "";
  const prVariant =
    thread.prInfo?.checkStatus === "failing"
      ? "danger"
      : thread.prInfo?.checkStatus === "passing"
        ? "success"
        : thread.prInfo?.checkStatus === "pending"
          ? "warning"
          : "subtle";
  const collisionsCount = thread.collisions ? thread.collisions.length : 0;

  return ui.frame(
    {
      key: `mc-attn-${item.projectID}-${thread.id}`,
      direction: "col",
      w: "full",
      px: 10,
      py: 8,
      gap: 5,
      radius: 7,
      fill: "surface-1",
      hover: "surface-hover",
      press: "surface-press",
      border: "border-weak",
      borderWidth: 1,
      cursor: "pointer",
      help: translator ? t(translator, "mc.openThread", { title: thread.title, project: item.projectName }) : `Abrir ${thread.title} en ${item.projectName}`,
      onPress: view.Handler(() => callbacks.onOpenAttentionThread(item.projectID, thread)),
    },
    [
      ui.row({ w: "full", align: "center", justify: "between", gap: 6 }, [
        ui.row({ align: "center", gap: 6, grow: 1, shrink: true, minW: 0 }, [
          statusIcon(thread.status),
          ui.text(thread.title, {
            size: 12,
            weight: "medium",
            color: "text-strong",
            noWrap: true,
            truncate: true,
            grow: 1,
            shrink: true,
            minW: 0,
          }),
        ]),
        ui.badge({
          text: item.projectName,
          variant: "subtle",
        }),
      ]),
      ...(reasonText
        ? [
            ui.text(reasonText, {
              size: 11,
              color: "text-weak",
              maxLines: 2,
            }),
          ]
        : []),
      ...(hasPr || collisionsCount > 0 || thread.branch || thread.updatedAt > 0
        ? [
            ui.row({ w: "full", align: "center", justify: "between", gap: 6 }, [
              ui.row({ align: "center", gap: 5, grow: 1, shrink: true, minW: 0, wrap: true }, [
                ...(hasPr
                  ? [
                      ui.badge({
                        text: prText,
                        icon: "github",
                        variant: prVariant,
                        mono: true,
                      }),
                    ]
                  : []),
                ...(collisionsCount > 0
                  ? [
                      ui.badge({
                        text:
                          collisionsCount === 1
                            ? (translator ? t(translator, "mc.collisionOne") : "1 colisión")
                            : translator ? t(translator, "mc.collisionMany", { count: collisionsCount }) : `${collisionsCount} colisiones`,
                        icon: "warning",
                        variant: "warning",
                      }),
                    ]
                  : []),
                ...(thread.branch && !hasPr
                  ? [
                      ui.row({ align: "center", gap: 3, shrink: true, minW: 0 }, [
                        ui.icon("branch", { size: 10, color: "icon-weaker" }),
                        ui.text(thread.branch, {
                          size: 10,
                          color: "text-weaker",
                          mono: true,
                          noWrap: true,
                          truncate: true,
                          maxW: 160,
                        }),
                      ]),
                    ]
                  : []),
              ]),
              ...(thread.updatedAt > 0
                ? [
                    ui.text(formatRelativeTime(thread.updatedAt, translator), {
                      size: 10,
                      color: "text-weaker",
                      tabular: true,
                      noWrap: true,
                      shrink: false,
                    }),
                  ]
                : []),
            ]),
          ]
        : []),
    ],
  );
}

function renderAttentionGroup(
  view: View,
  key: string,
  title: string,
  items: AttentionThreadItem[],
  callbacks: MissionControlCallbacks,
  translator?: Translator,
): UiNode {
  return ui.col({ key, w: "full", gap: 5 }, [
    ui.row({ w: "full", align: "center", gap: 6 }, [
      ui.text(title, {
        size: 11,
        weight: "semibold",
        color: "text-weak",
      }),
      ui.text(String(items.length), {
        size: 11,
        color: "text-faint",
        tabular: true,
      }),
    ]),
    ...items.map((item) => renderAttentionCard(view, item, callbacks, translator)),
  ]);
}

function renderProjectRow(
  view: View,
  project: ProjectSummary,
  isActive: boolean,
  callbacks: MissionControlCallbacks,
  translator?: Translator,
): UiNode {
  const subtitle = project.directory || project.goal || "";
  return ui.frame(
    {
      key: `mc-proj-${project.id}`,
      direction: "row",
      w: "full",
      px: 10,
      py: 7,
      gap: 8,
      radius: 7,
      align: "center",
      justify: "between",
      fill: "surface-1",
      selected: isActive,
      hover: "surface-hover",
      press: "surface-press",
      border: "border-weak",
      borderWidth: 1,
      cursor: "pointer",
      help: subtitle || project.name,
      onPress: view.Handler(() => callbacks.onOpenProject(project)),
    },
    [
      ui.row({ align: "center", gap: 7, grow: 1, shrink: true, minW: 0 }, [
        ui.icon("folder", {
          size: 13,
          color: isActive ? "icon-strong" : "icon-weak",
          shrink: false,
        }),
        ui.col({ grow: 1, shrink: true, minW: 0, gap: 1 }, [
          ui.row({ align: "center", gap: 5, minW: 0 }, [
            ui.text(project.name, {
              size: 12,
              weight: isActive ? "semibold" : "medium",
              color: "text-strong",
              noWrap: true,
              truncate: true,
              shrink: true,
              minW: 0,
            }),
            ...(project.paused
              ? [ui.badge({ text: translator ? t(translator, "mc.paused") : "Pausa", variant: "subtle" })]
              : []),
          ]),
          ...(subtitle
            ? [
                ui.text(subtitle, {
                  size: 10,
                  color: "text-weaker",
                  noWrap: true,
                  truncate: true,
                }),
              ]
            : []),
        ]),
      ]),
      ui.row({ align: "center", gap: 5, shrink: false }, [
        ...(project.waitingCount > 0
          ? [
              ui.badge({
                text: String(project.waitingCount),
                icon: "circle-exclamation",
                variant: "warning",
              }),
            ]
          : []),
        ...(project.reviewCount > 0
          ? [
              ui.badge({
                text: String(project.reviewCount),
                icon: "circle-check",
                variant: "success",
              }),
            ]
          : []),
        ...(project.workingCount > 0
          ? [
              ui.row({ align: "center", gap: 3 }, [
                ui.loader({ size: 10 }),
                ui.text(String(project.workingCount), {
                  size: 11,
                  color: "text-weak",
                  tabular: true,
                }),
              ]),
            ]
          : []),
        ui.text(
          translator ? t(translator, "mc.threads", { count: project.totalThreads }) : project.totalThreads === 1 ? "1 hilo" : `${project.totalThreads} hilos`,
          {
            size: 11,
            color: "text-faint",
            tabular: true,
            noWrap: true,
          },
        ),
      ]),
    ],
  );
}

export function renderMissionControlView(
  view: View,
  state: MissionControlState,
  callbacks: MissionControlCallbacks,
  translator?: Translator,
): UiNode {
  const overview = state.overview ?? emptyWorkspaceOverview();
  const waitingItems = overview.attentionThreads.filter(
    (item) => item.thread.status === "waiting_on_you",
  );
  const reviewItems = overview.attentionThreads.filter(
    (item) => item.thread.status === "ready_for_review",
  );
  const otherAttentionItems = overview.attentionThreads.filter(
    (item) =>
      item.thread.status !== "waiting_on_you" &&
      item.thread.status !== "ready_for_review",
  );
  const totalAttention = overview.attentionThreads.length;
  const bodyMode = missionControlBodyMode(state);
  const errorMessage = state.error;
  const errorBanner = errorMessage
    ? ui.frame(
        {
          key: "mc-error-banner",
          direction: "row",
          w: "full",
          px: 10,
          py: 8,
          gap: 8,
          radius: 6,
          align: "center",
          justify: "between",
          fill: "status-danger-bg",
          border: "border-weak",
          borderWidth: 1,
        },
        [
          ui.row({ align: "center", gap: 6, grow: 1, shrink: true, minW: 0 }, [
            ui.icon("circle-exclamation", { size: 13, tone: "danger", shrink: false }),
            ui.text(errorMessage, {
              size: 11,
              color: "text-strong",
              wrap: true,
              grow: 1,
              shrink: true,
              minW: 0,
            }),
          ]),
          ui.button({
            text: translator ? t(translator, "mc.retry") : "Reintentar",
            size: "small",
            variant: "outline",
            onPress: view.Handler(() => callbacks.onRefresh()),
          }),
        ],
      )
    : null;

  return ui.col({ w: "full", h: "full", fill: "bg-base" }, [
    // ZONE 1: Fixed header
    ui.col({ w: "full", shrink: false }, [
      ui.row({ w: "full", px: 10, py: 8, align: "center", justify: "between", gap: 6 }, [
        ui.row({ align: "center", gap: 6, grow: 1, shrink: true, minW: 0 }, [
          ...(callbacks.onBack
            ? [
                ui.iconButton({
                  icon: "chevron-left",
                  size: "small",
                  variant: "ghost",
                  label: translator ? t(translator, "mc.back") : "Volver",
                  help: translator ? t(translator, "mc.backHelp") : "Volver al proyecto",
                  onPress: view.Handler(() => {
                    if (callbacks.onBack) callbacks.onBack();
                  }),
                }),
              ]
            : []),
          ui.icon("window-analytics", { size: 14, color: "icon-strong", shrink: false }),
          ui.text("Mission Control", {
            size: 13,
            weight: "semibold",
            color: "text-strong",
            noWrap: true,
            truncate: true,
            grow: 1,
            shrink: true,
            minW: 0,
          }),
        ]),
        ui.row({ align: "center", gap: 4, shrink: false }, [
          ui.iconButton({
            icon: "refresh",
            size: "small",
            variant: "ghost",
            label: translator ? t(translator, "panels.refresh") : "Refrescar",
            help: translator ? t(translator, "mc.refreshHelp") : "Refrescar estado global",
            disabled: state.loading,
            onPress: view.Handler(() => callbacks.onRefresh()),
          }),
          ui.button({
            text: translator ? t(translator, "panels.newProject") : "Nuevo proyecto",
            icon: "plus",
            size: "small",
            variant: overview.projects.length === 0 ? "primary" : "outline",
            help: translator ? t(translator, "mc.newProjectHelp") : "Crear un nuevo proyecto",
            onPress: view.Handler(() => callbacks.onNewProject()),
          }),
        ]),
      ]),
      ui.divider(),
    ]),

    // ZONE 2: Scrollable body
    ui.col(
      {
        key: "mission-control-body",
        w: "full",
        grow: 1,
        shrink: true,
        minH: 0,
        scrollY: true,
        px: 10,
        py: 10,
        gap: 14,
      },
      [
        ...(bodyMode === "error-only"
          ? errorBanner
            ? [errorBanner]
            : []
          : [
              ...(errorBanner ? [errorBanner] : []),
              ...(state.loading && !state.overview
                ? [
                    ui.row({ w: "full", align: "center", gap: 8, py: 12 }, [
                      ui.loader({ size: 14 }),
                      ui.text(translator ? t(translator, "mc.loading") : "Cargando Mission Control...", TEXT_HINT),
                    ]),
                  ]
                : [
              // Global metrics chips
              ui.col({ w: "full", gap: 6 }, [
                ui.text(translator ? t(translator, "mc.globalSummary") : "Resumen global", LABEL_MUTED),
                ui.row({ w: "full", wrap: true, gap: 6 }, [
                  renderMetricChip(
                    "mc-metric-working",
                    translator ? t(translator, "status.working") : "Trabajando",
                    overview.totalWorking,
                    overview.totalWorking > 0
                      ? ui.loader({ size: 11 })
                      : ui.icon("code", { size: 12, color: "icon-weak" }),
                    "surface-1",
                    overview.totalWorking > 0 ? "text-strong" : "text-weak",
                  ),
                  renderMetricChip(
                    "mc-metric-waiting",
                    translator ? t(translator, "filter.waiting") : "Esperando",
                    overview.totalWaiting,
                    ui.icon("circle-exclamation", {
                      size: 12,
                      ...(overview.totalWaiting > 0
                        ? { tone: "warning" }
                        : { color: "icon-weak" }),
                    }),
                    overview.totalWaiting > 0 ? "status-warning-bg" : "surface-1",
                    overview.totalWaiting > 0 ? "text-strong" : "text-weak",
                  ),
                  renderMetricChip(
                    "mc-metric-review",
                    translator ? t(translator, "group.ready_for_review") : "Listos para revisar",
                    overview.totalReview,
                    ui.icon("circle-check", {
                      size: 12,
                      ...(overview.totalReview > 0
                        ? { tone: "success" }
                        : { color: "icon-weak" }),
                    }),
                    overview.totalReview > 0 ? "status-success-bg" : "surface-1",
                    overview.totalReview > 0 ? "text-strong" : "text-weak",
                  ),
                  renderMetricChip(
                    "mc-metric-queued",
                    translator ? t(translator, "status.queued") : "En cola",
                    overview.totalQueued,
                    ui.icon("bullet-list", { size: 12, color: "icon-weak" }),
                    "surface-1",
                    overview.totalQueued > 0 ? "text-strong" : "text-weak",
                  ),
                  renderMetricChip(
                    "mc-metric-snoozed",
                    translator ? t(translator, "group.snoozed") : "Pospuestos",
                    overview.totalSnoozed,
                    ui.icon("clock", { size: 12, color: "icon-weak" }),
                    "surface-1",
                    overview.totalSnoozed > 0 ? "text-strong" : "text-weak",
                  ),
                ]),
              ]),

              // Unified Attention Required inbox
              ui.col({ w: "full", gap: 8 }, [
                ui.row({ w: "full", align: "center", justify: "between", gap: 6 }, [
                  ui.row({ align: "center", gap: 6 }, [
                    ui.text(translator ? t(translator, "mc.attention") : "Atención requerida", LABEL_MUTED),
                    ...(totalAttention > 0
                      ? [
                          ui.badge({
                            text: String(totalAttention),
                            variant: waitingItems.length > 0 ? "warning" : "success",
                          }),
                        ]
                      : []),
                  ]),
                ]),
                ...(totalAttention === 0
                  ? [
                      ui.frame(
                        {
                          key: "mc-attention-empty",
                          direction: "row",
                          w: "full",
                          px: 10,
                          py: 10,
                          gap: 8,
                          radius: 7,
                          align: "center",
                          fill: "surface-1",
                          border: "border-weak",
                          borderWidth: 1,
                        },
                        [
                          ui.icon("circle-check", { size: 13, tone: "success", shrink: false }),
                          ui.text(
                            translator ? t(translator, "mc.allCaughtUp") : "Todo al día. No hay hilos esperando tu respuesta ni revisiones pendientes.",
                            TEXT_FAINT,
                          ),
                        ],
                      ),
                    ]
                  : [
                      ...(waitingItems.length > 0
                        ? [
                            renderAttentionGroup(
                              view,
                              "mc-attn-waiting",
                              translator ? t(translator, "status.waiting_on_you") : "Esperando tu respuesta",
                              waitingItems,
                              callbacks,
                              translator,
                            ),
                          ]
                        : []),
                      ...(reviewItems.length > 0
                        ? [
                            renderAttentionGroup(
                              view,
                              "mc-attn-review",
                              translator ? t(translator, "group.ready_for_review") : "Listos para revisar",
                              reviewItems,
                              callbacks,
                              translator,
                            ),
                          ]
                        : []),
                      ...(otherAttentionItems.length > 0
                        ? [
                            renderAttentionGroup(
                              view,
                              "mc-attn-other",
                              translator ? t(translator, "mc.otherNotices") : "Otros avisos",
                              otherAttentionItems,
                              callbacks,
                              translator,
                            ),
                          ]
                        : []),
                    ]),
              ]),

              // Compact projects list
              ui.col({ w: "full", gap: 6 }, [
                ui.row({ w: "full", align: "center", gap: 6 }, [
                  ui.text(translator ? t(translator, "panels.projects") : "Proyectos", LABEL_MUTED),
                  ui.text(String(overview.totalProjects), {
                    size: 11,
                    color: "text-faint",
                    tabular: true,
                  }),
                ]),
                ...(overview.projects.length === 0
                  ? [
                      ui.frame(
                        {
                          key: "mc-projects-empty",
                          direction: "col",
                          w: "full",
                          px: 12,
                          py: 14,
                          gap: 8,
                          radius: 7,
                          align: "center",
                          fill: "surface-1",
                          border: "border-weak",
                          borderWidth: 1,
                        },
                        [
                          ui.text(translator ? t(translator, "mc.noProjects") : "No hay proyectos creados todavía.", TEXT_HINT),
                          ui.button({
                            text: translator ? t(translator, "panels.newProject") : "Nuevo proyecto",
                            icon: "plus",
                            size: "small",
                            variant: "primary",
                            onPress: view.Handler(() => callbacks.onNewProject()),
                          }),
                        ],
                      ),
                    ]
                  : overview.projects.map((project) =>
                      renderProjectRow(
                        view,
                        project,
                        project.id === state.activeProjectID,
                        callbacks,
                        translator,
                      ),
                    )),
              ]),
            ]),
          ]),
      ],
    ),
  ]);
}
