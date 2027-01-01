import ui from "@opencode/ui";
import { LABEL_FIELD, LABEL_MUTED, TEXT_FAINT, TEXT_HINT } from "./constants";
import { contextItemIcon } from "./format";
import { formatModelRef } from "./parsers-common";
import { t, localeId, addLocalized } from "./i18n";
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
  const { I18n } = app.services;
  const coordModel = formatModelRef(snap.project.coordinatorModel);
  const threadModel = formatModelRef(snap.project.threadModel);
  const memoryBusyKey = app.getMemoryBusyKey();
  const removingContextId = app.getRemovingContextId();

  return [
    // Context header with HANDOFF export
    ui.row({ w: "full", align: "center", justify: "between", gap: 6 }, [
      ui.text(t(I18n, "ctx.projectContext"), LABEL_MUTED),
      ...(callbacks?.onExportHandoff
        ? [
            ui.button({
              key: `export-handoff-${snap.project.id}`,
              text: t(I18n, "ctx.exportHandoff"),
              icon: "download",
              size: "small",
              variant: "ghost-muted",
              help: t(I18n, "ctx.exportHandoffHelp"),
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
        ui.text(t(I18n, "ctx.instructions"), LABEL_MUTED),
        ui.button({
          text: t(I18n, "ctx.edit"),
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
            snap.project.instructions || t(I18n, "ctx.noPermanentInstructions"),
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
            ui.text(t(I18n, "ctx.defaultModels"), LABEL_MUTED),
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
                        ui.text(t(I18n, "ctx.coordinator"), TEXT_HINT),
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
                        ui.text(t(I18n, "ctx.threads"), TEXT_HINT),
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
            ui.text(t(I18n, "ctx.artifactsCount", { count: snap.project.artifacts.length }), LABEL_MUTED),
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
                      help: t(I18n, "ctx.artifactPreview", { title: artifact.title }),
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
                    label: t(I18n, "ctx.openInWorkspace", { title: artifact.title }),
                    help: t(I18n, "ctx.openFileWorkspace"),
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
        ui.text(t(I18n, "ctx.sharedMemory", { count: snap.project.memory.length }), LABEL_MUTED),
        ui.button({
          text: t(I18n, "ctx.manage"),
          size: "small",
          variant: "ghost-muted",
          onPress: view.Handler(() => app.openProjectSettings(snap)),
        }),
      ]),
      ...(snap.project.memory.length === 0
        ? [ui.text(t(I18n, "ctx.noMemories"), TEXT_FAINT)]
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
                    label: t(I18n, "ctx.deleteMemory", { key: entry.key }),
                    help: t(I18n, "ctx.deleteMemoryEntry"),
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
        ui.text(t(I18n, "ctx.linkedContext", { count: snap.project.contextItems.length }), LABEL_MUTED),
        ui.button({
          text: t(I18n, "ctx.add"),
          icon: "plus",
          size: "small",
          variant: "ghost-muted",
          help: t(I18n, "ctx.addHelp"),
          onPress: view.Handler(() => app.openAddContextDialog(snap.project.id)),
        }),
      ]),
      ...(snap.project.contextItems.length === 0
        ? [
            ui.text(
              t(I18n, "ctx.noLinked"),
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
                    help: t(I18n, "ctx.openTarget", { target: item.target }),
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
                  label: t(I18n, "ctx.deleteItem", { label: item.label }),
                  help: t(I18n, "ctx.removeItem"),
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
  const { I18n } = app.services;
  const state = app.getAutomationsState(snap.project.id);
  const deletingId = app.getDeletingAutomationId();

  return [
    ui.row({ w: "full", align: "center", justify: "between", gap: 8 }, [
      ui.text(t(I18n, "ctx.scheduledTasks"), LABEL_MUTED),
      ui.row({ align: "center", gap: 4 }, [
        ui.iconButton({
          icon: "refresh",
          size: "small",
          variant: "ghost",
          label: t(I18n, "ctx.refreshAutomations"),
          help: t(I18n, "ctx.refreshAutomations"),
          disabled: state.loading,
          onPress: view.Handler(() => app.loadAutomations(snap.project.id, true)),
        }),
        ...(!state.disabled
          ? [
              ui.button({
                text: t(I18n, "ctx.new"),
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
            ui.text(t(I18n, "ctx.loadingTasks"), TEXT_HINT),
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
                ui.text(t(I18n, "ctx.automationsDisabled"), {
                  size: 12,
                  weight: "semibold",
                  color: "text-strong",
                }),
              ]),
              ui.text(
                state.disabledReason ??
                  t(I18n, "ctx.automationsDisabledBody"),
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
            ui.text(t(I18n, "ctx.noTasks"), {
              size: 12,
              weight: "medium",
              color: "text-weak",
              textAlign: "center",
            }),
            ui.text(
              t(I18n, "ctx.noTasksBody"),
              { size: 11, color: "text-weaker", textAlign: "center", wrap: true },
            ),
            ui.button({
              text: t(I18n, "ctx.createAutomation"),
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
                    text: item.status === "active" ? t(I18n, "ctx.active") : item.status,
                    variant: item.status === "active" ? "accent" : "subtle",
                  }),
                  ui.iconButton({
                    icon: "trash",
                    size: "small",
                    variant: "ghost",
                    label: t(I18n, "ctx.deleteAutomationName", { name: item.name }),
                    help: t(I18n, "ctx.deleteAutomation"),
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
                      ui.text(t(I18n, "ctx.runs", { count: item.runCount }), {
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
                            ui.text(t(I18n, "ctx.next", { value: item.nextDueAt }), {
                              size: 10,
                              color: "text-weaker",
                              noWrap: true,
                              truncate: true,
                            }),
                          ]
                        : [ui.box({})]),
                      ...(item.lastOutcome
                        ? [
                            ui.text(t(I18n, "ctx.last", { value: item.lastOutcome }), {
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
  const { Dialog, Workspace, I18n } = app.services;
  const {
    contextTargetEditor,
    contextLabelEditor,
    automationNameEditor,
    automationScheduleEditor,
    automationPromptEditor,
  } = app.editors;

  // Dialog: Add context item
  addLocalized(I18n.Changed, () => ctx.AddDialog({
    id: "add-context-item",
    title: t(I18n, "ctx.addContext"),
    size: "medium",
    render: (view) =>
      view.Memo(
        "add-context-item-dialog",
        `${app.changed.Version()}:${app.getContextProjectId() ?? ""}:${app.getContextKind()}:${app.isAddingContextItem()}:${contextTargetEditor.Version()}:${contextLabelEditor.Version()}:${localeId(I18n)}`,
        () => {
          const kind = app.getContextKind();
          const adding = app.isAddingContextItem();
          const canSave = !adding && contextTargetEditor.Text().trim().length > 0;

          return ui.col({ w: "full" }, [
            ui.dialogHeader({
              title: t(I18n, "ctx.addToContext"),
              description: t(I18n, "ctx.addToContextDesc"),
            }),
            ui.divider(),
            ui.col({ w: "full", pad: 16, gap: 12 }, [
              ui.col({ w: "full", gap: 4 }, [
                ui.text(t(I18n, "ctx.type"), LABEL_FIELD),
                ui.select({
                  key: "context-item-kind",
                  w: "full",
                  value: kind,
                  options: [
                    { value: "file", label: t(I18n, "ctx.file") },
                    { value: "folder", label: t(I18n, "ctx.folder") },
                    { value: "url", label: t(I18n, "ctx.urlLink") },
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
                ui.text(kind === "url" ? t(I18n, "ctx.url") : t(I18n, "ctx.path"), LABEL_FIELD),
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
                          text: t(I18n, "ctx.browse"),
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
                ui.text(t(I18n, "ctx.labelOptional"), LABEL_FIELD),
                ui.field({
                  key: "context-item-label",
                  editor: contextLabelEditor,
                  placeholder: t(I18n, "ctx.labelExample"),
                }),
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
                text: adding ? t(I18n, "ctx.adding") : t(I18n, "ctx.add"),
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
  }));

  // Dialog: New automation
  addLocalized(I18n.Changed, () => ctx.AddDialog({
    id: "new-automation",
    title: t(I18n, "ctx.newAutomation"),
    size: "medium",
    render: (view) =>
      view.Memo(
        "new-automation-dialog",
        `${app.changed.Version()}:${app.getAutomationProjectId() ?? ""}:${app.getAutomationTriggerKind()}:${app.isCreatingAutomation()}:${automationNameEditor.Version()}:${automationScheduleEditor.Version()}:${automationPromptEditor.Version()}:${localeId(I18n)}`,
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
              ? t(I18n, "ctx.scheduleEvery")
              : triggerKind === "cron"
                ? t(I18n, "ctx.scheduleCron")
                : t(I18n, "ctx.scheduleAt");

          const schedulePlaceholder =
            triggerKind === "every"
              ? "30 minutes"
              : triggerKind === "cron"
                ? "0 9 * * 1-5"
                : "in 15 minutes";

          return ui.col({ w: "full" }, [
            ui.dialogHeader({
              title: t(I18n, "ctx.newScheduledTask"),
              description: t(I18n, "ctx.newScheduledTaskDesc"),
            }),
            ui.divider(),
            ui.col({ w: "full", pad: 16, gap: 12 }, [
              ui.col({ w: "full", gap: 4 }, [
                ui.text(t(I18n, "ctx.name"), LABEL_FIELD),
                ui.field({
                  key: "auto-name",
                  editor: automationNameEditor,
                  placeholder: t(I18n, "ctx.nameExample"),
                }),
              ]),
              ui.col({ w: "full", gap: 4 }, [
                ui.text(t(I18n, "ctx.scheduleType"), LABEL_FIELD),
                ui.select({
                  key: "auto-trigger-kind",
                  w: "full",
                  value: triggerKind,
                  options: [
                    { value: "every", label: t(I18n, "ctx.every") },
                    { value: "cron", label: t(I18n, "ctx.cron") },
                    { value: "at", label: t(I18n, "ctx.at") },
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
                ui.text(t(I18n, "ctx.promptToRun"), LABEL_FIELD),
                ui.field({
                  key: "auto-prompt",
                  editor: automationPromptEditor,
                  placeholder: t(I18n, "ctx.promptPlaceholder"),
                  multiline: true,
                  minH: 80,
                  maxH: 150,
                }),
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
                text: creating ? t(I18n, "ctx.creating") : t(I18n, "ctx.schedule"),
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
  }));
}
