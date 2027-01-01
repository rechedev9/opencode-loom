import ui from "@opencode/ui";
import { TEXT_FAINT, TEXT_HINT } from "./constants";
import type { ArtifactPreviewCallbacks, ArtifactPreviewState } from "./types";
import { t, type Translator } from "./i18n.ts";

export type { ArtifactPreviewCallbacks, ArtifactPreviewState };

export function renderArtifactPreview(
  view: View,
  preview: ArtifactPreviewState,
  callbacks: ArtifactPreviewCallbacks,
  translator?: Translator,
): UiNode {
  const I18n = translator;
  const { artifact } = preview;
  const canCopy =
    !preview.loading &&
    !preview.missing &&
    !preview.error &&
    preview.content.length > 0;

  return ui.col({ w: "full", h: "full", fill: "bg-base" }, [
    // ZONE 1: Fixed header
    ui.col({ w: "full", shrink: false }, [
      ui.row({ w: "full", px: 8, py: 7, align: "center", justify: "between", gap: 6 }, [
        ui.row({ align: "center", gap: 4, grow: 1, shrink: true, minW: 0 }, [
          ui.button({
            text: I18n ? t(I18n, "artifact.back") : "← Volver",
            size: "small",
            variant: "ghost-muted",
            help: I18n ? t(I18n, "artifact.backHelp") : "Volver a la vista anterior",
            onPress: view.Handler(() => callbacks.onBack()),
          }),
          ui.icon("file-document", { size: 13, color: "icon-weak", shrink: false }),
          ui.text(artifact.title || (I18n ? t(I18n, "artifact.fallbackTitle") : "Artefacto"), {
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
          ui.button({
            text: I18n ? t(I18n, "artifact.copy") : "Copiar",
            icon: "copy",
            size: "small",
            variant: "ghost",
            disabled: !canCopy,
            help: I18n ? t(I18n, "artifact.copyHelp") : "Copiar contenido al portapapeles",
            onPress: view.Handler(() => callbacks.onCopy(preview.content)),
          }),
          ui.button({
            text: I18n ? t(I18n, "artifact.openFile") : "Abrir archivo",
            icon: "open-file",
            size: "small",
            variant: "outline",
            help: artifact.path,
            onPress: view.Handler(() => callbacks.onOpenFile(artifact)),
          }),
        ]),
      ]),
      ...(artifact.path
        ? [
            ui.row({ w: "full", px: 10, pb: 6, align: "center", gap: 6 }, [
              ui.text(artifact.path, {
                size: 10,
                color: "text-weaker",
                mono: true,
                noWrap: true,
                truncate: true,
                grow: 1,
                shrink: true,
                minW: 0,
              }),
            ]),
          ]
        : []),
      ui.divider(),
    ]),

    // ZONE 2: Scrollable central preview area
    ui.col(
      {
        key: `artifact-preview-body-${artifact.id}`,
        w: "full",
        grow: 1,
        shrink: true,
        minH: 0,
        scrollY: true,
        px: 12,
        py: 10,
        gap: 10,
      },
      [
        ...(preview.loading
          ? [
              ui.row({ w: "full", align: "center", gap: 8, py: 12 }, [
                ui.loader({ size: 14 }),
                ui.text(I18n ? t(I18n, "artifact.loadingPreview") : "Cargando vista previa del artefacto...", TEXT_HINT),
              ]),
            ]
          : preview.missing
            ? [
                ui.frame(
                  {
                    key: `artifact-missing-${artifact.id}`,
                    direction: "col",
                    w: "full",
                    px: 12,
                    py: 10,
                    gap: 6,
                    radius: 8,
                    fill: "status-warning-bg",
                    border: "border-weak",
                    borderWidth: 1,
                  },
                  [
                    ui.row({ align: "center", gap: 6 }, [
                      ui.icon("circle-exclamation", {
                        size: 13,
                        tone: "warning",
                        shrink: false,
                      }),
                      ui.text(I18n ? t(I18n, "artifact.fileNotFound") : "Archivo no encontrado", {
                        size: 12,
                        weight: "semibold",
                        color: "text-strong",
                      }),
                    ]),
                    ui.text(
                      I18n ? t(I18n, "artifact.fileNotFoundBody", { path: artifact.path }) : `No se pudo localizar el archivo en disco: ${artifact.path}`,
                      {
                        size: 11,
                        color: "text-weak",
                        wrap: true,
                        selectable: true,
                      },
                    ),
                    ...(artifact.summary
                      ? [
                          ui.text(artifact.summary, {
                            size: 11,
                            color: "text-base",
                            wrap: true,
                          }),
                        ]
                      : []),
                  ],
                ),
              ]
            : preview.error
              ? [
                  ui.frame(
                    {
                      key: `artifact-error-${artifact.id}`,
                      direction: "col",
                      w: "full",
                      px: 12,
                      py: 10,
                      gap: 6,
                      radius: 8,
                      fill: "status-danger-bg",
                      border: "border-weak",
                      borderWidth: 1,
                    },
                    [
                      ui.row({ align: "center", gap: 6 }, [
                        ui.icon("circle-exclamation", {
                          size: 13,
                          tone: "danger",
                          shrink: false,
                        }),
                        ui.text(I18n ? t(I18n, "artifact.couldNotRead") : "No se pudo leer el artefacto", {
                          size: 12,
                          weight: "semibold",
                          color: "text-strong",
                        }),
                      ]),
                      ui.text(preview.error, {
                        size: 11,
                        color: "text-base",
                        wrap: true,
                        selectable: true,
                      }),
                    ],
                  ),
                ]
              : [
                  ...(preview.truncated
                    ? [
                        ui.frame(
                          {
                            key: `artifact-truncated-${artifact.id}`,
                            direction: "row",
                            w: "full",
                            px: 10,
                            py: 7,
                            gap: 6,
                            radius: 6,
                            align: "center",
                            fill: "status-warning-bg",
                            border: "border-weak",
                            borderWidth: 1,
                          },
                          [
                            ui.icon("info", {
                              size: 12,
                              tone: "warning",
                              shrink: false,
                            }),
                            ui.text(
                              I18n ? t(I18n, "artifact.truncatedNote") : "Vista previa truncada por tamaño. Usa \"Abrir archivo\" para ver el documento completo.",
                              {
                                size: 11,
                                color: "text-strong",
                                wrap: true,
                                grow: 1,
                                shrink: true,
                                minW: 0,
                              },
                            ),
                          ],
                        ),
                      ]
                    : []),
                  ...(preview.content.trim().length > 0
                    ? [
                        ui.markdown({
                          key: `artifact-md-${artifact.id}`,
                          source: preview.content,
                          size: 12,
                          selectable: true,
                        }),
                      ]
                    : [
                        ui.text(I18n ? t(I18n, "artifact.empty") : "El artefacto está vacío.", TEXT_FAINT),
                      ]),
                ]),
      ],
    ),
  ]);
}
