import ui from "@opencode/ui";
import { LABEL_FIELD, LABEL_MUTED, TEXT_FAINT, TEXT_HINT } from "./constants";
import { contextItemIcon } from "./format";
import { formatModelRef } from "./parsers-common";
import type {
  ArtifactRecord,
  ContextItemAddKind,
  ProjectSnapshot,
  ProjectsApp,
} from "./types";

export interface ContextViewCallbacks {
  onPreviewArtifact?: (artifact: ArtifactRecord, projectID: string, sessionId: string) => void;
  onExportHandoff?: (projectID: string) => void;
}

export function renderContextTab(
  view: View,
  app: ProjectsApp,
  snap: ProjectSnapshot,
  sessionId: string,
  callbacks?: ContextViewCallbacks,
): UiNode[] {
  const coordModel = formatModelRef(snap.project.coordinatorModel);
  const threadModel = formatModelRef(snap.project.threadModel);
  const memoryBusyKey = app.getMemoryBusyKey();
  const removingContextId = app.getRemovingContextId();

  return [
    // Context header with HANDOFF export
    ui.row({ w: "full", align: "center", justify: "between", gap: 6 }, [
      ui.text("Contexto del proyecto", LABEL_MUTED),
      ...(callbacks?.onExportHandoff
        ? [
            ui.button({
              key: `export-handoff-${snap.project.id}`,
              text: "Exportar HANDOFF.md",
              icon: "download",
              size: "small",
              variant: "ghost-muted",
              help: "Generar y copiar HANDOFF.md del proyecto",
              onPress: view.Handler(() => {
                if (callbacks.onExportHandoff) {
                  callbacks.onExportHandoff(snap.project.id);
                }
              }),
            }),
          ]
        : []),
    ]),

    // Goal & Instructions
    ui.col({ w: "full", gap: 6 }, [
      ui.row({ w: "full", align: "center", justify: "between" }, [
        ui.text("Instrucciones", LABEL_MUTED),
        ui.button({
          text: "Editar",
          size: "small",
          variant: "ghost-muted",
          onPress: view.Handler(() => app.openProjectSettings(snap)),
        }),
      ]),
      ...(snap.project.goal
        ? [
            ui.text(snap.project.goal, {
              size: 12,
              weight: "medium",
              color: "text-strong",
              wrap: true,
            }),
          ]
        : []),
      ui.frame(
        {
          direction: "col",
          w: "full",
          px: 10,
          py: 8,
          radius: 6,
          fill: "surface-1",
          border: "border-weak",
          borderWidth: 1,
        },
        [
          ui.text(
            snap.project.instructions || "Sin instrucciones permanentes configuradas.",
            {
              size: 12,
              color: snap.project.instructions ? "text-base" : "text-weaker",
              wrap: true,
              selectable: true,
            },
          ),
        ],
      ),
    ]),

    // Models summary (if configured)
    ...(coordModel || threadModel
      ? [
          ui.col({ w: "full", gap: 6 }, [
            ui.text("Modelos por defecto", LABEL_MUTED),
            ui.frame(
              {
                direction: "col",
                w: "full",
                px: 10,
                py: 8,
                gap: 4,
                radius: 6,
                fill: "surface-1",
                border: "border-weak",
                borderWidth: 1,
              },
              [
                ...(coordModel
                  ? [
                      ui.row({ w: "full", align: "center", justify: "between", gap: 8 }, [
                        ui.text("Coordinador", TEXT_HINT),
                        ui.text(coordModel, {
                          size: 11,
                          color: "text-strong",
                          mono: true,
                          noWrap: true,
                          truncate: true,
                        }),
                      ]),
                    ]
                  : []),
                ...(threadModel
                  ? [
                      ui.row({ w: "full", align: "center", justify: "between", gap: 8 }, [
                        ui.text("Hilos", TEXT_HINT),
                        ui.text(threadModel, {
                          size: 11,
                          color: "text-strong",
                          mono: true,
                          noWrap: true,
                          truncate: true,
                        }),
                      ]),
                    ]
                  : []),
              ],
            ),
          ]),
        ]
      : []),

    // Artifacts
    ...(snap.project.artifacts.length > 0
      ? [
          ui.col({ w: "full", gap: 6 }, [
            ui.text(`Artefactos (${snap.project.artifacts.length})`, LABEL_MUTED),
            ...snap.project.artifacts.map((artifact) =>
              ui.row(
                {
                  key: artifact.id,
                  w: "full",
                  align: "start",
                  justify: "between",
                  gap: 6,
                  px: 6,
                  py: 5,
                  radius: 6,
                  fill: "surface-1",
                  border: "border-weak",
                  borderWidth: 1,
                },
                [
                  ui.col(
                    {
                      grow: 1,
                      shrink: true,
                      minW: 0,
                      px: 4,
                      py: 2,
                      gap: 2,
                      radius: 5,
                      hover: "surface-hover",
                      cursor: "pointer",
                      help: `Vista previa de ${artifact.title}`,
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
                      ui.row({ w: "full", align: "center", gap: 6 }, [
                        ui.icon("file-document", { size: 12, color: "icon-weak", shrink: false }),
                        ui.text(artifact.title, {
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
                      ...(artifact.summary
                        ? [
                            ui.text(artifact.summary, {
                              size: 11,
                              color: "text-weak",
                              maxLines: 2,
                            }),
                          ]
                        : []),
                      ui.text(artifact.path, {
                        size: 10,
                        color: "text-weaker",
                        mono: true,
                        noWrap: true,
                        truncate: true,
                      }),
                    ],
                  ),
                  ui.iconButton({
                    icon: "open-file",
                    size: "small",
                    variant: "ghost",
                    label: `Abrir ${artifact.title} en Workspace`,
                    help: "Abrir archivo en Workspace",
                    shrink: false,
                    onPress: view.Handler(() =>
                      app.handleOpenContextTarget(
                        artifact.path,
                        "file",
                        snap.project.directory,
                        sessionId,
                      ),
                    ),
                  }),
                ],
              ),
            ),
          ]),
        ]
      : []),

    // Shared memory
    ui.col({ w: "full", gap: 6 }, [
      ui.row({ w: "full", align: "center", justify: "between" }, [
        ui.text(`Memoria compartida (${snap.project.memory.length})`, LABEL_MUTED),
        ui.button({
          text: "Gestionar",
          size: "small",
          variant: "ghost-muted",
          onPress: view.Handler(() => app.openProjectSettings(snap)),
        }),
      ]),
      ...(snap.project.memory.length === 0
        ? [ui.text("Sin recuerdos guardados todavía.", TEXT_FAINT)]
        : snap.project.memory.map((entry) =>
            ui.frame(
              {
                key: entry.key,
                direction: "col",
                w: "full",
                px: 10,
                py: 7,
                gap: 2,
                radius: 6,
                fill: "surface-1",
                border: "border-weak",
                borderWidth: 1,
              },
              [
                ui.row({ w: "full", align: "center", justify: "between", gap: 6 }, [
                  ui.text(entry.key, {
                    size: 11,
                    weight: "semibold",
                    color: "text-strong",
                    mono: true,
                    noWrap: true,
                    truncate: true,
                  }),
                  ui.iconButton({
                    icon: "trash",
                    size: "small",
                    variant: "ghost",
                    label: `Borrar ${entry.key}`,
                    help: "Borrar entrada de memoria",
                    disabled: memoryBusyKey === entry.key,
                    onPress: view.Handler(() => app.handleDeleteMemory(snap.project.id, entry.key)),
                  }),
                ]),
                ui.text(entry.content, {
                  size: 11,
                  color: "text-weak",
                  wrap: true,
                  selectable: true,
                }),
              ],
            ),
          )),
    ]),

    // Linked context items (interactive + add/open/remove)
    ui.col({ w: "full", gap: 6 }, [
      ui.row({ w: "full", align: "center", justify: "between" }, [
        ui.text(`Contexto vinculado (${snap.project.contextItems.length})`, LABEL_MUTED),
        ui.button({
          text: "Añadir",
          icon: "plus",
          size: "small",
          variant: "ghost-muted",
          help: "Añadir archivo, carpeta o URL al contexto del proyecto",
          onPress: view.Handler(() => app.openAddContextDialog(snap.project.id)),
        }),
      ]),
      ...(snap.project.contextItems.length === 0
        ? [
            ui.text(
              "Sin rutas ni enlaces vinculados. Usa + Añadir para adjuntar archivos, carpetas o URLs.",
              TEXT_FAINT,
            ),
          ]
        : snap.project.contextItems.map((item) => {
            const busyRemove = removingContextId === item.id;
            return ui.row(
              {
                key: item.id,
                w: "full",
                align: "center",
                justify: "between",
                gap: 6,
                px: 6,
                py: 4,
                radius: 6,
                fill: "surface-1",
                border: "border-weak",
                borderWidth: 1,
              },
              [
                ui.row(
                  {
                    align: "center",
                    gap: 8,
                    grow: 1,
                    shrink: true,
                    minW: 0,
                    px: 4,
                    py: 3,
                    radius: 5,
                    hover: "surface-hover",
                    cursor: "pointer",
                    help: `Abrir ${item.target}`,
                    onPress: view.Handler(() =>
                      app.handleOpenContextTarget(
                        item.target,
                        item.kind,
                        snap.project.directory,
                        sessionId,
                      ),
                    ),
                  },
                  [
                    ui.icon(contextItemIcon(item.kind), {
                      size: 13,
                      color: "icon-weak",
                      shrink: false,
                    }),
                    ui.col({ grow: 1, shrink: true, minW: 0, gap: 1 }, [
                      ui.text(item.label, {
                        size: 12,
                        weight: "medium",
                        color: "text-strong",
                        noWrap: true,
                        truncate: true,
                      }),
                      ui.text(item.target, {
                        size: 10,
                        color: "text-weaker",
                        mono: true,
                        noWrap: true,
                        truncate: true,
                      }),
                    ]),
                  ],
                ),
                ui.iconButton({
                  icon: "trash",
                  size: "small",
                  variant: "ghost",
                  label: `Eliminar ${item.label}`,
                  help: "Quitar elemento de contexto",
                  disabled: busyRemove,
                  onPress: view.Handler(() =>
                    app.handleRemoveContextItem(snap.project.id, item.id, sessionId),
                  ),
                }),
              ],
            );
          })),
    ]),
  ];
}

export function renderAutomationsTab(
  view: View,
  app: ProjectsApp,
  snap: ProjectSnapshot,
): UiNode[] {
  const state = app.getAutomationsState(snap.project.id);
  const deletingId = app.getDeletingAutomationId();

  return [
    ui.row({ w: "full", align: "center", justify: "between", gap: 8 }, [
      ui.text("Tareas programadas", LABEL_MUTED),
      ui.row({ align: "center", gap: 4 }, [
        ui.iconButton({
          icon: "refresh",
          size: "small",
          variant: "ghost",
          label: "Actualizar automatizaciones",
          help: "Actualizar automatizaciones",
          disabled: state.loading,
          onPress: view.Handler(() => app.loadAutomations(snap.project.id, true)),
        }),
        ...(!state.disabled
          ? [
              ui.button({
                text: "Nueva",
                icon: "plus",
                size: "small",
                variant: "outline",
                onPress: view.Handler(() => app.openNewAutomationDialog(snap.project.id)),
              }),
            ]
          : []),
      ]),
    ]),

    ...(state.loading && !state.loaded
      ? [
          ui.row({ w: "full", align: "center", gap: 8, py: 12 }, [
            ui.loader({ size: 13 }),
            ui.text("Cargando tareas programadas...", TEXT_HINT),
          ]),
        ]
      : []),

    ...(state.disabled
      ? [
          ui.frame(
            {
              direction: "col",
              w: "full",
              px: 12,
              py: 12,
              gap: 6,
              radius: 8,
              fill: "surface-1",
              border: "border-weak",
              borderWidth: 1,
            },
            [
              ui.row({ align: "center", gap: 6 }, [
                ui.icon("clock", { size: 14, color: "icon-weak" }),
                ui.text("Automatizaciones desactivadas", {
                  size: 12,
                  weight: "semibold",
                  color: "text-strong",
                }),
              ]),
              ui.text(
                state.disabledReason ??
                  "Las tareas programadas están desactivadas en el servidor actual. Actívalas en la configuración para programar ejecuciones periódicas.",
                {
                  size: 11,
                  color: "text-weak",
                  wrap: true,
                },
              ),
            ],
          ),
        ]
      : []),

    ...(!state.disabled && state.error
      ? [
          ui.frame(
            {
              direction: "col",
              w: "full",
              px: 10,
              py: 8,
              gap: 6,
              radius: 6,
              fill: "status-danger-bg",
            },
            [
              ui.text(state.error, {
                size: 11,
                color: "status-danger-strong",
                wrap: true,
              }),
            ],
          ),
        ]
      : []),

    ...(!state.disabled && state.loaded && !state.error && state.items.length === 0
      ? [
          ui.col({ w: "full", py: 24, px: 12, align: "center", gap: 8 }, [
            ui.icon("clock", { size: 20, color: "icon-weaker" }),
            ui.text("Sin tareas programadas", {
              size: 12,
              weight: "medium",
              color: "text-weak",
              textAlign: "center",
            }),
            ui.text(
              "Programa revisiones periódicas, resúmenes diarios o checks automáticos para este proyecto.",
              { size: 11, color: "text-weaker", textAlign: "center", wrap: true },
            ),
            ui.button({
              text: "Crear automatización",
              icon: "plus",
              size: "small",
              variant: "outline",
              onPress: view.Handler(() => app.openNewAutomationDialog(snap.project.id)),
            }),
          ]),
        ]
      : []),

    ...(!state.disabled
      ? state.items.map((item) => {
          const busyDelete = deletingId === item.id;
          return ui.frame(
            {
              key: item.id,
              direction: "col",
              w: "full",
              px: 10,
              py: 8,
              gap: 6,
              radius: 8,
              fill: "surface-1",
              border: "border-weak",
              borderWidth: 1,
            },
            [
              ui.row({ w: "full", align: "center", justify: "between", gap: 8 }, [
                ui.row({ align: "center", gap: 6, grow: 1, shrink: true, minW: 0 }, [
                  ui.icon("clock", {
                    size: 13,
                    ...(item.status === "active"
                      ? { tone: "accent" }
                      : { color: "icon-weaker" }),
                    shrink: false,
                  }),
                  ui.text(item.name, {
                    size: 12,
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
                  ui.badge({
                    text: item.status === "active" ? "Activa" : item.status,
                    variant: item.status === "active" ? "accent" : "subtle",
                  }),
                  ui.iconButton({
                    icon: "trash",
                    size: "small",
                    variant: "ghost",
                    label: `Borrar ${item.name}`,
                    help: "Eliminar automatización",
                    disabled: busyDelete,
                    onPress: view.Handler(() =>
                      app.handleDeleteAutomation(snap.project.id, item.id),
                    ),
                  }),
                ]),
              ]),
              ui.row({ w: "full", align: "center", justify: "between", gap: 8 }, [
                ui.text(item.triggerLabel, {
                  size: 11,
                  color: "text-weak",
                  mono: true,
                  noWrap: true,
                  truncate: true,
                }),
                ...(item.runCount !== undefined
                  ? [
                      ui.text(`${item.runCount} ejec.`, {
                        size: 10,
                        color: "text-weaker",
                        tabular: true,
                        noWrap: true,
                      }),
                    ]
                  : []),
              ]),
              ...(item.prompt
                ? [
                    ui.text(item.prompt, {
                      size: 11,
                      color: "text-base",
                      maxLines: 3,
                      wrap: true,
                    }),
                  ]
                : []),
              ...(item.nextDueAt || item.lastOutcome
                ? [
                    ui.row({ w: "full", align: "center", justify: "between", gap: 6 }, [
                      ...(item.nextDueAt
                        ? [
                            ui.text(`Próxima: ${item.nextDueAt}`, {
                              size: 10,
                              color: "text-weaker",
                              noWrap: true,
                              truncate: true,
                            }),
                          ]
                        : [ui.box({})]),
                      ...(item.lastOutcome
                        ? [
                            ui.text(`Última: ${item.lastOutcome}`, {
                              size: 10,
                              color: "text-weaker",
                              noWrap: true,
                            }),
                          ]
                        : []),
                    ]),
                  ]
                : []),
            ],
          );
        })
      : []),
  ];
}

export function registerContextDialogs(ctx: WindowContext, app: ProjectsApp): void {
  const { Dialog, Workspace } = app.services;
  const {
    contextTargetEditor,
    contextLabelEditor,
    automationNameEditor,
    automationScheduleEditor,
    automationPromptEditor,
  } = app.editors;

  // Dialog: Add context item
  ctx.AddDialog({
    id: "add-context-item",
    title: "Añadir contexto",
    size: "medium",
    render: (view) =>
      view.Memo(
        "add-context-item-dialog",
        `${app.changed.Version()}:${app.getContextProjectId() ?? ""}:${app.getContextKind()}:${app.isAddingContextItem()}:${contextTargetEditor.Version()}:${contextLabelEditor.Version()}`,
        () => {
          const kind = app.getContextKind();
          const adding = app.isAddingContextItem();
          const canSave = !adding && contextTargetEditor.Text().trim().length > 0;

          return ui.col({ w: "full" }, [
            ui.dialogHeader({
              title: "Añadir al contexto",
              description: "Vincula un archivo, carpeta o URL relevante para todo el proyecto.",
            }),
            ui.divider(),
            ui.col({ w: "full", pad: 16, gap: 12 }, [
              ui.col({ w: "full", gap: 4 }, [
                ui.text("Tipo", LABEL_FIELD),
                ui.select({
                  key: "context-item-kind",
                  w: "full",
                  value: kind,
                  options: [
                    { value: "file", label: "Archivo" },
                    { value: "folder", label: "Carpeta" },
                    { value: "url", label: "URL / Enlace" },
                  ],
                  onChange: view.Handler((ev) => {
                    const next: ContextItemAddKind =
                      ev.value === "folder"
                        ? "folder"
                        : ev.value === "url"
                          ? "url"
                          : "file";
                    app.setContextKind(next);
                  }),
                }),
              ]),
              ui.col({ w: "full", gap: 4 }, [
                ui.text(kind === "url" ? "URL" : "Ruta", LABEL_FIELD),
                ui.row({ w: "full", align: "center", gap: 6 }, [
                  ui.box({ grow: 1, shrink: true, minW: 0 }, [
                    ui.field({
                      key: "context-item-target",
                      editor: contextTargetEditor,
                      placeholder:
                        kind === "url"
                          ? "https://github.com/org/repo/issues/123"
                          : kind === "folder"
                            ? "src/components"
                            : "docs/architecture.md",
                      mono: true,
                    }),
                  ]),
                  ...(kind !== "url"
                    ? [
                        ui.button({
                          text: "Examinar",
                          icon: kind === "folder" ? "folder" : "open-file",
                          size: "small",
                          variant: "outline",
                          onPress: view.Handler(async () => {
                            if (kind === "folder") {
                              const picked = await Workspace.PickDirectoryAsync();
                              if (picked) {
                                contextTargetEditor.SetText(picked);
                                app.notifyChanged();
                              }
                            } else {
                              const picked = await Workspace.PickFileAsync({
                                multiple: false,
                              });
                              const first = picked && picked.length > 0 ? picked[0] : null;
                              if (first) {
                                contextTargetEditor.SetText(first);
                                app.notifyChanged();
                              }
                            }
                          }),
                        }),
                      ]
                    : []),
                ]),
              ]),
              ui.col({ w: "full", gap: 4 }, [
                ui.text("Etiqueta (opcional)", LABEL_FIELD),
                ui.field({
                  key: "context-item-label",
                  editor: contextLabelEditor,
                  placeholder: "Ej. Especificación API v2",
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
                text: adding ? "Añadiendo..." : "Añadir",
                icon: "plus",
                variant: "primary",
                disabled: !canSave,
                loading: adding,
                onPress: view.Handler(() => app.handleAddContextItem()),
              }),
            ]),
          ]);
        },
      ),
  });

  // Dialog: New automation
  ctx.AddDialog({
    id: "new-automation",
    title: "Nueva automatización",
    size: "medium",
    render: (view) =>
      view.Memo(
        "new-automation-dialog",
        `${app.changed.Version()}:${app.getAutomationProjectId() ?? ""}:${app.getAutomationTriggerKind()}:${app.isCreatingAutomation()}:${automationNameEditor.Version()}:${automationScheduleEditor.Version()}:${automationPromptEditor.Version()}`,
        () => {
          const triggerKind = app.getAutomationTriggerKind();
          const creating = app.isCreatingAutomation();
          const canCreate =
            !creating &&
            automationNameEditor.Text().trim().length > 0 &&
            automationScheduleEditor.Text().trim().length > 0 &&
            automationPromptEditor.Text().trim().length > 0;

          const scheduleLabel =
            triggerKind === "every"
              ? "Intervalo (every)"
              : triggerKind === "cron"
                ? "Expresión Cron"
                : "Fecha/hora o relativo (at)";

          const schedulePlaceholder =
            triggerKind === "every"
              ? "30 minutes"
              : triggerKind === "cron"
                ? "0 9 * * 1-5"
                : "in 15 minutes";

          return ui.col({ w: "full" }, [
            ui.dialogHeader({
              title: "Nueva tarea programada",
              description: "Ejecuta automáticamente un prompt en el proyecto según el horario.",
            }),
            ui.divider(),
            ui.col({ w: "full", pad: 16, gap: 12 }, [
              ui.col({ w: "full", gap: 4 }, [
                ui.text("Nombre", LABEL_FIELD),
                ui.field({
                  key: "auto-name",
                  editor: automationNameEditor,
                  placeholder: "Ej. Revisar PRs pendientes",
                }),
              ]),
              ui.col({ w: "full", gap: 4 }, [
                ui.text("Tipo de programación", LABEL_FIELD),
                ui.select({
                  key: "auto-trigger-kind",
                  w: "full",
                  value: triggerKind,
                  options: [
                    { value: "every", label: "Cada intervalo (every)" },
                    { value: "cron", label: "Expresión Cron (cron)" },
                    { value: "at", label: "Una sola vez (at)" },
                  ],
                  onChange: view.Handler((ev) => {
                    const next =
                      ev.value === "cron"
                        ? "cron"
                        : ev.value === "at"
                          ? "at"
                          : "every";
                    app.setAutomationTriggerKind(next);
                  }),
                }),
              ]),
              ui.col({ w: "full", gap: 4 }, [
                ui.text(scheduleLabel, LABEL_FIELD),
                ui.field({
                  key: "auto-schedule",
                  editor: automationScheduleEditor,
                  placeholder: schedulePlaceholder,
                  mono: true,
                }),
              ]),
              ui.col({ w: "full", gap: 4 }, [
                ui.text("Prompt a ejecutar", LABEL_FIELD),
                ui.field({
                  key: "auto-prompt",
                  editor: automationPromptEditor,
                  placeholder: "Describe qué debe comprobar o ejecutar el coordinador...",
                  multiline: true,
                  minH: 80,
                  maxH: 150,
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
                text: creating ? "Creando..." : "Programar",
                icon: "clock",
                variant: "primary",
                disabled: !canCreate,
                loading: creating,
                onPress: view.Handler(() => app.handleCreateAutomation()),
              }),
            ]),
          ]);
        },
      ),
  });
}
