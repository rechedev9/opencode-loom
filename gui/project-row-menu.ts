import type { ProjectSummary, ProjectsApp } from "./types";
import { t, addLocalized } from "./i18n.ts";

interface ProjectRowAction {
  readonly id: string;
  readonly titleKey: string;
  readonly icon: IconName;
  readonly when?: (project: ProjectSummary) => boolean;
  readonly run: (project: ProjectSummary) => void;
}

/** Project actions in the right-click menu of its row in the host's session list. */
export function registerProjectRowMenu(ctx: WindowContext, app: ProjectsApp): void {
  const { I18n } = app.services;
  const actions: ProjectRowAction[] = [
    {
      id: "project-new-thread",
      titleKey: "rowMenu.newThread",
      icon: "plus",
      when: (project) => project.archived !== true,
      run: (project) => app.openNewThreadDialog(project.id),
    },
    {
      id: "project-settings",
      titleKey: "rowMenu.settings",
      icon: "settings-gear",
      run: (project) => app.openProjectSettingsBySummary(project),
    },
    {
      id: "project-notifications",
      titleKey: "rowMenu.notifications",
      icon: "status",
      run: (project) => app.handleProjectNotifications(project),
    },
    {
      id: "project-pause",
      titleKey: "rowMenu.pause",
      icon: "stop",
      when: (project) => !project.paused && project.archived !== true,
      run: (project) => app.handleToggleProjectPause(project),
    },
    {
      id: "project-resume",
      titleKey: "rowMenu.resume",
      icon: "refresh",
      when: (project) => project.paused && project.archived !== true,
      run: (project) => app.handleToggleProjectPause(project),
    },
    {
      id: "project-archive",
      titleKey: "rowMenu.archive",
      icon: "archive",
      when: (project) => project.archived !== true,
      run: (project) => app.handleArchiveProject(project),
    },
    {
      id: "project-unarchive",
      titleKey: "rowMenu.unarchive",
      icon: "arrow-undo-down",
      when: (project) => project.archived === true,
      run: (project) => app.handleUnarchiveProject(project),
    },
    {
      id: "project-delete",
      titleKey: "rowMenu.delete",
      icon: "trash",
      run: (project) => app.handleDeleteProject(project),
    },
  ];
  const projectOf = (sessionId: string): ProjectSummary | undefined =>
    sessionId ? app.getProjects().find((project) => project.coordinatorSessionID === sessionId) : undefined;

  actions.forEach((action, index) => {
    addLocalized(I18n.Changed, () => ctx.AddMenuItem({
      menu: "session.row",
      id: action.id,
      title: t(I18n, action.titleKey),
      icon: action.icon,
      order: 30 + index,
      when: (sessionId) => {
        const project = projectOf(sessionId);
        return project !== undefined && (action.when?.(project) ?? true);
      },
      run: (sessionId) => {
        const project = projectOf(sessionId);
        if (project) action.run(project);
      },
    }));
  });
}
