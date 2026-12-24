import ui from "@opencode/ui";
import { LABEL_MUTED, getProjectFolderColor, renderEmptyState } from "./helpers";
import type { ProjectSummary, ProjectsApp } from "./types";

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
  const folderColor = getProjectFolderColor(project.name);
  const menuAnchorKey = `sidebar-project-menu-${project.id}`;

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
            ui.icon("folder", {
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
            ...(project.waitingCount > 0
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

  ctx.AddSlot({
    id: "projects-sidebar",
    at: "sidebar.section",
    order: 5,
    render: (view) => {
      const projects = app.getProjects();
      const routedId = Sessions.Routed()?.id;
      const activeProjectId = routedId
        ? app.snapshotsBySession.get(routedId)?.project.id
        : undefined;
      let totalWaiting = 0;
      for (const project of projects) {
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

      return view.Memo(
        "sidebar-projects",
        `${app.changed.Version()}:${projects.length}:${totalWaiting}:${activeProjectId ?? ""}`,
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
            ...(projects.length === 0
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
      const folderColor = getProjectFolderColor(snap.project.name);

      return view.Memo(
        "project-header",
        `${props.sessionId}:${props.compact ? 1 : 0}:${version}`,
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
                ui.icon("folder", { size: 13, color: folderColor }),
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
