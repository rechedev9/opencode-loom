import ui from "@opencode/ui";
import { LABEL_FIELD, LABEL_MUTED, TEXT_FAINT, TEXT_HINT } from "./constants";
import { formatCost, formatTokens, parseModelTiers } from "./format";
import {
  formatInstructionsCounter,
  isInstructionsOverLimit,
} from "./input-limits";
import { readModelChoices, renderModelField } from "./model-field";
import { formatModelRef } from "./parsers-common";
import { isSettingsDraftDirty } from "./settings-dirty";
import { buildUsageChartData } from "./settings-usage";
import {
  renderCrossProjectPermissionsSection,
  renderVerifyPendingSection,
} from "./settings-sections";
import { confirmVerifyCommandForApp, revokeCrossProjectPermissionsForApp } from "./settings-verify";
import {
  isVerifyCommandPending,
  readCrossProjectPermissionLists,
  readSavedVerifyCommand,
} from "./settings-verify-state";
import { renderProjectAppearancePicker } from "./sidebar";
import { t, localeId, addLocalized } from "./i18n.ts";
import type {
  ProjectNotificationSetting,
  ProjectSettingFieldPatch,
  ProjectSnapshot,
  ProjectsApp,
} from "./types";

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
  const { Dialog, Models, Server, I18n } = app.services;
  const maxConcurrentEditor = options?.maxConcurrentEditor;
  const verifyCommandEditor = options?.verifyCommandEditor;
  const getAutoFixCi = options?.getAutoFixCi;
  const getAutoEscalateTier = options?.getAutoEscalateTier;
  const getAutoContinueAfterLimit = options?.getAutoContinueAfterLimit;
  const getNotifications = options?.getNotifications;
  const getThreadStartMode = options?.getThreadStartMode;
  const getProjectIcon = options?.getProjectIcon;
  const getProjectColor = options?.getProjectColor;
  let confirmingVerifyCommand = false;
  let revokingCrossProjectPermissions = false;
  void options?.setProjectIcon;
  void options?.setProjectColor;
  void options?.setNotifications;
  void options?.setThreadStartMode;
  void options?.setAutoFixCi;
  void options?.setAutoEscalateTier;
  void options?.setAutoContinueAfterLimit;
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

  addLocalized(I18n.Changed, () => ctx.AddDialog({
    id: "project-settings",
    title: t(I18n, "settings.title"),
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

      const modelChoices = readModelChoices(Server, Models, app.getModelsCatalogVersion());

      return view.Memo(
        "project-settings-dialog",
        `${modelChoices.version}:${app.changed.Version()}:${settingsProjectId ?? ""}:${app.isSavingSettings()}:${app.isAddingMemory()}:${app.getMemoryBusyKey() ?? ""}:${app.getSettingsPinned()}:${app.getSettingsPaused()}:${app.getSettingsCrossProject()}:${app.getSettingsExternalAccess()}:${settingsThreadStartMode}:${autoFixCi}:${autoEscalateTier}:${autoContinueAfterLimit}:${notifications}:${settingsIcon}:${settingsColor}:${usageKey}:${settingsNameEditor.Version()}:${settingsGoalEditor.Version()}:${settingsInstructionsEditor.Version()}:${settingsCoordinatorModelEditor.Version()}:${settingsThreadModelEditor.Version()}:${settingsTierFastEditor.Version()}:${settingsTierStandardEditor.Version()}:${settingsTierHeavyEditor.Version()}:${maxConcurrentVer}:${verifyCommandVer}:${memoryKeyEditor.Version()}:${memoryContentEditor.Version()}:${localeId(I18n)}`,
        () => {
          const snap = settingsProjectId
            ? app.snapshotsByProject.get(settingsProjectId)
            : undefined;
          if (!snap) {
            return ui.col({ w: "full", pad: 16, gap: 10 }, [
              ui.dialogHeader({ title: t(I18n, "settings.title") }),
              ui.text(t(I18n, "settings.noActiveProject"), TEXT_HINT),
              ui.row({ w: "full", justify: "end" }, [
                ui.button({
                  text: t(I18n, "settings.close"),
                  variant: "ghost",
                  onPress: view.Handler(() => Dialog.Close()),
                }),
              ]),
            ]);
          }

          const savingSettings = app.isSavingSettings();
          const addingMemory = app.isAddingMemory();
          const memoryBusyKey = app.getMemoryBusyKey();
          const settingsPinned = app.getSettingsPinned();
          const settingsPaused = app.getSettingsPaused();
          const settingsCrossProject = app.getSettingsCrossProject();
          const settingsExternalAccess = app.getSettingsExternalAccess();
          const applyPatch = (patch: ProjectSettingFieldPatch): void => {
            app.applyProjectSettingPatch?.(snap.project.id, patch);
          };
          const savedVerifyCommand = readSavedVerifyCommand(snap.project);
          const verifyCommandPending = isVerifyCommandPending(snap.project);
          const crossProjectPermissions = readCrossProjectPermissionLists(snap.project);
          const crossPermissionCount =
            crossProjectPermissions.read.length + crossProjectPermissions.manage.length;

          const savedTiers = parseModelTiers(snap.project.modelTiers);
          const unsavedDraft = {
            name: settingsNameEditor.Text(),
            goal: settingsGoalEditor.Text(),
            instructions: settingsInstructionsEditor.Text(),
            coordinatorModel: settingsCoordinatorModelEditor.Text(),
            threadModel: settingsThreadModelEditor.Text(),
            tierFast: settingsTierFastEditor.Text(),
            tierStandard: settingsTierStandardEditor.Text(),
            tierHeavy: settingsTierHeavyEditor.Text(),
            maxConcurrent: maxConcurrentEditor ? maxConcurrentEditor.Text() : "0",
            verifyCommand: verifyCommandEditor ? verifyCommandEditor.Text() : "",
            threadStartMode: settingsThreadStartMode,
          };
          const savedDraft = {
            name: snap.project.name,
            goal: snap.project.goal,
            instructions: snap.project.instructions,
            coordinatorModel: formatModelRef(snap.project.coordinatorModel),
            threadModel: formatModelRef(snap.project.threadModel),
            tierFast: savedTiers.fast ?? "",
            tierStandard: savedTiers.standard ?? "",
            tierHeavy: savedTiers.heavy ?? "",
            maxConcurrent:
              snap.project.maxConcurrentThreads !== undefined
                ? String(snap.project.maxConcurrentThreads)
                : "0",
            verifyCommand: snap.project.verifyCommand ?? "",
            threadStartMode: snap.project.threadStartMode ?? "auto",
          };
          const hasUnsavedChanges = isSettingsDraftDirty(unsavedDraft, savedDraft);
          const instructionsText = settingsInstructionsEditor.Text();
          const instructionsOverLimit = isInstructionsOverLimit(instructionsText);

          const canAddMemory =
            !addingMemory &&
            memoryKeyEditor.Text().trim().length > 0 &&
            memoryContentEditor.Text().trim().length > 0;

          return ui.col({ w: "full", h: "full" }, [
            // Fixed header
            ui.col({ w: "full", shrink: false }, [
              ui.dialogHeader({
                title: t(I18n, "settings.title"),
                description: snap.project.directory,
                ...(snap.project.paused ? { badge: t(I18n, "settings.paused") } : {}),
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
                  ui.text(t(I18n, "settings.general"), LABEL_MUTED),
                  ui.col({ w: "full", gap: 4 }, [
                    ui.text(t(I18n, "settings.name"), LABEL_FIELD),
                    ui.field({
                      key: "settings-name",
                      editor: settingsNameEditor,
                      placeholder: t(I18n, "settings.namePlaceholder"),
                    }),
                  ]),
                  ...(getProjectIcon && getProjectColor
                    ? [
                        renderProjectAppearancePicker(view, {
                          keyPrefix: "settings-project",
                          selectedIcon: settingsIcon,
                          selectedColor: settingsColor,
                          projectName: settingsNameEditor.Text().trim() || snap.project.name,
                          onSelectIcon: (icon) => applyPatch({ icon }),
                          onSelectColor: (color) =>
                            applyPatch({ color: settingsColor === color ? "" : color }),
                        },
                        I18n,
                        ),
                      ]
                    : []),
                  ui.col({ w: "full", gap: 4 }, [
                    ui.text(t(I18n, "settings.goal"), LABEL_FIELD),
                    ui.field({
                      key: "settings-goal",
                      editor: settingsGoalEditor,
                      placeholder: t(I18n, "settings.goalPlaceholder"),
                    }),
                  ]),
                  ui.col({ w: "full", gap: 4 }, [
                    ui.text(t(I18n, "settings.permanentInstructions"), LABEL_FIELD),
                    ui.field({
                      key: "settings-instructions",
                      editor: settingsInstructionsEditor,
                      placeholder: t(I18n, "settings.instructionsPlaceholder"),
                      multiline: true,
                      minH: 76,
                      maxH: 150,
                    }),
                    ui.text(
                      instructionsOverLimit
                        ? `${formatInstructionsCounter(instructionsText, I18n)}${t(I18n, "settings.instructionsOverSuffix")}`
                        : formatInstructionsCounter(instructionsText, I18n),
                      {
                        size: 11,
                        color: instructionsOverLimit ? "status-danger" : "text-weaker",
                        tabular: true,
                      },
                    ),
                  ]),
                  ui.checkbox({
                    key: "settings-external-access",
                    text: t(I18n, "settings.externalAccess"),
                    description:
                      t(I18n, "settings.externalAccessDesc"),
                    checked: settingsExternalAccess,
                    onChange: view.Handler((ev) => {
                      applyPatch({ allowExternalAccess: Boolean(ev.checked) });
                    }),
                  }),
                  ...(crossPermissionCount > 0
                    ? [
                        renderCrossProjectPermissionsSection(view, {
                          permissions: crossProjectPermissions,
                          count: crossPermissionCount,
                          busy: revokingCrossProjectPermissions,
                          onRevoke: () => {
                            if (revokingCrossProjectPermissions) return;
                            task.spawn(async () => {
                              revokingCrossProjectPermissions = true;
                              app.notifyChanged();
                              try {
                                await revokeCrossProjectPermissionsForApp(app, snap.project.id);
                              } finally {
                                revokingCrossProjectPermissions = false;
                                app.notifyChanged();
                              }
                            });
                          },
                        },
                        I18n,
                        ),
                      ]
                    : []),
                  ...(getThreadStartMode
                    ? [
                        ui.col({ w: "full", gap: 4 }, [
                          ui.text(t(I18n, "settings.threadStart"), LABEL_FIELD),
                          ui.select({
                            key: "settings-thread-start-mode",
                            w: "full",
                            value: settingsThreadStartMode,
                            options: [
                              {
                                value: "auto",
                                label: t(I18n, "settings.startAuto"),
                              },
                              {
                                value: "propose",
                                label: t(I18n, "settings.startPropose"),
                              },
                            ],
                            onChange: view.Handler((ev) => {
                              if (ev.value === "auto" || ev.value === "propose") {
                                app.setSettingsThreadStartMode(ev.value);
                              }
                            }),
                          }),
                          ui.text(
                            t(I18n, "settings.startModeHint"),
                            TEXT_FAINT,
                          ),
                        ]),
                      ]
                    : []),
                ]),

                ui.divider(),

                // Default models
                ui.col({ w: "full", gap: 10 }, [
                  ui.text(t(I18n, "settings.defaultModels"), LABEL_MUTED),
                  renderModelField(view, app, modelChoices, {
                    key: "settings-coord-model",
                    label: t(I18n, "settings.coordModel"),
                    editor: settingsCoordinatorModelEditor,
                    placeholder: "google-ai-plan/gemini-4-neon#high",
                  }),
                  renderModelField(view, app, modelChoices, {
                    key: "settings-thread-model",
                    label: t(I18n, "settings.threadModel"),
                    editor: settingsThreadModelEditor,
                    placeholder: "opencode/deepseek-v4.1-flash-free#high",
                  }),
                ]),

                ui.divider(),

                // Model tiers
                ui.col({ w: "full", gap: 10 }, [
                  ui.row({ w: "full", align: "center", justify: "between" }, [
                    ui.text(t(I18n, "settings.modelTiers"), LABEL_MUTED),
                    ui.text(t(I18n, "settings.tiersHint"), TEXT_FAINT),
                  ]),
                  renderModelField(view, app, modelChoices, {
                    key: "settings-tier-fast",
                    label: t(I18n, "settings.tierFast"),
                    editor: settingsTierFastEditor,
                    placeholder: "Ej. google-ai-plan/gemini-4-flash",
                  }),
                  renderModelField(view, app, modelChoices, {
                    key: "settings-tier-standard",
                    label: t(I18n, "settings.tierStandard"),
                    editor: settingsTierStandardEditor,
                    placeholder: "Ej. google-ai-plan/gemini-helium",
                  }),
                  renderModelField(view, app, modelChoices, {
                    key: "settings-tier-heavy",
                    label: t(I18n, "settings.tierHeavy"),
                    editor: settingsTierHeavyEditor,
                    placeholder: "Ej. google-ai-plan/gemini-4-neon#high",
                  }),
                ]),

                ui.divider(),

                // Behavior toggles: Pinned, Paused & Cross-project messaging
                ui.settingsList({ title: t(I18n, "settings.behavior") }, [
                  ui.settingsRow(
                    {
                      id: "project-pinned",
                      title: t(I18n, "settings.pinProject"),
                      description: t(I18n, "settings.pinProjectDesc"),
                    },
                    ui.switch({
                      checked: settingsPinned,
                      onChange: view.Handler((ev) => {
                        applyPatch({ pinned: Boolean(ev.checked) });
                      }),
                    }),
                  ),
                  ui.settingsRow(
                    {
                      id: "project-paused",
                      title: settingsPaused ? t(I18n, "settings.coordPaused") : t(I18n, "settings.pauseCoordinator"),
                      description:
                        t(I18n, "settings.pauseDesc"),
                    },
                    ui.switch({
                      checked: settingsPaused,
                      onChange: view.Handler((ev) => {
                        applyPatch({ paused: Boolean(ev.checked) });
                      }),
                    }),
                  ),
                  ui.settingsRow(
                    {
                      id: "project-cross-messaging",
                      title: t(I18n, "settings.crossMessaging"),
                      description:
                        t(I18n, "settings.crossMessagingDesc"),
                    },
                    ui.switch({
                      checked: settingsCrossProject,
                      onChange: view.Handler((ev) => {
                        applyPatch({ allowCrossProjectMessaging: Boolean(ev.checked) });
                      }),
                    }),
                  ),
                  ...(getAutoFixCi
                    ? [
                        ui.settingsRow(
                          {
                            id: "project-auto-fix-ci",
                            title: t(I18n, "settings.autoFixCi"),
                            description:
                              t(I18n, "settings.autoFixCiDesc"),
                          },
                          ui.switch({
                            checked: autoFixCi,
                            onChange: view.Handler((ev) => {
                              applyPatch({ autoFixCi: Boolean(ev.checked) });
                            }),
                          }),
                        ),
                      ]
                    : []),
                  ...(getAutoEscalateTier
                    ? [
                        ui.settingsRow(
                          {
                            id: "project-auto-escalate-tier",
                            title: t(I18n, "settings.autoEscalate"),
                            description:
                              t(I18n, "settings.autoEscalateDesc"),
                          },
                          ui.switch({
                            checked: autoEscalateTier,
                            onChange: view.Handler((ev) => {
                              applyPatch({ autoEscalateTier: Boolean(ev.checked) });
                            }),
                          }),
                        ),
                      ]
                    : []),
                  ...(getAutoContinueAfterLimit
                    ? [
                        ui.settingsRow(
                          {
                            id: "project-auto-continue-limit",
                            title: t(I18n, "settings.autoContinue"),
                            description:
                              t(I18n, "settings.autoContinueDesc"),
                          },
                          ui.switch({
                            checked: autoContinueAfterLimit,
                            onChange: view.Handler((ev) => {
                              applyPatch({ autoContinueAfterLimit: Boolean(ev.checked) });
                            }),
                          }),
                        ),
                      ]
                    : []),
                  ...(getNotifications
                    ? [
                        ui.settingsRow(
                          {
                            id: "project-notifications",
                            title: t(I18n, "settings.notifications"),
                            description:
                              t(I18n, "settings.notificationsDesc"),
                          },
                          ui.row({ align: "center", gap: 4, shrink: false }, [
                            ui.button({
                              text: t(I18n, "settings.notifAll"),
                              size: "small",
                              variant: notifications === "all" ? "primary" : "outline",
                              onPress: view.Handler(() => applyPatch({ notifications: "all" })),
                            }),
                            ui.button({
                              text: t(I18n, "settings.notifImportant"),
                              size: "small",
                              variant: notifications === "important" ? "primary" : "outline",
                              onPress: view.Handler(() => applyPatch({ notifications: "important" })),
                            }),
                            ui.button({
                              text: t(I18n, "settings.notifOff"),
                              size: "small",
                              variant: notifications === "off" ? "primary" : "outline",
                              onPress: view.Handler(() => applyPatch({ notifications: "off" })),
                            }),
                          ]),
                        ),
                      ]
                    : []),
                ]),
                ...(verifyCommandEditor
                  ? [
                      ui.col({ w: "full", gap: 4 }, [
                        ui.text(t(I18n, "settings.verifyCommandLabel"), LABEL_FIELD),
                        ui.field({
                          key: "settings-verify-command",
                          editor: verifyCommandEditor,
                          placeholder: t(I18n, "settings.verifyCommandPlaceholder"),
                          mono: true,
                        }),
                        ui.text(
                          t(I18n, "settings.verifyCommandHint"),
                          TEXT_FAINT,
                        ),
                        ...(verifyCommandPending
                          ? [
                              renderVerifyPendingSection(view, {
                                command: savedVerifyCommand,
                                busy: confirmingVerifyCommand,
                                onConfirm: () => {
                                  if (confirmingVerifyCommand) return;
                                  task.spawn(async () => {
                                    confirmingVerifyCommand = true;
                                    app.notifyChanged();
                                    try {
                                      await confirmVerifyCommandForApp(
                                        app,
                                        snap.project.id,
                                        savedVerifyCommand,
                                      );
                                    } finally {
                                      confirmingVerifyCommand = false;
                                      app.notifyChanged();
                                    }
                                  });
                                },
                              },
                              I18n,
                              ),
                            ]
                          : []),
                      ]),
                    ]
                  : []),
                ...(maxConcurrentEditor
                  ? [
                      ui.col({ w: "full", gap: 4 }, [
                        ui.text(t(I18n, "settings.maxConcurrentLabel"), LABEL_FIELD),
                        ui.field({
                          key: "settings-max-concurrent-threads",
                          editor: maxConcurrentEditor,
                          placeholder: "0",
                          mono: true,
                        }),
                        ui.text(
                          t(I18n, "settings.maxConcurrentHint"),
                          TEXT_FAINT,
                        ),
                      ]),
                    ]
                  : []),

                ui.divider(),

                // Usage and cost section
                ui.col({ w: "full", gap: 8 }, [
                  ui.row({ w: "full", align: "center", justify: "between" }, [
                    ui.text(t(I18n, "settings.usage"), LABEL_MUTED),
                    ui.iconButton({
                      icon: "refresh",
                      size: "small",
                      variant: "ghost",
                      label: t(I18n, "settings.refreshUsage"),
                      help: t(I18n, "settings.refreshUsageHelp"),
                      disabled: Boolean(usageState?.loading),
                      onPress: view.Handler(() => app.loadProjectUsage(snap.project.id, true)),
                    }),
                  ]),
                  ...(usageState?.loading && !usageState.loaded
                    ? [
                        ui.row({ w: "full", align: "center", gap: 8, py: 4 }, [
                          ui.loader({ size: 12 }),
                          ui.text(t(I18n, "settings.calculatingUsage"), TEXT_HINT),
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
                                    ui.text(t(I18n, "settings.totalTokens"), TEXT_FAINT),
                                    ui.text(formatTokens(usageState.usage.totalTokens, I18n), {
                                      size: 14,
                                      weight: "semibold",
                                      color: "text-strong",
                                      tabular: true,
                                    }),
                                  ]),
                                  ui.col({ align: "end", gap: 1 }, [
                                    ui.text(t(I18n, "settings.totalCost"), TEXT_FAINT),
                                    ui.text(formatCost(usageState.usage.totalCost, I18n), {
                                      size: 14,
                                      weight: "semibold",
                                      color: "text-strong",
                                      tabular: true,
                                    }),
                                  ]),
                                ]),
                                ui.row({ w: "full", align: "center", gap: 10, wrap: true }, [
                                  ui.text(t(I18n, "settings.inputLine", { value: formatTokens(usageState.usage.inputTokens, I18n) }), TEXT_FAINT),
                                  ui.text(t(I18n, "settings.outputLine", { value: formatTokens(usageState.usage.outputTokens, I18n) }), TEXT_FAINT),
                                  ...(usageState.usage.reasoningTokens > 0
                                    ? [
                                        ui.text(
                                          t(I18n, "settings.reasoningLine", { value: formatTokens(usageState.usage.reasoningTokens, I18n) }),
                                          TEXT_FAINT,
                                        ),
                                      ]
                                    : []),
                                  ...(usageState.usage.cacheReadTokens > 0
                                    ? [
                                        ui.text(
                                          t(I18n, "settings.cacheLine", { value: formatTokens(usageState.usage.cacheReadTokens, I18n) }),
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
                                      ui.text(t(I18n, "settings.coordinator"), {
                                        size: 11,
                                        weight: "medium",
                                        color: "text-strong",
                                        noWrap: true,
                                      }),
                                      ui.row({ align: "center", gap: 8, shrink: false }, [
                                        ui.text(
                                          t(I18n, "settings.tok", { value: formatTokens(usageState.usage.coordinatorTokens, I18n) }),
                                          {
                                            size: 11,
                                            color: "text-weaker",
                                            tabular: true,
                                            noWrap: true,
                                          },
                                        ),
                                        ui.text(formatCost(usageState.usage.coordinatorCost, I18n), {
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
                                    const chartData = buildUsageChartData(usageState.usage, snap, I18n);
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
                                          ui.text(t(I18n, "settings.tokensPerThread"), TEXT_FAINT),
                                          ...(chartData.tierSummary
                                            ? [ui.text(chartData.tierSummary, TEXT_FAINT)]
                                            : []),
                                        ]),
                                        ui.chart({
                                          key: "settings-usage-chart",
                                          w: "full",
                                          label: t(I18n, "settings.tokensChartLabel"),
                                          kind: "bar",
                                          labels: chartData.labels,
                                          series: [
                                            {
                                              name: t(I18n, "settings.tokensSeries"),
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
                                    ui.text(t(I18n, "settings.threadBreakdown"), TEXT_FAINT),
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
                                            ui.text(t(I18n, "settings.tok", { value: formatTokens(entry.totalTokens, I18n) }), {
                                              size: 11,
                                              color: "text-weaker",
                                              tabular: true,
                                              noWrap: true,
                                            }),
                                            ui.text(formatCost(entry.cost, I18n), {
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
                              : [ui.text(t(I18n, "settings.noThreadBreakdown"), TEXT_FAINT)]),
                          ]
                        : [ui.text(t(I18n, "settings.noUsageData"), TEXT_FAINT)]),
                ]),

                ui.divider(),

                // Shared memory manager
                ui.col({ w: "full", gap: 8 }, [
                  ui.row({ w: "full", align: "center", justify: "between" }, [
                    ui.text(
                      t(I18n, "ctx.sharedMemory", { count: snap.project.memory.length }),
                      LABEL_MUTED,
                    ),
                    ui.text(t(I18n, "settings.savesInstantly"), TEXT_FAINT),
                  ]),
                  ...(snap.project.memory.length === 0
                    ? [
                        ui.text(
                          t(I18n, "settings.noMemoryEntries"),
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
                                label: t(I18n, "ctx.deleteMemory", { key: entry.key }),
                                help: t(I18n, "ctx.deleteMemoryEntry"),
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
                      ui.text(t(I18n, "settings.addOrUpdateEntry"), LABEL_FIELD),
                      ui.field({
                        key: "settings-mem-key",
                        editor: memoryKeyEditor,
                        placeholder: t(I18n, "settings.memKeyPlaceholder"),
                        mono: true,
                      }),
                      ui.field({
                        key: "settings-mem-content",
                        editor: memoryContentEditor,
                        placeholder: t(I18n, "settings.memContentPlaceholder"),
                        multiline: true,
                        maxH: 88,
                      }),
                      ui.row({ w: "full", justify: "end" }, [
                        ui.button({
                          text: addingMemory ? t(I18n, "settings.addingMemory") : t(I18n, "settings.addMemory"),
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
                  ui.text(t(I18n, "settings.advanced"), LABEL_MUTED),
                  ui.settingsRow(
                    {
                      id: "project-restart-coordinator",
                      title: t(I18n, "settings.restartCoordinator"),
                      description:
                        t(I18n, "settings.restartCoordinatorDesc"),
                    },
                    ui.button({
                      text: t(I18n, "settings.restartCoordinator"),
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
                ui.row({ align: "center", gap: 6, grow: 1, shrink: true, minW: 0 }, [
                  ...(hasUnsavedChanges
                    ? [
                        ui.icon("info", { size: 11, color: "status-warning", shrink: false }),
                        ui.text(t(I18n, "settings.unsavedChanges"), {
                          size: 11,
                          color: "status-warning",
                          noWrap: true,
                        }),
                      ]
                    : []),
                ]),
                ui.row({ align: "center", gap: 8 }, [
                  ui.button({
                    text: t(I18n, "common.cancel"),
                    variant: "ghost",
                    onPress: view.Handler(() => {
                      if (!hasUnsavedChanges) {
                        Dialog.Close();
                        return;
                      }
                      task.spawn(async () => {
                        const confirmed = await Dialog.ConfirmAsync({
                          title: t(I18n, "settings.discardChangesTitle"),
                          body: t(I18n, "settings.discardChangesBody"),
                          confirmLabel: t(I18n, "settings.discardChangesConfirm"),
                          cancelLabel: t(I18n, "settings.keepEditing"),
                          destructive: true,
                        });
                        if (confirmed) Dialog.Close();
                      });
                    }),
                  }),
                  ui.button({
                    text: savingSettings ? t(I18n, "settings.saving") : t(I18n, "settings.saveChanges"),
                    variant: "primary",
                    disabled:
                      savingSettings ||
                      instructionsOverLimit ||
                      !settingsNameEditor.Text().trim(),
                    loading: savingSettings,
                    ...(instructionsOverLimit
                      ? { help: t(I18n, "settings.instructionsOverHelp") }
                      : {}),
                    onPress: view.Handler(() => app.handleSaveProjectSettings(snap)),
                  }),
                ]),
              ]),
            ]),
          ]);
        },
      );
    },
  }));
}
