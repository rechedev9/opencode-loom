import ui from "@opencode/ui";
import {
  LABEL_FIELD,
  LABEL_MUTED,
  TEXT_FAINT,
  TEXT_HINT,
  formatCost,
  formatTokens,
} from "./helpers";
import type { ProjectsApp } from "./types";

export interface ProjectSettingsOptions {
  maxConcurrentEditor?: Editor;
  verifyCommandEditor?: Editor;
  getAutoFixCi?: () => boolean;
  setAutoFixCi?: (value: boolean) => void;
  getAutoEscalateTier?: () => boolean;
  setAutoEscalateTier?: (value: boolean) => void;
}

export function registerProjectSettingsDialog(
  ctx: WindowContext,
  app: ProjectsApp,
  options?: ProjectSettingsOptions,
): void {
  const { Dialog } = app.services;
  const maxConcurrentEditor = options?.maxConcurrentEditor;
  const verifyCommandEditor = options?.verifyCommandEditor;
  const getAutoFixCi = options?.getAutoFixCi;
  const setAutoFixCi = options?.setAutoFixCi;
  const getAutoEscalateTier = options?.getAutoEscalateTier;
  const setAutoEscalateTier = options?.setAutoEscalateTier;
  const {
    settingsNameEditor,
    settingsGoalEditor,
    settingsInstructionsEditor,
    settingsCoordinatorModelEditor,
    settingsThreadModelEditor,
    settingsTierFastEditor,
    settingsTierStandardEditor,
    settingsTierHeavyEditor,
    memoryKeyEditor,
    memoryContentEditor,
  } = app.editors;

  ctx.AddDialog({
    id: "project-settings",
    title: "Ajustes del proyecto",
    size: "large",
    render: (view) => {
      const settingsProjectId = app.getSettingsProjectId();
      const usageState = settingsProjectId
        ? app.getProjectUsageState(settingsProjectId)
        : null;
      const usageKey = usageState
        ? `${usageState.loading}:${usageState.loaded}:${usageState.error ?? ""}:${usageState.usage?.totalTokens ?? 0}:${usageState.usage?.totalCost ?? 0}:${usageState.usage?.threads.length ?? 0}`
        : "none";
      const maxConcurrentVer = maxConcurrentEditor ? maxConcurrentEditor.Version() : 0;
      const verifyCommandVer = verifyCommandEditor ? verifyCommandEditor.Version() : 0;
      const autoFixCi = getAutoFixCi ? getAutoFixCi() : false;
      const autoEscalateTier = getAutoEscalateTier ? getAutoEscalateTier() : false;

      return view.Memo(
        "project-settings-dialog",
        `${app.changed.Version()}:${settingsProjectId ?? ""}:${app.isSavingSettings()}:${app.isAddingMemory()}:${app.getMemoryBusyKey() ?? ""}:${app.getSettingsPinned()}:${app.getSettingsPaused()}:${app.getSettingsCrossProject()}:${autoFixCi}:${autoEscalateTier}:${usageKey}:${settingsNameEditor.Version()}:${settingsGoalEditor.Version()}:${settingsInstructionsEditor.Version()}:${settingsCoordinatorModelEditor.Version()}:${settingsThreadModelEditor.Version()}:${settingsTierFastEditor.Version()}:${settingsTierStandardEditor.Version()}:${settingsTierHeavyEditor.Version()}:${maxConcurrentVer}:${verifyCommandVer}:${memoryKeyEditor.Version()}:${memoryContentEditor.Version()}`,
        () => {
          const snap = settingsProjectId
            ? app.snapshotsByProject.get(settingsProjectId)
            : undefined;
          if (!snap) {
            return ui.col({ w: "full", pad: 16, gap: 10 }, [
              ui.dialogHeader({ title: "Ajustes del proyecto" }),
              ui.text("No se encontró el proyecto activo.", TEXT_HINT),
            ]);
          }

          const savingSettings = app.isSavingSettings();
          const addingMemory = app.isAddingMemory();
          const memoryBusyKey = app.getMemoryBusyKey();
          const settingsPinned = app.getSettingsPinned();
          const settingsPaused = app.getSettingsPaused();
          const settingsCrossProject = app.getSettingsCrossProject();

          const canAddMemory =
            !addingMemory &&
            memoryKeyEditor.Text().trim().length > 0 &&
            memoryContentEditor.Text().trim().length > 0;

          return ui.col({ w: "full", h: "full" }, [
            // Fixed header
            ui.col({ w: "full", shrink: false }, [
              ui.dialogHeader({
                title: "Ajustes del proyecto",
                description: snap.project.directory,
                ...(settingsPaused ? { badge: "Pausado" } : {}),
              }),
              ui.divider(),
            ]),

            // Scrollable settings body
            ui.col(
              {
                w: "full",
                grow: 1,
                shrink: true,
                minH: 0,
                scrollY: true,
                px: 16,
                py: 14,
                gap: 16,
              },
              [
                // General fields
                ui.col({ w: "full", gap: 10 }, [
                  ui.text("General", LABEL_MUTED),
                  ui.col({ w: "full", gap: 4 }, [
                    ui.text("Nombre", LABEL_FIELD),
                    ui.field({
                      key: "settings-name",
                      editor: settingsNameEditor,
                      placeholder: "Nombre del proyecto",
                    }),
                  ]),
                  ui.col({ w: "full", gap: 4 }, [
                    ui.text("Objetivo", LABEL_FIELD),
                    ui.field({
                      key: "settings-goal",
                      editor: settingsGoalEditor,
                      placeholder: "Objetivo principal del proyecto",
                    }),
                  ]),
                  ui.col({ w: "full", gap: 4 }, [
                    ui.text("Instrucciones permanentes", LABEL_FIELD),
                    ui.field({
                      key: "settings-instructions",
                      editor: settingsInstructionsEditor,
                      placeholder: "Convenciones, tests, política de worktrees...",
                      multiline: true,
                      minH: 76,
                      maxH: 150,
                    }),
                  ]),
                ]),

                ui.divider(),

                // Default models
                ui.col({ w: "full", gap: 10 }, [
                  ui.text("Modelos por defecto", LABEL_MUTED),
                  ui.col({ w: "full", gap: 4 }, [
                    ui.text("Modelo del Coordinador", LABEL_FIELD),
                    ui.field({
                      key: "settings-coord-model",
                      editor: settingsCoordinatorModelEditor,
                      placeholder: "google-ai-plan/gemini-4-neon#high",
                      mono: true,
                    }),
                  ]),
                  ui.col({ w: "full", gap: 4 }, [
                    ui.text("Modelo de los Hilos", LABEL_FIELD),
                    ui.field({
                      key: "settings-thread-model",
                      editor: settingsThreadModelEditor,
                      placeholder: "opencode/deepseek-v4.1-flash-free#high",
                      mono: true,
                    }),
                  ]),
                ]),

                ui.divider(),

                // Model tiers
                ui.col({ w: "full", gap: 10 }, [
                  ui.row({ w: "full", align: "center", justify: "between" }, [
                    ui.text("Tiers de modelo", LABEL_MUTED),
                    ui.text("fast · standard · heavy", TEXT_FAINT),
                  ]),
                  ui.col({ w: "full", gap: 4 }, [
                    ui.text("Fast (rápido)", LABEL_FIELD),
                    ui.field({
                      key: "settings-tier-fast",
                      editor: settingsTierFastEditor,
                      placeholder: "Ej. google-ai-plan/gemini-4-flash",
                      mono: true,
                    }),
                  ]),
                  ui.col({ w: "full", gap: 4 }, [
                    ui.text("Standard (equilibrado)", LABEL_FIELD),
                    ui.field({
                      key: "settings-tier-standard",
                      editor: settingsTierStandardEditor,
                      placeholder: "Ej. google-ai-plan/gemini-4-hydrogen",
                      mono: true,
                    }),
                  ]),
                  ui.col({ w: "full", gap: 4 }, [
                    ui.text("Heavy (potente)", LABEL_FIELD),
                    ui.field({
                      key: "settings-tier-heavy",
                      editor: settingsTierHeavyEditor,
                      placeholder: "Ej. google-ai-plan/gemini-4-neon#high",
                      mono: true,
                    }),
                  ]),
                ]),

                ui.divider(),

                // Behavior toggles: Pinned, Paused & Cross-project messaging
                ui.settingsList({ title: "Comportamiento" }, [
                  ui.settingsRow(
                    {
                      id: "project-pinned",
                      title: "Fijar proyecto",
                      description: "Mantiene el proyecto destacado en la barra lateral.",
                    },
                    ui.switch({
                      checked: settingsPinned,
                      onChange: view.Handler((ev) => {
                        app.setSettingsPinned(Boolean(ev.checked));
                      }),
                    }),
                  ),
                  ui.settingsRow(
                    {
                      id: "project-paused",
                      title: settingsPaused ? "Coordinador pausado" : "Pausar coordinador",
                      description:
                        "Cuando está pausado, los reportes de los hilos no reactivan al coordinador automáticamente.",
                    },
                    ui.switch({
                      checked: settingsPaused,
                      onChange: view.Handler((ev) => {
                        app.setSettingsPaused(Boolean(ev.checked));
                      }),
                    }),
                  ),
                  ui.settingsRow(
                    {
                      id: "project-cross-messaging",
                      title: "Permitir mensajes entre proyectos",
                      description:
                        "Autoriza al coordinador e hilos a comunicarse con otros proyectos conectados.",
                    },
                    ui.switch({
                      checked: settingsCrossProject,
                      onChange: view.Handler((ev) => {
                        app.setSettingsCrossProject(Boolean(ev.checked));
                      }),
                    }),
                  ),
                  ...(getAutoFixCi && setAutoFixCi
                    ? [
                        ui.settingsRow(
                          {
                            id: "project-auto-fix-ci",
                            title: "Auto-fix CI fallido en PRs",
                            description:
                              "Reenvía automáticamente los errores de CI al hilo cuando falla la comprobación de un PR.",
                          },
                          ui.switch({
                            checked: autoFixCi,
                            onChange: view.Handler((ev) => {
                              setAutoFixCi(Boolean(ev.checked));
                            }),
                          }),
                        ),
                      ]
                    : []),
                  ...(getAutoEscalateTier && setAutoEscalateTier
                    ? [
                        ui.settingsRow(
                          {
                            id: "project-auto-escalate-tier",
                            title: "Auto-escalar tier si un hilo falla",
                            description:
                              "Escala automáticamente el modelo del hilo (fast → standard → heavy) ante fallos repetidos.",
                          },
                          ui.switch({
                            checked: autoEscalateTier,
                            onChange: view.Handler((ev) => {
                              setAutoEscalateTier(Boolean(ev.checked));
                            }),
                          }),
                        ),
                      ]
                    : []),
                ]),
                ...(verifyCommandEditor
                  ? [
                      ui.col({ w: "full", gap: 4 }, [
                        ui.text("Comando de verificación (verifyCommand)", LABEL_FIELD),
                        ui.field({
                          key: "settings-verify-command",
                          editor: verifyCommandEditor,
                          placeholder: "Ej. pnpm run check",
                          mono: true,
                        }),
                        ui.text(
                          "Comando que los hilos ejecutarán para validar cambios antes de marcar la tarea como lista.",
                          TEXT_FAINT,
                        ),
                      ]),
                    ]
                  : []),
                ...(maxConcurrentEditor
                  ? [
                      ui.col({ w: "full", gap: 4 }, [
                        ui.text("Máx. hilos simultáneos (0 = sin límite)", LABEL_FIELD),
                        ui.field({
                          key: "settings-max-concurrent-threads",
                          editor: maxConcurrentEditor,
                          placeholder: "0",
                          mono: true,
                        }),
                        ui.text(
                          "Si se supera este límite, los nuevos hilos quedarán en cola hasta que se libere hueco.",
                          TEXT_FAINT,
                        ),
                      ]),
                    ]
                  : []),

                ui.divider(),

                // Usage and cost section
                ui.col({ w: "full", gap: 8 }, [
                  ui.row({ w: "full", align: "center", justify: "between" }, [
                    ui.text("Uso y coste", LABEL_MUTED),
                    ui.iconButton({
                      icon: "refresh",
                      size: "small",
                      variant: "ghost",
                      label: "Actualizar uso y coste",
                      help: "Actualizar estadísticas de uso",
                      disabled: Boolean(usageState?.loading),
                      onPress: view.Handler(() => app.loadProjectUsage(snap.project.id, true)),
                    }),
                  ]),
                  ...(usageState?.loading && !usageState.loaded
                    ? [
                        ui.row({ w: "full", align: "center", gap: 8, py: 4 }, [
                          ui.loader({ size: 12 }),
                          ui.text("Calculando uso y coste...", TEXT_HINT),
                        ]),
                      ]
                    : usageState?.error
                      ? [
                          ui.text(usageState.error, TEXT_HINT),
                        ]
                      : usageState?.usage
                        ? [
                            ui.frame(
                              {
                                direction: "col",
                                w: "full",
                                px: 10,
                                py: 8,
                                gap: 6,
                                radius: 6,
                                fill: "surface-1",
                                border: "border-weak",
                                borderWidth: 1,
                              },
                              [
                                ui.row({ w: "full", align: "center", justify: "between", gap: 8 }, [
                                  ui.col({ gap: 1 }, [
                                    ui.text("Tokens totales", TEXT_FAINT),
                                    ui.text(formatTokens(usageState.usage.totalTokens), {
                                      size: 14,
                                      weight: "semibold",
                                      color: "text-strong",
                                      tabular: true,
                                    }),
                                  ]),
                                  ui.col({ align: "end", gap: 1 }, [
                                    ui.text("Coste total", TEXT_FAINT),
                                    ui.text(formatCost(usageState.usage.totalCost), {
                                      size: 14,
                                      weight: "semibold",
                                      color: "text-strong",
                                      tabular: true,
                                    }),
                                  ]),
                                ]),
                                ui.row({ w: "full", align: "center", gap: 10, wrap: true }, [
                                  ui.text(`Entrada: ${formatTokens(usageState.usage.inputTokens)}`, TEXT_FAINT),
                                  ui.text(`Salida: ${formatTokens(usageState.usage.outputTokens)}`, TEXT_FAINT),
                                  ...(usageState.usage.reasoningTokens > 0
                                    ? [
                                        ui.text(
                                          `Razonamiento: ${formatTokens(usageState.usage.reasoningTokens)}`,
                                          TEXT_FAINT,
                                        ),
                                      ]
                                    : []),
                                  ...(usageState.usage.cacheReadTokens > 0
                                    ? [
                                        ui.text(
                                          `Caché: ${formatTokens(usageState.usage.cacheReadTokens)}`,
                                          TEXT_FAINT,
                                        ),
                                      ]
                                    : []),
                                ]),
                              ],
                            ),
                            ...(usageState.usage.coordinatorTokens > 0 ||
                            usageState.usage.coordinatorCost > 0
                              ? [
                                  ui.row(
                                    {
                                      w: "full",
                                      px: 8,
                                      py: 5,
                                      radius: 5,
                                      fill: "surface-1",
                                      align: "center",
                                      justify: "between",
                                      gap: 8,
                                    },
                                    [
                                      ui.text("Coordinador", {
                                        size: 11,
                                        weight: "medium",
                                        color: "text-strong",
                                        noWrap: true,
                                      }),
                                      ui.row({ align: "center", gap: 8, shrink: false }, [
                                        ui.text(
                                          `${formatTokens(usageState.usage.coordinatorTokens)} tok`,
                                          {
                                            size: 11,
                                            color: "text-weaker",
                                            tabular: true,
                                            noWrap: true,
                                          },
                                        ),
                                        ui.text(formatCost(usageState.usage.coordinatorCost), {
                                          size: 11,
                                          weight: "medium",
                                          color: "text-strong",
                                          tabular: true,
                                          noWrap: true,
                                        }),
                                      ]),
                                    ],
                                  ),
                                ]
                              : []),
                            ...(usageState.usage.threads.length > 0
                              ? [
                                  ui.col({ w: "full", gap: 4 }, [
                                    ui.text("Desglose por hilo", TEXT_FAINT),
                                    ...usageState.usage.threads.map((entry) =>
                                      ui.row(
                                        {
                                          key: `usage-${entry.threadID}`,
                                          w: "full",
                                          px: 8,
                                          py: 5,
                                          radius: 5,
                                          fill: "surface-1",
                                          align: "center",
                                          justify: "between",
                                          gap: 8,
                                        },
                                        [
                                          ui.text(entry.title, {
                                            size: 11,
                                            color: "text-base",
                                            noWrap: true,
                                            truncate: true,
                                            grow: 1,
                                            shrink: true,
                                            minW: 0,
                                          }),
                                          ui.row({ align: "center", gap: 8, shrink: false }, [
                                            ui.text(`${formatTokens(entry.totalTokens)} tok`, {
                                              size: 11,
                                              color: "text-weaker",
                                              tabular: true,
                                              noWrap: true,
                                            }),
                                            ui.text(formatCost(entry.cost), {
                                              size: 11,
                                              weight: "medium",
                                              color: "text-strong",
                                              tabular: true,
                                              noWrap: true,
                                            }),
                                          ]),
                                        ],
                                      ),
                                    ),
                                  ]),
                                ]
                              : [ui.text("Sin desglose por hilo disponible.", TEXT_FAINT)]),
                          ]
                        : [ui.text("Sin datos de uso registrados todavía.", TEXT_FAINT)]),
                ]),

                ui.divider(),

                // Shared memory manager
                ui.col({ w: "full", gap: 8 }, [
                  ui.row({ w: "full", align: "center", justify: "between" }, [
                    ui.text(
                      `Memoria compartida (${snap.project.memory.length})`,
                      LABEL_MUTED,
                    ),
                    ui.text("Se guarda al instante", TEXT_FAINT),
                  ]),
                  ...(snap.project.memory.length === 0
                    ? [
                        ui.text(
                          "Aún no hay entradas de memoria compartida en este proyecto.",
                          TEXT_HINT,
                        ),
                      ]
                    : snap.project.memory.map((entry) =>
                        ui.frame(
                          {
                            key: `mem-${entry.key}`,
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
                            ui.row({ w: "full", align: "center", justify: "between", gap: 8 }, [
                              ui.text(entry.key, {
                                size: 12,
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
                                onPress: view.Handler(() =>
                                  app.handleDeleteMemory(snap.project.id, entry.key),
                                ),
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

                  // Add memory inline card
                  ui.frame(
                    {
                      direction: "col",
                      w: "full",
                      px: 10,
                      py: 10,
                      gap: 8,
                      radius: 6,
                      fill: "surface-1",
                      border: "border-weak",
                      borderWidth: 1,
                    },
                    [
                      ui.text("Añadir o actualizar entrada", LABEL_FIELD),
                      ui.field({
                        key: "settings-mem-key",
                        editor: memoryKeyEditor,
                        placeholder: "Clave (ej. worktree-policy)",
                        mono: true,
                      }),
                      ui.field({
                        key: "settings-mem-content",
                        editor: memoryContentEditor,
                        placeholder: "Regla, decisión o contexto compartido...",
                        multiline: true,
                        maxH: 88,
                      }),
                      ui.row({ w: "full", justify: "end" }, [
                        ui.button({
                          text: addingMemory ? "Añadiendo..." : "Añadir memoria",
                          icon: "plus",
                          size: "small",
                          variant: "outline",
                          disabled: !canAddMemory,
                          loading: addingMemory,
                          onPress: view.Handler(() => app.handleWriteMemory(snap.project.id)),
                        }),
                      ]),
                    ],
                  ),
                ]),
              ],
            ),

            // Fixed footer
            ui.col({ w: "full", shrink: false }, [
              ui.divider(),
              ui.row({ w: "full", px: 16, py: 12, align: "center", justify: "between", gap: 8 }, [
                ui.button({
                  text: settingsPaused ? "Reanudar proyecto" : "Pausar proyecto",
                  size: "small",
                  variant: "ghost-muted",
                  onPress: view.Handler(() => {
                    app.setSettingsPaused(!settingsPaused);
                  }),
                }),
                ui.row({ align: "center", gap: 8 }, [
                  ui.button({
                    text: "Cancelar",
                    variant: "ghost",
                    onPress: view.Handler(() => Dialog.Close()),
                  }),
                  ui.button({
                    text: savingSettings ? "Guardando..." : "Guardar cambios",
                    variant: "primary",
                    disabled: savingSettings || !settingsNameEditor.Text().trim(),
                    loading: savingSettings,
                    onPress: view.Handler(() => app.handleSaveProjectSettings(snap)),
                  }),
                ]),
              ]),
            ]),
          ]);
        },
      );
    },
  });
}
