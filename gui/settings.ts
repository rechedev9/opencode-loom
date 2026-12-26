import ui from "@opencode/ui";
import { LABEL_FIELD, LABEL_MUTED, TEXT_FAINT, TEXT_HINT } from "./constants";
import { formatCost, formatTokens } from "./format";
import { renderProjectAppearancePicker } from "./sidebar";
import type {
  ProjectNotificationSetting,
  ProjectSnapshot,
  ProjectUsageSummary,
  ProjectsApp,
} from "./types";

function shortenChartLabel(label: string, maxLen = 18): string {
  const trimmed = label.trim();
  if (trimmed.length <= maxLen) return trimmed;
  return `${trimmed.slice(0, maxLen - 1)}…`;
}

function buildUsageChartData(
  usage: ProjectUsageSummary,
  snap: ProjectSnapshot,
): { labels: string[]; values: number[]; tierSummary: string } {
  const tierByThreadId = new Map<string, string>();
  for (const thread of snap.threads) {
    if (thread.tier) tierByThreadId.set(thread.id, thread.tier);
  }

  const labels: string[] = [];
  const values: number[] = [];
  const tokensByTier: Record<string, number> = { fast: 0, standard: 0, heavy: 0 };

  if (usage.coordinatorTokens > 0) {
    labels.push("Coordinador");
    values.push(Math.max(0, Math.round(usage.coordinatorTokens)));
  }

  const sortedThreads = [...usage.threads].sort((a, b) => b.totalTokens - a.totalTokens);
  for (const entry of sortedThreads) {
    const tier = tierByThreadId.get(entry.threadID);
    if (tier && (tier === "fast" || tier === "standard" || tier === "heavy")) {
      tokensByTier[tier] = (tokensByTier[tier] ?? 0) + Math.max(0, Math.round(entry.totalTokens));
    }
  }

  const topThreads = sortedThreads.slice(0, 10);
  for (const entry of topThreads) {
    const tier = tierByThreadId.get(entry.threadID);
    const shortName = shortenChartLabel(entry.title, tier ? 13 : 18);
    const tierTag = tier === "fast" ? "F" : tier === "standard" ? "S" : tier === "heavy" ? "H" : "";
    labels.push(tierTag ? `${shortName} (${tierTag})` : shortName);
    values.push(Math.max(0, Math.round(entry.totalTokens)));
  }

  const tierParts: string[] = [];
  if ((tokensByTier.fast ?? 0) > 0) tierParts.push(`fast: ${formatTokens(tokensByTier.fast ?? 0)}`);
  if ((tokensByTier.standard ?? 0) > 0) tierParts.push(`standard: ${formatTokens(tokensByTier.standard ?? 0)}`);
  if ((tokensByTier.heavy ?? 0) > 0) tierParts.push(`heavy: ${formatTokens(tokensByTier.heavy ?? 0)}`);

  return { labels, values, tierSummary: tierParts.join(" · ") };
}

export interface ProjectSettingsOptions {
  maxConcurrentEditor?: Editor;
  verifyCommandEditor?: Editor;
  getAutoFixCi?: () => boolean;
  setAutoFixCi?: (value: boolean) => void;
  getAutoEscalateTier?: () => boolean;
  setAutoEscalateTier?: (value: boolean) => void;
  getAutoContinueAfterLimit?: () => boolean;
  setAutoContinueAfterLimit?: (value: boolean) => void;
  getNotifications?: () => ProjectNotificationSetting;
  setNotifications?: (value: ProjectNotificationSetting) => void;
  getThreadStartMode?: () => "auto" | "propose";
  setThreadStartMode?: (value: "auto" | "propose") => void;
  getProjectIcon?: () => string;
  setProjectIcon?: (value: string) => void;
  getProjectColor?: () => string;
  setProjectColor?: (value: string) => void;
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
  const getAutoContinueAfterLimit = options?.getAutoContinueAfterLimit;
  const setAutoContinueAfterLimit = options?.setAutoContinueAfterLimit;
  const getNotifications = options?.getNotifications;
  const setNotifications = options?.setNotifications;
  const getThreadStartMode = options?.getThreadStartMode;
  const setThreadStartMode = options?.setThreadStartMode;
  const getProjectIcon = options?.getProjectIcon;
  const setProjectIcon = options?.setProjectIcon;
  const getProjectColor = options?.getProjectColor;
  const setProjectColor = options?.setProjectColor;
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
      const autoContinueAfterLimit = getAutoContinueAfterLimit ? getAutoContinueAfterLimit() : true;
      const notifications: ProjectNotificationSetting = getNotifications ? getNotifications() : "important";
      const settingsThreadStartMode: "auto" | "propose" = getThreadStartMode ? getThreadStartMode() : "auto";
      const settingsIcon = getProjectIcon ? getProjectIcon() : "folder";
      const settingsColor = getProjectColor ? getProjectColor() : "";

      return view.Memo(
        "project-settings-dialog",
        `${app.changed.Version()}:${settingsProjectId ?? ""}:${app.isSavingSettings()}:${app.isAddingMemory()}:${app.getMemoryBusyKey() ?? ""}:${app.getSettingsPinned()}:${app.getSettingsPaused()}:${app.getSettingsCrossProject()}:${app.getSettingsExternalAccess()}:${settingsThreadStartMode}:${autoFixCi}:${autoEscalateTier}:${autoContinueAfterLimit}:${notifications}:${settingsIcon}:${settingsColor}:${usageKey}:${settingsNameEditor.Version()}:${settingsGoalEditor.Version()}:${settingsInstructionsEditor.Version()}:${settingsCoordinatorModelEditor.Version()}:${settingsThreadModelEditor.Version()}:${settingsTierFastEditor.Version()}:${settingsTierStandardEditor.Version()}:${settingsTierHeavyEditor.Version()}:${maxConcurrentVer}:${verifyCommandVer}:${memoryKeyEditor.Version()}:${memoryContentEditor.Version()}`,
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
          const settingsExternalAccess = app.getSettingsExternalAccess();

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
                  ...(getProjectIcon && setProjectIcon && getProjectColor && setProjectColor
                    ? [
                        renderProjectAppearancePicker(view, {
                          keyPrefix: "settings-project",
                          selectedIcon: settingsIcon,
                          selectedColor: settingsColor,
                          projectName: settingsNameEditor.Text().trim() || snap.project.name,
                          onSelectIcon: (icon) => setProjectIcon(icon),
                          onSelectColor: (color) =>
                            setProjectColor(settingsColor === color ? "" : color),
                        }),
                      ]
                    : []),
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
                  ui.checkbox({
                    key: "settings-external-access",
                    text: "Permitir acceso desde otros proyectos",
                    description:
                      "Autoriza a coordinadores de otros proyectos a leer este proyecto y gestionar sus hilos. Si está desactivado, cada solicitud te pedirá aprobación.",
                    checked: settingsExternalAccess,
                    onChange: view.Handler((ev) => {
                      app.setSettingsExternalAccess(Boolean(ev.checked));
                    }),
                  }),
                  ...(getThreadStartMode && setThreadStartMode
                    ? [
                        ui.col({ w: "full", gap: 4 }, [
                          ui.text("Inicio de hilos", LABEL_FIELD),
                          ui.select({
                            key: "settings-thread-start-mode",
                            w: "full",
                            value: settingsThreadStartMode,
                            options: [
                              {
                                value: "auto",
                                label: "Automático — el coordinador lanza hilos directamente",
                              },
                              {
                                value: "propose",
                                label: "Proponer — el coordinador sugiere hilos para aprobarlos",
                              },
                            ],
                            onChange: view.Handler((ev) => {
                              if (ev.value === "auto" || ev.value === "propose") {
                                setThreadStartMode(ev.value);
                              }
                            }),
                          }),
                          ui.text(
                            "En modo «Proponer», el coordinador usa hilos sugeridos y tú los apruebas o descartas desde el panel.",
                            TEXT_FAINT,
                          ),
                        ]),
                      ]
                    : []),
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
                      placeholder: "Ej. google-ai-plan/gemini-helium",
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
                  ...(getAutoContinueAfterLimit && setAutoContinueAfterLimit
                    ? [
                        ui.settingsRow(
                          {
                            id: "project-auto-continue-limit",
                            title: "Continuar automáticamente cuando se resetee el límite de uso",
                            description:
                              "Si está activo, los hilos esperan al reset del límite y se reanudan solos. Si se desactiva, quedan esperando tu mensaje.",
                          },
                          ui.switch({
                            checked: autoContinueAfterLimit,
                            onChange: view.Handler((ev) => {
                              setAutoContinueAfterLimit(Boolean(ev.checked));
                            }),
                          }),
                        ),
                      ]
                    : []),
                  ...(getNotifications && setNotifications
                    ? [
                        ui.settingsRow(
                          {
                            id: "project-notifications",
                            title: "Notificaciones",
                            description:
                              "Avisos de escritorio y punto rojo del panel: importantes (el Coordinador publica, un hilo falla o necesita tu respuesta), todas (incluye cada turno terminado) o ninguna.",
                          },
                          ui.row({ align: "center", gap: 4, shrink: false }, [
                            ui.button({
                              text: "Todas",
                              size: "small",
                              variant: notifications === "all" ? "primary" : "outline",
                              onPress: view.Handler(() => setNotifications("all")),
                            }),
                            ui.button({
                              text: "Importantes",
                              size: "small",
                              variant: notifications === "important" ? "primary" : "outline",
                              onPress: view.Handler(() => setNotifications("important")),
                            }),
                            ui.button({
                              text: "Ninguna",
                              size: "small",
                              variant: notifications === "off" ? "primary" : "outline",
                              onPress: view.Handler(() => setNotifications("off")),
                            }),
                          ]),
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
                                  (() => {
                                    const chartData = buildUsageChartData(usageState.usage, snap);
                                    return ui.frame(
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
                                          ui.text("Tokens por hilo", TEXT_FAINT),
                                          ...(chartData.tierSummary
                                            ? [ui.text(chartData.tierSummary, TEXT_FAINT)]
                                            : []),
                                        ]),
                                        ui.chart({
                                          key: "settings-usage-chart",
                                          w: "full",
                                          label: "Reparto de tokens por hilo",
                                          kind: "bar",
                                          labels: chartData.labels,
                                          series: [
                                            {
                                              name: "Tokens",
                                              values: chartData.values,
                                              color: "accent",
                                            },
                                          ],
                                          horizontal: true,
                                          height: Math.min(220, Math.max(96, chartData.labels.length * 26 + 24)),
                                        }),
                                      ],
                                    );
                                  })(),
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

                ui.divider(),

                // Advanced actions
                ui.col({ w: "full", gap: 8 }, [
                  ui.text("Avanzado", LABEL_MUTED),
                  ui.settingsRow(
                    {
                      id: "project-restart-coordinator",
                      title: "Reiniciar Claude",
                      description:
                        "Crea una sesión nueva de Coordinador para este proyecto. Conserva los hilos, la memoria y los artefactos.",
                    },
                    ui.button({
                      text: "Reiniciar Claude",
                      icon: "refresh",
                      size: "small",
                      variant: "outline",
                      onPress: view.Handler(() => app.handleRestartCoordinator(snap)),
                    }),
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
