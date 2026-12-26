import ui from "@opencode/ui";
import { LABEL_MUTED, PROJECT_COLOR_CHOICES, PROJECT_ICON_CHOICES, getProjectFolderColor } from "./constants";
import { renderEmptyState } from "./format";
import type { ProjectSummary, ProjectsApp } from "./types";

export function resolveProjectIcon(icon: string | undefined): BuiltinIconName {
  const trimmed = icon?.trim();
  if (trimmed) {
    for (const choice of PROJECT_ICON_CHOICES) {
      if (choice.icon === trimmed) return choice.icon;
    }
  }
  return "folder";
}

export function resolveProjectColor(color: string | undefined, name: string): SemanticToken {
  const trimmed = color?.trim();
  if (trimmed) {
    for (const choice of PROJECT_COLOR_CHOICES) {
      if (choice.color === trimmed) return choice.color;
    }
  }
  return getProjectFolderColor(name);
}

export function renderProjectAppearancePicker(
  view: View,
  opts: {
    keyPrefix: string;
    selectedIcon: string;
    selectedColor: string;
    projectName: string;
    onSelectIcon: (icon: BuiltinIconName) => void;
    onSelectColor: (color: SemanticToken) => void;
  },
): UiNode {
  const previewIcon = resolveProjectIcon(opts.selectedIcon);
  const previewColor = resolveProjectColor(opts.selectedColor, opts.projectName || "proyecto");

  return ui.col({ w: "full", gap: 6 }, [
    ui.row({ w: "full", align: "center", justify: "between", gap: 8, wrap: true }, [
      ui.row({ align: "center", gap: 6 }, [
        ui.icon(previewIcon, { size: 14, color: previewColor, shrink: false }),
        ui.text("Icono y color", { size: 12, weight: "medium", color: "text-strong" }),
      ]),
      ui.row({ align: "center", gap: 5, shrink: false }, [
        ...PROJECT_COLOR_CHOICES.map((choice) => {
          const isSelected = opts.selectedColor === choice.color;
          return ui.box({
            key: `${opts.keyPrefix}-color-${choice.color}`,
            w: 16,
            h: 16,
            radius: 8,
            fill: choice.color,
            border: isSelected ? "border-focus" : "border-weak",
            borderWidth: isSelected ? 2 : 1,
            cursor: "pointer",
            help: choice.label,
            label: `Color ${choice.label}`,
            onPress: view.Handler(() => opts.onSelectColor(choice.color)),
          });
        }),
      ]),
    ]),
    ui.row({ w: "full", align: "center", gap: 3, wrap: true }, [
      ...PROJECT_ICON_CHOICES.map((choice) => {
        const isSelected = previewIcon === choice.icon;
        return ui.iconButton({
          key: `${opts.keyPrefix}-icon-${choice.icon}`,
          icon: choice.icon,
          size: "small",
          variant: isSelected ? "primary" : "ghost",
          label: choice.label,
          help: choice.label,
          onPress: view.Handler(() => opts.onSelectIcon(choice.icon)),
        });
      }),
    ]),
  ]);
}

export interface SidebarCallbacks {
  onOpenMissionControl?: () => void;
}

function renderSidebarProjectRow(
  view: View,
  app: ProjectsApp,
  project: ProjectSummary,
  activeProjectId: string | undefined,
): UiNode {
  const { Menu } = app.services;
  const isActive = project.id === activeProjectId;
  const folderIcon = resolveProjectIcon(project.icon);
  const folderColor = resolveProjectColor(project.color, project.name);
  const menuAnchorKey = `sidebar-project-menu-${project.id}`;
  const notificationsMuted = project.notifications === "off";

  return ui.row(
    {
      key: project.id,
      w: "full",
      pl: 2,
      pr: 2,
      py: 0,
      radius: 6,
      align: "center",
      justify: "between",
      gap: 2,
      selected: isActive,
      hover: "surface-hover",
      hoverGroup: true,
    },
    [
      ui.row(
        {
          align: "center",
          justify: "between",
          gap: 6,
          grow: 1,
          shrink: true,
          minW: 0,
          px: 4,
          py: 3,
          radius: 5,
          press: "surface-press",
          cursor: "pointer",
          help: project.directory || project.name,
          onPress: view.Handler(() => app.openProject(project)),
        },
        [
          ui.row({ align: "center", gap: 7, grow: 1, shrink: true, minW: 0 }, [
            ui.icon(folderIcon, {
              size: 13,
              color: folderColor,
              shrink: false,
            }),
            ui.text(project.name, {
              size: 12,
              weight: isActive ? "semibold" : "regular",
              color: isActive ? "text-strong" : "text-chrome",
              noWrap: true,
              truncate: true,
              grow: 1,
              shrink: true,
              minW: 0,
            }),
          ]),
          ui.row({ align: "center", gap: 5, shrink: false }, [
            ...(project.workingCount > 0
              ? [
                  ui.loader({ size: 10 }),
                  ...(project.workingCount > 1
                    ? [
                        ui.text(String(project.workingCount), {
                          size: 11,
                          color: "text-faint",
                          tabular: true,
                        }),
                      ]
                    : []),
                ]
              : []),
            ...(project.waitingCount > 0 && !notificationsMuted
              ? [
                  ui.box({
                    w: 6,
                    h: 6,
                    radius: 3,
                    fill: "status-info",
                    shrink: false,
                    help:
                      project.waitingCount === 1
                        ? "1 hilo esperando tu respuesta"
                        : `${project.waitingCount} hilos esperando tu respuesta`,
                  }),
                ]
              : []),
            ...(project.waitingCount === 0 &&
            project.workingCount === 0 &&
            project.paused
              ? [
                  ui.text("pausa", {
                    size: 10,
                    color: "text-faint",
                    noWrap: true,
                  }),
                ]
              : []),
          ]),
        ],
      ),
      ui.box({ revealOnHover: true, shrink: false }, [
        ui.iconButton({
          key: menuAnchorKey,
          icon: "outline-dots",
          size: "small",
          variant: "ghost",
          label: `Acciones de ${project.name}`,
          help: "Acciones del proyecto",
          menuTrigger: true,
          onPress: view.Handler(async () => {
            const picked = await Menu.OpenAsync({
              anchorKey: menuAnchorKey,
              side: "right",
              align: "start",
              label: project.name,
              items: [
                {
                  id: "open",
                  title: "Abrir",
                  icon: "folder",
                },
                {
                  id: "settings",
                  title: "Ajustes",
                  icon: "settings-gear",
                },
                { kind: "separator" },
                {
                  id: "toggle-pin",
                  title: project.pinned ? "Desfijar" : "Fijar",
                  icon: "status",
                },
                {
                  id: "toggle-pause",
                  title: project.paused ? "Reanudar" : "Pausar",
                  icon: project.paused ? "refresh" : "stop",
                },
                {
                  id: "notifications",
                  title: "Notificaciones",
                  icon: "status",
                },
                { kind: "separator" },
                {
                  id: "toggle-archive",
                  title: project.archived === true ? "Desarchivar" : "Archivar",
                  icon: project.archived === true ? "arrow-undo-down" : "archive",
                },
                { kind: "separator" },
                {
                  id: "delete",
                  title: "Eliminar",
                  icon: "trash",
                  danger: true,
                },
              ],
            });
            if (picked === "open") {
              app.openProject(project);
            } else if (picked === "settings") {
              app.openProjectSettingsBySummary(project);
            } else if (picked === "toggle-pin") {
              app.handleToggleProjectPin(project);
            } else if (picked === "toggle-pause") {
              app.handleToggleProjectPause(project);
            } else if (picked === "notifications") {
              app.handleProjectNotifications(project);
            } else if (picked === "toggle-archive") {
              if (project.archived === true) app.handleUnarchiveProject(project);
              else app.handleArchiveProject(project);
            } else if (picked === "delete") {
              app.handleDeleteProject(project);
            }
          }),
        }),
      ]),
    ],
  );
}

export function registerSidebarSlot(
  ctx: WindowContext,
  app: ProjectsApp,
  callbacks?: SidebarCallbacks,
): void {
  const { Sessions, Layout } = app.services;
  let archivedProjectsOpen = false;

  ctx.AddSlot({
    id: "projects-sidebar",
    at: "sidebar.section",
    order: 5,
    render: (view) => {
      const allProjects = app.getProjects();
      const projects = allProjects.filter((p) => p.archived !== true);
      const archivedProjects = allProjects.filter((p) => p.archived === true);
      const routedId = Sessions.Routed()?.id;
      const activeProjectId = routedId
        ? app.snapshotsBySession.get(routedId)?.project.id
        : undefined;
      let totalWaiting = 0;
      for (const project of projects) {
        if (project.notifications === "off") continue;
        totalWaiting += Math.max(0, project.waitingCount);
      }

      const pinnedProjects = projects.filter((p) => p.pinned);
      const unpinnedProjects = projects.filter((p) => !p.pinned);
      const primarySectionTitle = pinnedProjects.length > 0 ? "Fijados" : "Proyectos";

      const openMissionControl = (): void => {
        if (callbacks?.onOpenMissionControl) {
          callbacks.onOpenMissionControl();
        } else {
          Layout.OpenPanel("mission-control");
        }
      };

      const projectsDigest = allProjects
        .map(
          (p) =>
            `${p.id}:${p.pinned ? 1 : 0}:${p.paused ? 1 : 0}:${p.archived === true ? 1 : 0}:${p.notifications ?? "important"}:${p.workingCount}:${p.waitingCount}:${p.icon ?? ""}:${p.color ?? ""}:${p.name}`,
        )
        .join(",");

      return view.Memo(
        "sidebar-projects",
        `${app.changed.Version()}:${projectsDigest}:${totalWaiting}:${activeProjectId ?? ""}`,
        () =>
          ui.col({ w: "full", px: 8, py: 6, gap: 2 }, [
            ui.row({ w: "full", align: "center", justify: "between", px: 4, pb: 2 }, [
              ui.text(primarySectionTitle, LABEL_MUTED),
              ui.row({ align: "center", gap: 2, shrink: false }, [
                totalWaiting > 0
                  ? ui.row(
                      {
                        key: "sidebar-mission-control",
                        align: "center",
                        gap: 4,
                        px: 5,
                        py: 2,
                        radius: 5,
                        hover: "surface-hover",
                        press: "surface-press",
                        cursor: "pointer",
                        help: `Abrir Mission Control (${totalWaiting} esperando)`,
                        onPress: view.Handler(openMissionControl),
                      },
                      [
                        ui.icon("dot-grid", { size: 12, color: "icon-weak" }),
                        ui.box({
                          w: 5,
                          h: 5,
                          radius: 3,
                          fill: "status-info",
                          shrink: false,
                        }),
                        ui.text(String(totalWaiting), {
                          size: 11,
                          color: "text-muted",
                          tabular: true,
                        }),
                      ],
                    )
                  : ui.iconButton({
                      key: "sidebar-mission-control",
                      icon: "dot-grid",
                      size: "small",
                      variant: "ghost",
                      label: "Mission Control",
                      help: "Abrir Mission Control",
                      onPress: view.Handler(openMissionControl),
                    }),
                ui.iconButton({
                  icon: "plus",
                  size: "small",
                  variant: "ghost",
                  label: "Nuevo proyecto",
                  help: "Nuevo proyecto",
                  onPress: view.Handler(() => app.openNewProjectDialog()),
                }),
              ]),
            ]),
            ...(allProjects.length === 0
              ? [
                  renderEmptyState({
                    icon: "folder",
                    title: "Sin proyectos",
                    body: "Crea un proyecto para coordinar hilos en paralelo.",
                    actionLabel: "Crear proyecto",
                    actionIcon: "plus",
                    onAction: view.Handler(() => app.openNewProjectDialog()),
                  }),
                ]
              : [
                  ...pinnedProjects.map((project) =>
                    renderSidebarProjectRow(view, app, project, activeProjectId),
                  ),
                  ...(pinnedProjects.length > 0 && unpinnedProjects.length > 0
                    ? [
                        ui.row({ w: "full", px: 4, pt: 6, pb: 2 }, [
                          ui.text("Proyectos", LABEL_MUTED),
                        ]),
                      ]
                    : []),
                  ...unpinnedProjects.map((project) =>
                    renderSidebarProjectRow(view, app, project, activeProjectId),
                  ),
                  ...(archivedProjects.length > 0
                    ? [
                        ui.row(
                          {
                            key: "sidebar-archived-toggle",
                            w: "full",
                            px: 4,
                            pt: 6,
                            pb: 2,
                            align: "center",
                            justify: "between",
                            gap: 4,
                            radius: 5,
                            hover: "surface-hover",
                            cursor: "pointer",
                            help: `${archivedProjects.length} proyectos archivados`,
                            onPress: view.Handler(() => {
                              archivedProjectsOpen = !archivedProjectsOpen;
                              app.notifyChanged();
                            }),
                          },
                          [
                            ui.text(`Archivados · ${archivedProjects.length}`, LABEL_MUTED),
                            ui.icon(archivedProjectsOpen ? "chevron-down" : "chevron-right", {
                              size: 11,
                              color: "icon-weaker",
                              shrink: false,
                            }),
                          ],
                        ),
                        ...(archivedProjectsOpen
                          ? archivedProjects.map((project) =>
                              renderSidebarProjectRow(view, app, project, activeProjectId),
                            )
                          : []),
                      ]
                    : []),
                ]),
          ]),
      );
    },
  });
}

export function registerProjectHeaderSlot(ctx: WindowContext, app: ProjectsApp): void {
  const { Layout, Tabs } = app.services;

  ctx.AddSlot({
    id: "project-header",
    at: "session.header",
    order: 10,
    render: (view, props) => {
      const version = app.changed.Version();
      if (!props.sessionId) return null;
      const snap = app.snapshotsBySession.get(props.sessionId);
      if (!snap) return null;
      const isWorker = props.sessionId !== snap.project.coordinatorSessionID;
      const folderIcon = resolveProjectIcon(snap.project.icon);
      const folderColor = resolveProjectColor(snap.project.color, snap.project.name);

      return view.Memo(
        "project-header",
        `${props.sessionId}:${props.compact ? 1 : 0}:${version}:${folderIcon}:${folderColor}`,
        () =>
          ui.row({ align: "center", gap: 4, shrink: false }, [
            ui.row(
              {
                align: "center",
                gap: 6,
                px: 6,
                py: 3,
                radius: 5,
                hover: "surface-hover",
                cursor: "pointer",
                help: "Abrir panel de hilos del proyecto",
                onPress: view.Handler(() => Layout.TogglePanel("overview")),
              },
              [
                ui.icon(folderIcon, { size: 13, color: folderColor }),
                ui.text(snap.project.name, {
                  size: 12,
                  weight: "medium",
                  color: "text-chrome",
                  noWrap: true,
                  truncate: true,
                  maxW: props.compact ? 120 : 200,
                }),
                ...(snap.project.paused
                  ? [ui.badge({ text: "Pausado", variant: "subtle" })]
                  : []),
              ],
            ),
            ui.iconButton({
              icon: "settings-gear",
              size: "small",
              variant: "ghost",
              label: "Ajustes",
              help: "Ajustes del proyecto",
              onPress: view.Handler(() => app.openProjectSettings(snap)),
            }),
            ...(isWorker
              ? [
                  ui.button({
                    text: "← Coordinador",
                    size: "small",
                    variant: "ghost-muted",
                    help: "Volver al chat del coordinador",
                    onPress: view.Handler(() => {
                      Tabs.Open({ sessionId: snap.project.coordinatorSessionID, focus: true });
                      Layout.OpenPanel("overview");
                    }),
                  }),
                ]
              : []),
          ]),
      );
    },
  });
}
