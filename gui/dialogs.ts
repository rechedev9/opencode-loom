import ui from "@opencode/ui";
import { LABEL_FIELD, TEXT_FAINT } from "./constants";
import { formatInstructionsCounter, isInstructionsOverLimit, instructionsLimitError } from "./input-limits";
import { getProp, getString, isProjectSnapshot, isProjectSummaryList, unwrapRpc } from "./parsers-common";
import { t, localeId, addLocalized } from "./i18n";
import type { GuiMaps, GuiMutableState } from "./rpc-bridge";
import { renderProjectAppearancePicker } from "./sidebar";
import {
  filterAvailableModelTiers,
  PROJECT_TEMPLATES,
  templateDescription,
  templateGoal,
  templateInstructions,
  templateLabel,
} from "./templates";
import type { ProjectSnapshot } from "./types";

export interface ProjectDialogsDeps {
  services: {
    I18n: I18nService;
    Server: ServerService;
    Sessions: SessionsService;
    Tabs: TabsService;
    Layout: LayoutService;
    Dialog: DialogService;
    Toast: ToastService;
    Models?: ModelsService;
  };
  editors: {
    nameEditor: Editor;
    goalEditor: Editor;
    directoryEditor: Editor;
    instructionsEditor: Editor;
  };
  changed: ScriptSignal<[]>;
  state: GuiMutableState;
  maps: Pick<GuiMaps, "snapshotsBySession" | "snapshotsByProject" | "selectedThreadByProject">;
  callbacks: {
    storeSnapshot: (snapshot: ProjectSnapshot) => void;
    refreshAll: (explicitSessionId?: string) => void;
    loadThreadTimeline: (threadID: string, silent?: boolean) => void;
  };
}

export function registerProjectDialogsAndMenus(
  ctx: WindowContext,
  deps: ProjectDialogsDeps,
): void {
  const { I18n, Server, Sessions, Tabs, Layout, Dialog, Toast, Models } = deps.services;
  const { nameEditor, goalEditor, directoryEditor, instructionsEditor } = deps.editors;
  const { changed, state, maps, callbacks } = deps;

  function adoptSessionFromRow(sessionId: string): void {
    if (!sessionId) return;
    task.spawn(async () => {
      const sessionInfo = Sessions.Get(sessionId);
      const defaultName = sessionInfo?.title?.trim() || t(I18n, "dialogs.newProject");
      const entered = await Dialog.PromptAsync({
        title: t(I18n, "dialogs.adoptTitle"),
        body: t(I18n, "dialogs.adoptBody"),
        initial: defaultName,
        placeholder: t(I18n, "dialogs.projectNamePlaceholder"),
        confirmLabel: t(I18n, "dialogs.createProject"),
        cancelLabel: t(I18n, "common.cancel"),
      });
      if (entered === null || entered === undefined) return;
      const name = entered.trim() || defaultName;

      const res = await Server.RpcAsync<unknown>("projects", "adoptSession", {
        sessionID: sessionId,
        name,
        ...(sessionInfo?.directory ? { directory: sessionInfo.directory } : {}),
      });
      if (!res.ok) {
        Toast.Show({
          title: res.error ?? t(I18n, "dialogs.adoptFailed"),
          variant: "error",
        });
        return;
      }
      const rawSnap = getProp(unwrapRpc(res.json), "snapshot");
      if (isProjectSnapshot(rawSnap)) {
        callbacks.storeSnapshot(rawSnap);
        Tabs.Open({ sessionId: rawSnap.project.coordinatorSessionID, focus: true });
        Layout.OpenPanel("overview");
        Toast.Show({ title: t(I18n, "dialogs.projectCreated", { name: rawSnap.project.name }), variant: "success" });
        callbacks.refreshAll(rawSnap.project.coordinatorSessionID);
      } else {
        Toast.Show({ title: t(I18n, "dialogs.projectCreatedPlain"), variant: "success" });
        callbacks.refreshAll(sessionId);
      }
    });
  }

  function moveSessionFromRow(sessionId: string): void {
    if (!sessionId) return;
    task.spawn(async () => {
      if (state.projects.length === 0) {
        const listRes = await Server.RpcAsync<unknown>("projects", "listProjects", {});
        if (listRes.ok) {
          const rawProjects = getProp(unwrapRpc(listRes.json), "projects");
          if (isProjectSummaryList(rawProjects)) {
            state.projects = rawProjects;
          }
        }
      }
      if (state.projects.length === 0) {
        Toast.Show({
          title: t(I18n, "dialogs.noProjects"),
          variant: "error",
        });
        return;
      }

      const sessionInfo = Sessions.Get(sessionId);
      const sessionLabel = sessionInfo?.title?.trim() || sessionId;
      const pickedProjectId = await Dialog.SelectAsync({
        title: t(I18n, "dialogs.moveTitle"),
        body: t(I18n, "dialogs.moveBody", { label: sessionLabel }),
        placeholder: t(I18n, "dialogs.filterProjects"),
        options: state.projects.map((project) => ({
          value: project.id,
          label: project.name,
          description: project.directory || t(I18n, "dialogs.threadsCount", { count: project.totalThreads }),
        })),
      });
      if (!pickedProjectId) return;

      const res = await Server.RpcAsync<unknown>("projects", "moveSessionToProject", {
        projectID: pickedProjectId,
        sessionID: sessionId,
      });
      if (!res.ok) {
        Toast.Show({
          title: res.error ?? t(I18n, "dialogs.moveFailed"),
          variant: "error",
        });
        return;
      }

      const payload = unwrapRpc(res.json);
      const rawSnap = getProp(payload, "snapshot");
      if (isProjectSnapshot(rawSnap)) {
        callbacks.storeSnapshot(rawSnap);
      }
      const threadId = getString(getProp(payload, "thread"), "id");
      const targetProject = state.projects.find((p) => p.id === pickedProjectId);
      Toast.Show({
        title: targetProject
          ? t(I18n, "dialogs.sessionMoved", { name: targetProject.name })
          : t(I18n, "dialogs.sessionMovedPlain"),
        variant: "success",
      });

      let targetSnap = isProjectSnapshot(rawSnap)
        ? rawSnap
        : maps.snapshotsByProject.get(pickedProjectId);
      if (!targetSnap) {
        const snapRes = await Server.RpcAsync<unknown>("projects", "getProject", {
          projectID: pickedProjectId,
        });
        if (snapRes.ok) {
          const fetchedSnap = getProp(unwrapRpc(snapRes.json), "snapshot");
          if (isProjectSnapshot(fetchedSnap)) {
            callbacks.storeSnapshot(fetchedSnap);
            targetSnap = fetchedSnap;
          }
        }
      }

      if (targetSnap && threadId) {
        maps.selectedThreadByProject.set(targetSnap.project.id, threadId);
        state.selectedThreadId = threadId;
        state.activeTab = "threads";
        state.threadSubTab = "chat";
        Tabs.Open({ sessionId: targetSnap.project.coordinatorSessionID, focus: true });
        Layout.OpenPanel("overview");
        callbacks.loadThreadTimeline(threadId, false);
      }
      callbacks.refreshAll(
        targetSnap ? targetSnap.project.coordinatorSessionID : targetProject?.coordinatorSessionID,
      );
    });
  }

  // Snapshots load per opened project; the summaries cover the Coordinators of the rest.
  const isOutsideProjects = (sessionId: string): boolean =>
    Boolean(sessionId) &&
    !maps.snapshotsBySession.has(sessionId) &&
    !state.projects.some((project) => project.coordinatorSessionID === sessionId);

  // Session row context menu items
  addLocalized(I18n.Changed, () => ctx.AddMenuItem({
    menu: "session.row",
    id: "adopt-as-project",
    title: t(I18n, "dialogs.adoptTitle"),
    icon: "folder-add-left",
    order: 20,
    when: isOutsideProjects,
    run: (sessionId) => adoptSessionFromRow(sessionId),
  }));

  addLocalized(I18n.Changed, () => ctx.AddMenuItem({
    menu: "session.row",
    id: "move-to-project",
    title: t(I18n, "dialogs.moveTitle") + "...",
    icon: "branch",
    order: 21,
    when: isOutsideProjects,
    run: (sessionId) => moveSessionFromRow(sessionId),
  }));

  // Dialog: New project
  addLocalized(I18n.Changed, () => ctx.AddDialog({
    id: "new-project",
    title: t(I18n, "dialogs.newProject"),
    size: "medium",
    render: (view) =>
      view.Memo(
        "new-project-dialog",
        `${changed.Version()}:${state.selectedTemplateId}:${state.newProjectIcon}:${state.newProjectColor}:${state.creatingProject}:${nameEditor.Version()}:${goalEditor.Version()}:${directoryEditor.Version()}:${instructionsEditor.Version()}:${localeId(I18n)}`,
        () => {
          const activeTemplate = PROJECT_TEMPLATES.find((t) => t.id === state.selectedTemplateId);
          const instructionsText = instructionsEditor.Text();
          const instructionsOverLimit = isInstructionsOverLimit(instructionsText);
          return ui.col({ w: "full" }, [
            ui.dialogHeader({
              title: t(I18n, "dialogs.newProject"),
              description: t(I18n, "dialogs.newProjectDesc"),
            }),
            ui.divider(),
            ui.col({ w: "full", pad: 16, gap: 12 }, [
              ui.col({ w: "full", gap: 6 }, [
                ui.text(t(I18n, "dialogs.template"), LABEL_FIELD),
                ui.row({ w: "full", gap: 6, wrap: true }, [
                  ...PROJECT_TEMPLATES.map((tpl) => {
                    const isSelected = state.selectedTemplateId === tpl.id;
                    return ui.button({
                      key: `new-project-tpl-${tpl.id}`,
                      text: templateLabel(tpl, I18n),
                      size: "small",
                      variant: isSelected ? "primary" : "outline",
                      help: templateDescription(tpl, I18n),
                      onPress: view.Handler(() => {
                        state.selectedTemplateId = tpl.id;
                        instructionsEditor.SetText(templateInstructions(tpl, I18n));
                        const currentGoal = goalEditor.Text().trim();
                        const goalCameFromTemplate = PROJECT_TEMPLATES.some(
                          (other) =>
                            (other.goal && other.goal === currentGoal) ||
                            templateGoal(other, I18n) === currentGoal,
                        );
                        if (!currentGoal || goalCameFromTemplate) {
                          goalEditor.SetText(templateGoal(tpl, I18n));
                        }
                        changed.Fire();
                      }),
                    });
                  }),
                ]),
                ...(activeTemplate
                  ? [
                      ui.text(
                        activeTemplate.modelTiers
                          ? t(I18n, "dialogs.includesSuggestedTiers", {
                              description: templateDescription(activeTemplate, I18n),
                            })
                          : templateDescription(activeTemplate, I18n),
                        TEXT_FAINT,
                      ),
                    ]
                  : []),
              ]),
              ui.col({ w: "full", gap: 4 }, [
                ui.text(t(I18n, "dialogs.projectName"), LABEL_FIELD),
                ui.field({ key: "project-name", editor: nameEditor, placeholder: t(I18n, "dialogs.projectNameExample") }),
              ]),
              renderProjectAppearancePicker(view, {
                keyPrefix: "new-project",
                selectedIcon: state.newProjectIcon,
                selectedColor: state.newProjectColor,
                projectName: nameEditor.Text().trim() || t(I18n, "dialogs.projectFallbackName"),
                onSelectIcon: (icon) => {
                  state.newProjectIcon = icon;
                  changed.Fire();
                },
                onSelectColor: (color) => {
                  state.newProjectColor = state.newProjectColor === color ? "" : color;
                  changed.Fire();
                },
              },
                I18n,
              ),
              ui.col({ w: "full", gap: 4 }, [
                ui.text(t(I18n, "dialogs.goalOptional"), LABEL_FIELD),
                ui.field({
                  key: "project-goal",
                  editor: goalEditor,
                  placeholder: t(I18n, "dialogs.goalExample"),
                }),
              ]),
              ui.col({ w: "full", gap: 4 }, [
                ui.text(t(I18n, "dialogs.repoFolderOptional"), LABEL_FIELD),
                ui.field({
                  key: "project-dir",
                  editor: directoryEditor,
                  placeholder: t(I18n, "dialogs.repoFolderPlaceholder"),
                  mono: true,
                }),
              ]),
              ui.col({ w: "full", gap: 4 }, [
                ui.text(t(I18n, "dialogs.permanentInstructions"), LABEL_FIELD),
                ui.field({
                  key: "project-instructions",
                  editor: instructionsEditor,
                  placeholder: t(I18n, "dialogs.permanentInstructionsPlaceholder"),
                  multiline: true,
                  minH: 72,
                  maxH: 140,
                }),
                ui.text(
                  instructionsOverLimit
                    ? `${formatInstructionsCounter(instructionsText, I18n)}${t(I18n, "dialogs.overMax")}`
                    : formatInstructionsCounter(instructionsText, I18n),
                  {
                    size: 11,
                    color: instructionsOverLimit ? "status-danger" : "text-weaker",
                    tabular: true,
                  },
                ),
              ]),
            ]),
            ui.divider(),
            ui.row({ w: "full", px: 16, py: 12, justify: "end", gap: 8 }, [
              ui.button({
                text: t(I18n, "common.cancel"),
                variant: "ghost",
                onPress: view.Handler(() => Dialog.Close()),
              }),
              ui.button({
                text: state.creatingProject ? t(I18n, "dialogs.creating") : t(I18n, "dialogs.createProjectBtn"),
                variant: "primary",
                disabled: state.creatingProject || !nameEditor.Text().trim() || instructionsOverLimit,
                loading: state.creatingProject,
                onPress: view.Handler(() => {
                  const name = nameEditor.Text().trim();
                  if (!name) {
                    Toast.Show({ title: t(I18n, "dialogs.writeName") });
                    return;
                  }
                  const instructionsError = instructionsLimitError(instructionsEditor.Text(), I18n);
                  if (instructionsError) {
                    Toast.Show({ title: instructionsError, variant: "error" });
                    return;
                  }
                  const chosenTemplate = PROJECT_TEMPLATES.find(
                    (t) => t.id === state.selectedTemplateId,
                  );
                  state.creatingProject = true;
                  changed.Fire();
                  task.spawn(async () => {
                    try {
                      const goal = goalEditor.Text().trim();
                      const directory = directoryEditor.Text().trim();
                      const instructions = instructionsEditor.Text().trim();
                      const icon = state.newProjectIcon.trim();
                      const color = state.newProjectColor.trim();
                      const createPayload: Record<string, unknown> = {
                        name,
                        ...(goal ? { goal } : {}),
                        ...(directory ? { directory } : {}),
                        ...(instructions ? { instructions } : {}),
                        pinned: true,
                        ...(icon ? { icon } : {}),
                        ...(color ? { color } : {}),
                      };
                      const res = await Server.RpcAsync<unknown>(
                        "projects",
                        "createProject",
                        createPayload,
                      );
                      const rawSnap = getProp(unwrapRpc(res.json), "snapshot");
                      if (res.ok && isProjectSnapshot(rawSnap)) {
                        let finalSnap = rawSnap;
                        if (chosenTemplate && chosenTemplate.modelTiers) {
                          const catalog = Models ? Models.List() : [];
                          const available = filterAvailableModelTiers(
                            chosenTemplate.modelTiers,
                            catalog,
                          );
                          const hasTiers = Object.keys(available.tiers).length > 0;
                          if (hasTiers) {
                            const tierRes = await Server.RpcAsync<unknown>(
                              "projects",
                              "updateProject",
                              {
                                projectID: rawSnap.project.id,
                                modelTiers: available.tiers,
                              },
                            );
                            if (tierRes.ok) {
                              const updatedSnap = getProp(unwrapRpc(tierRes.json), "snapshot");
                              if (isProjectSnapshot(updatedSnap)) {
                                finalSnap = updatedSnap;
                              }
                            }
                          }
                          if (available.skipped.length > 0) {
                            const skippedLabel = available.skipped
                              .map((item) => `${item.tier} (${item.model})`)
                              .join(", ");
                            Toast.Show({
                              title: t(I18n, "dialogs.tiersSkipped", { list: skippedLabel }),
                            });
                          }
                        }
                        callbacks.storeSnapshot(finalSnap);
                        Dialog.Close();
                        Tabs.Open({
                          sessionId: finalSnap.project.coordinatorSessionID,
                          focus: true,
                        });
                        Layout.OpenPanel("overview");
                        callbacks.refreshAll(finalSnap.project.coordinatorSessionID);
                      } else {
                        Toast.Show({
                          title: res.error ?? t(I18n, "dialogs.createFailed"),
                          variant: "error",
                        });
                      }
                    } finally {
                      state.creatingProject = false;
                      changed.Fire();
                    }
                  });
                }),
              }),
            ]),
          ]);
        },
      ),
  }));
}
