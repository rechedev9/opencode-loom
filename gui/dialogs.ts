import ui from "@opencode/ui";
import { LABEL_FIELD, TEXT_FAINT } from "./constants";
import { getProp, getString, isProjectSnapshot, isProjectSummaryList, unwrapRpc } from "./parsers-common";
import type { GuiMaps, GuiMutableState } from "./rpc-bridge";
import { renderProjectAppearancePicker } from "./sidebar";
import { PROJECT_TEMPLATES } from "./templates";
import type { ProjectSnapshot } from "./types";

export interface ProjectDialogsDeps {
  services: {
    Server: ServerService;
    Sessions: SessionsService;
    Tabs: TabsService;
    Layout: LayoutService;
    Dialog: DialogService;
    Toast: ToastService;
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
  const { Server, Sessions, Tabs, Layout, Dialog, Toast } = deps.services;
  const { nameEditor, goalEditor, directoryEditor, instructionsEditor } = deps.editors;
  const { changed, state, maps, callbacks } = deps;

  function adoptSessionFromRow(sessionId: string): void {
    if (!sessionId) return;
    task.spawn(async () => {
      const sessionInfo = Sessions.Get(sessionId);
      const defaultName = sessionInfo?.title?.trim() || "Nuevo proyecto";
      const entered = await Dialog.PromptAsync({
        title: "Convertir en proyecto (Loom)",
        body: "Elige un nombre para el proyecto. Esta sesión pasará a ser el Coordinador.",
        initial: defaultName,
        placeholder: "Nombre del proyecto",
        confirmLabel: "Crear proyecto",
        cancelLabel: "Cancelar",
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
          title: res.error ?? "No se pudo convertir la sesión en proyecto",
          variant: "error",
        });
        return;
      }
      const rawSnap = getProp(unwrapRpc(res.json), "snapshot");
      if (isProjectSnapshot(rawSnap)) {
        callbacks.storeSnapshot(rawSnap);
        Tabs.Open({ sessionId: rawSnap.project.coordinatorSessionID, focus: true });
        Layout.OpenPanel("overview");
        Toast.Show({ title: `Proyecto "${rawSnap.project.name}" creado`, variant: "success" });
        callbacks.refreshAll(rawSnap.project.coordinatorSessionID);
      } else {
        Toast.Show({ title: "Proyecto creado", variant: "success" });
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
          title: "No hay proyectos disponibles en Loom. Crea uno primero.",
          variant: "error",
        });
        return;
      }

      const sessionInfo = Sessions.Get(sessionId);
      const sessionLabel = sessionInfo?.title?.trim() || sessionId;
      const pickedProjectId = await Dialog.SelectAsync({
        title: "Mover a proyecto (Loom)",
        body: `Selecciona el proyecto de destino para "${sessionLabel}":`,
        placeholder: "Filtrar proyectos...",
        options: state.projects.map((project) => ({
          value: project.id,
          label: project.name,
          description: project.directory || `${project.totalThreads} hilos`,
        })),
      });
      if (!pickedProjectId) return;

      const res = await Server.RpcAsync<unknown>("projects", "moveSessionToProject", {
        projectID: pickedProjectId,
        sessionID: sessionId,
      });
      if (!res.ok) {
        Toast.Show({
          title: res.error ?? "No se pudo mover la sesión al proyecto",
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
          ? `Sesión movida a "${targetProject.name}"`
          : "Sesión movida al proyecto",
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

  // Session row context menu items
  ctx.AddMenuItem({
    menu: "session.row",
    id: "adopt-as-project",
    title: "Convertir en proyecto (Loom)",
    icon: "folder-add-left",
    order: 20,
    when: (sessionId) => Boolean(sessionId) && !maps.snapshotsBySession.has(sessionId),
    run: (sessionId) => adoptSessionFromRow(sessionId),
  });

  ctx.AddMenuItem({
    menu: "session.row",
    id: "move-to-project",
    title: "Mover a proyecto (Loom)...",
    icon: "branch",
    order: 21,
    when: (sessionId) => Boolean(sessionId) && !maps.snapshotsBySession.has(sessionId),
    run: (sessionId) => moveSessionFromRow(sessionId),
  });

  // Dialog: New project
  ctx.AddDialog({
    id: "new-project",
    title: "Nuevo proyecto",
    size: "medium",
    render: (view) =>
      view.Memo(
        "new-project-dialog",
        `${changed.Version()}:${state.selectedTemplateId}:${state.newProjectIcon}:${state.newProjectColor}:${state.creatingProject}:${nameEditor.Version()}:${goalEditor.Version()}:${directoryEditor.Version()}:${instructionsEditor.Version()}`,
        () => {
          const activeTemplate = PROJECT_TEMPLATES.find((t) => t.id === state.selectedTemplateId);
          return ui.col({ w: "full" }, [
            ui.dialogHeader({
              title: "Nuevo proyecto",
              description: "Crea un coordinador con hilos paralelos y memoria compartida.",
            }),
            ui.divider(),
            ui.col({ w: "full", pad: 16, gap: 12 }, [
              ui.col({ w: "full", gap: 6 }, [
                ui.text("Plantilla", LABEL_FIELD),
                ui.row({ w: "full", gap: 6, wrap: true }, [
                  ...PROJECT_TEMPLATES.map((tpl) => {
                    const isSelected = state.selectedTemplateId === tpl.id;
                    return ui.button({
                      key: `new-project-tpl-${tpl.id}`,
                      text: tpl.label,
                      size: "small",
                      variant: isSelected ? "primary" : "outline",
                      help: tpl.description,
                      onPress: view.Handler(() => {
                        state.selectedTemplateId = tpl.id;
                        instructionsEditor.SetText(tpl.instructions);
                        const currentGoal = goalEditor.Text().trim();
                        const goalCameFromTemplate = PROJECT_TEMPLATES.some(
                          (other) => other.goal && other.goal === currentGoal,
                        );
                        if (!currentGoal || goalCameFromTemplate) {
                          goalEditor.SetText(tpl.goal ?? "");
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
                          ? `${activeTemplate.description} (incluye tiers sugeridos)`
                          : activeTemplate.description,
                        TEXT_FAINT,
                      ),
                    ]
                  : []),
              ]),
              ui.col({ w: "full", gap: 4 }, [
                ui.text("Nombre del proyecto", LABEL_FIELD),
                ui.field({ key: "project-name", editor: nameEditor, placeholder: "Ej. ClipHub" }),
              ]),
              renderProjectAppearancePicker(view, {
                keyPrefix: "new-project",
                selectedIcon: state.newProjectIcon,
                selectedColor: state.newProjectColor,
                projectName: nameEditor.Text().trim() || "proyecto",
                onSelectIcon: (icon) => {
                  state.newProjectIcon = icon;
                  changed.Fire();
                },
                onSelectColor: (color) => {
                  state.newProjectColor = state.newProjectColor === color ? "" : color;
                  changed.Fire();
                },
              }),
              ui.col({ w: "full", gap: 4 }, [
                ui.text("Objetivo principal (opcional)", LABEL_FIELD),
                ui.field({
                  key: "project-goal",
                  editor: goalEditor,
                  placeholder: "Ej. Coordinar issues, PRs y mejoras",
                }),
              ]),
              ui.col({ w: "full", gap: 4 }, [
                ui.text("Carpeta del repositorio (opcional)", LABEL_FIELD),
                ui.field({
                  key: "project-dir",
                  editor: directoryEditor,
                  placeholder: "C:\\Users\\...\\mi-repo",
                  mono: true,
                }),
              ]),
              ui.col({ w: "full", gap: 4 }, [
                ui.text("Instrucciones permanentes", LABEL_FIELD),
                ui.field({
                  key: "project-instructions",
                  editor: instructionsEditor,
                  placeholder: "Reglas de ramas, tests obligatorios, convenciones...",
                  multiline: true,
                  minH: 72,
                  maxH: 140,
                }),
              ]),
            ]),
            ui.divider(),
            ui.row({ w: "full", px: 16, py: 12, justify: "end", gap: 8 }, [
              ui.button({
                text: "Cancelar",
                variant: "ghost",
                onPress: view.Handler(() => Dialog.Close()),
              }),
              ui.button({
                text: state.creatingProject ? "Creando..." : "Crear proyecto",
                variant: "primary",
                disabled: state.creatingProject || !nameEditor.Text().trim(),
                loading: state.creatingProject,
                onPress: view.Handler(() => {
                  const name = nameEditor.Text().trim();
                  if (!name) {
                    Toast.Show({ title: "Escribe un nombre para el proyecto" });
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
                      let res = await Server.RpcAsync<unknown>(
                        "projects",
                        "createProject",
                        createPayload,
                      );
                      if (!res.ok && res.status === 400 && (icon || color)) {
                        res = await Server.RpcAsync<unknown>("projects", "createProject", {
                          name,
                          ...(goal ? { goal } : {}),
                          ...(directory ? { directory } : {}),
                          ...(instructions ? { instructions } : {}),
                          pinned: true,
                        });
                      }
                      const rawSnap = getProp(unwrapRpc(res.json), "snapshot");
                      if (res.ok && isProjectSnapshot(rawSnap)) {
                        let finalSnap = rawSnap;
                        if (chosenTemplate && chosenTemplate.modelTiers) {
                          const tierRes = await Server.RpcAsync<unknown>(
                            "projects",
                            "updateProject",
                            {
                              projectID: rawSnap.project.id,
                              modelTiers: chosenTemplate.modelTiers,
                            },
                          );
                          if (tierRes.ok) {
                            const updatedSnap = getProp(unwrapRpc(tierRes.json), "snapshot");
                            if (isProjectSnapshot(updatedSnap)) {
                              finalSnap = updatedSnap;
                            }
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
                          title: res.error ?? "No se pudo crear el proyecto",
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
  });
}
