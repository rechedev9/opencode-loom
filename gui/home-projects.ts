import ui from "@opencode/ui";
import { LABEL_MUTED, TEXT_FAINT } from "./constants";
import { homeProjectsDigest } from "./memo-keys";
import { resolveProjectColor, resolveProjectIcon } from "./sidebar";
import type { ProjectSummary, ProjectsApp } from "./types";
import { t, localeId, type Translator } from "./i18n.ts";

export interface HomeProjectsDeps {
  readonly app: ProjectsApp;
  readonly sidebarSignal: { Version(): number };
  readonly openMissionControl: () => void;
}

function renderEmptyHome(view: View, app: ProjectsApp, I18n: Translator): UiNode {
  return ui.frame(
    {
      direction: "row",
      w: "full",
      px: 14,
      py: 12,
      radius: 8,
      fill: "surface-1",
      border: "border-weak",
      borderWidth: 1,
      align: "center",
      justify: "between",
      gap: 10,
    },
    [
      ui.col({ gap: 2, grow: 1, shrink: true, minW: 0 }, [
        ui.text(t(I18n, "home.startTitle"), { size: 13, weight: "medium", color: "text-strong" }),
        ui.text(t(I18n, "home.startDesc"), {
          size: 11,
          color: "text-weak",
          wrap: true,
        }),
      ]),
      ui.button({
        text: t(I18n, "home.createProject"),
        icon: "plus",
        size: "small",
        variant: "primary",
        onPress: view.Handler(() => app.openNewProjectDialog()),
      }),
    ],
  );
}

function renderProjectCard(view: View, app: ProjectsApp, project: ProjectSummary, I18n: Translator): UiNode {
  const icon = resolveProjectIcon(project.icon);
  const color = resolveProjectColor(project.color, project.name);
  return ui.frame(
    {
      key: `home-project-${project.id}`,
      direction: "col",
      w: "full",
      px: 12,
      py: 10,
      gap: 6,
      radius: 8,
      fill: "surface-1",
      border: "border-weak",
      borderWidth: 1,
      hover: "surface-hover",
      press: "surface-press",
      cursor: "pointer",
      help: project.directory || project.name,
      onPress: view.Handler(() => app.openProject(project)),
    },
    [
      ui.row({ w: "full", align: "center", justify: "between", gap: 8 }, [
        ui.row({ align: "center", gap: 7, grow: 1, shrink: true, minW: 0 }, [
          ui.icon(icon, { size: 14, color, shrink: false }),
          ui.text(project.name, {
            size: 13,
            weight: "medium",
            color: "text-strong",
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
                ui.row({ align: "center", gap: 3 }, [
                  ui.loader({ size: 10 }),
                  ui.text(String(project.workingCount), { size: 11, color: "text-muted", tabular: true }),
                ]),
              ]
            : []),
          ...(project.waitingCount > 0
            ? [ui.badge({ text: t(I18n, "home.waitingBadge", { count: project.waitingCount }), variant: "warning" })]
            : []),
          ...(project.workingCount === 0 && project.waitingCount === 0
            ? [ui.text(project.paused ? t(I18n, "home.pausedLower") : t(I18n, "home.threadsCount", { count: project.totalThreads }), TEXT_FAINT)]
            : []),
        ]),
      ]),
      ...(project.goal
        ? [ui.text(project.goal, { size: 11, color: "text-weak", noWrap: true, truncate: true })]
        : []),
    ],
  );
}

function renderArchivedRow(view: View, app: ProjectsApp, project: ProjectSummary, I18n: Translator): UiNode {
  return ui.row({ key: `home-archived-${project.id}`, w: "full", align: "center", gap: 8, px: 4 }, [
    ui.text(project.name, {
      size: 12,
      color: "text-weak",
      noWrap: true,
      truncate: true,
      grow: 1,
      shrink: true,
      minW: 0,
    }),
    ui.button({
      text: t(I18n, "home.unarchive"),
      size: "small",
      variant: "ghost",
      onPress: view.Handler(() => app.handleUnarchiveProject(project)),
    }),
    ui.iconButton({
      icon: "trash",
      size: "small",
      variant: "ghost",
      label: t(I18n, "home.deleteProject", { name: project.name }),
      help: t(I18n, "home.deleteProjectHelp"),
      onPress: view.Handler(() => app.handleDeleteProject(project)),
    }),
  ]);
}

/** Home screen: every project, plus the archived ones, which the session list hides. */
export function registerHomeProjectsSlot(ctx: WindowContext, deps: HomeProjectsDeps): void {
  const { app, sidebarSignal, openMissionControl } = deps;
  let archivedOpen = false;

  ctx.AddSlot({
    id: "projects-home",
    at: "home.main",
    order: 5,
    render: (view) => {
      const { I18n } = app.services;
      // Reactive read only; the Memo key is the visible project digest.
      void sidebarSignal.Version();
      const all = app.getProjects();
      const active = all.filter((project) => project.archived !== true);
      const archived = all.filter((project) => project.archived === true);

      return view.Memo("home-projects", `${homeProjectsDigest(all)}:${archivedOpen ? 1 : 0}:${localeId(I18n)}`, () =>
        ui.col({ w: "full", maxW: 760, px: 16, py: 12, gap: 10 }, [
          ui.row({ w: "full", align: "center", justify: "between", gap: 8 }, [
            ui.row({ align: "center", gap: 6 }, [
              ui.icon("folder", { size: 13, color: "icon-weak" }),
              ui.text(t(I18n, "home.projects"), { size: 12, weight: "semibold", color: "text-muted" }),
            ]),
            ui.row({ align: "center", gap: 6, shrink: false }, [
              ui.button({
                text: "Mission Control",
                size: "small",
                variant: "ghost",
                onPress: view.Handler(openMissionControl),
              }),
              ui.button({
                text: t(I18n, "home.newProject"),
                size: "small",
                variant: "outline",
                onPress: view.Handler(() => app.openNewProjectDialog()),
              }),
            ]),
          ]),
          active.length === 0
            ? renderEmptyHome(view, app, I18n)
            : ui.row(
                { w: "full", cols: active.length === 1 ? 1 : 2, gap: 8, wrap: true },
                active.map((project) => renderProjectCard(view, app, project, I18n)),
              ),
          ...(archived.length > 0
            ? [
                ui.row(
                  {
                    key: "home-archived-toggle",
                    align: "center",
                    gap: 4,
                    px: 4,
                    py: 2,
                    radius: 5,
                    hover: "surface-hover",
                    cursor: "pointer",
                    onPress: view.Handler(() => {
                      archivedOpen = !archivedOpen;
                      app.notifyChanged();
                    }),
                  },
                  [
                    ui.text(t(I18n, "home.archivedCount", { count: archived.length }), LABEL_MUTED),
                    ui.icon(archivedOpen ? "chevron-down" : "chevron-right", {
                      size: 11,
                      color: "icon-weaker",
                      shrink: false,
                    }),
                  ],
                ),
                ...(archivedOpen ? archived.map((project) => renderArchivedRow(view, app, project, I18n)) : []),
              ]
            : []),
        ]),
      );
    },
  });
}
