/** Pure rules for how a project's Coordinator chat shows in the host's session list. */

import { t, type Translator } from "./i18n.ts";

export interface ProjectRowState {
  readonly coordinatorSessionID: string;
  readonly waitingCount: number;
  readonly workingCount: number;
  readonly paused: boolean;
  readonly archived?: boolean;
  readonly notifications?: string;
}

export interface ProjectRowOwner {
  readonly badge: string;
  readonly hideFromList: boolean;
}

export function projectBadge(project: ProjectRowState, translator?: Translator): string {
  if (project.waitingCount > 0 && project.notifications !== "off") {
    const count = project.waitingCount;
    if (translator) return t(translator, "badge.waiting", { count });
    return count === 1 ? "1 te espera" : `${count} te esperan`;
  }
  if (project.workingCount > 0) {
    const count = project.workingCount;
    return translator ? t(translator, "badge.working", { count }) : `${count} en marcha`;
  }
  if (project.paused) return translator ? t(translator, "badge.paused") : "Pausado";
  return translator ? t(translator, "badge.project") : "Proyecto";
}

export function planProjectOwners(
  projects: readonly ProjectRowState[],
  translator?: Translator,
): Map<string, ProjectRowOwner> {
  const owners = new Map<string, ProjectRowOwner>();
  for (const project of projects) {
    if (!project.coordinatorSessionID) continue;
    owners.set(project.coordinatorSessionID, {
      badge: projectBadge(project, translator),
      hideFromList: project.archived === true,
    });
  }
  return owners;
}
