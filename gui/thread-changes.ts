import ui from "@opencode/ui";
import { TEXT_HINT } from "./constants";
import { renderEmptyState } from "./format";
import type { ProjectsApp, ThreadRecord } from "./types";

export function renderChangesEmptyState(
  view: View,
  app: ProjectsApp,
  opts: { icon: IconName; title: string; body: string },
): UiNode {
  return ui.col({ w: "full", grow: 1, shrink: true, minH: 0, center: true }, [
    renderEmptyState({
      icon: opts.icon,
      title: opts.title,
      body: opts.body,
      actionLabel: "Volver al chat",
      actionIcon: "speech-bubble",
      onAction: view.Handler(() => app.setThreadSubTab("chat")),
    }),
  ]);
}

export function renderThreadChangesView(
  view: View,
  app: ProjectsApp,
  thread: ThreadRecord,
  sessionMissing: boolean,
): UiNode {
  const { Diff } = app.services;
  if (!thread.sessionID || sessionMissing) {
    return renderChangesEmptyState(view, app, {
      icon: "code-lines",
      title: "Sin cambios todavía",
      body: "Cuando este hilo modifique archivos aparecerán aquí para revisarlos.",
    });
  }

  const doc = app.getOrCreateThreadDiff(thread.sessionID);
  if (!doc) {
    return renderChangesEmptyState(view, app, {
      icon: "code-lines",
      title: "Sin cambios todavía",
      body: "Cuando este hilo modifique archivos aparecerán aquí para revisarlos.",
    });
  }

  const status = doc.Status();
  const files = doc.Files();
  const isLoading = doc.Loading();

  if (isLoading && status === "loading" && files.length === 0) {
    return ui.col(
      { w: "full", grow: 1, shrink: true, minH: 0, center: true, pad: 24, gap: 8 },
      [
        ui.loader({ size: 16 }),
        ui.text("Cargando cambios...", TEXT_HINT),
      ],
    );
  }

  if (status === "error" || status === "offline") {
    return ui.col(
      { w: "full", grow: 1, shrink: true, minH: 0, center: true, pad: 24, gap: 10 },
      [
        ui.icon("circle-exclamation", { size: 18, tone: "warning" }),
        ui.text(doc.Error() ?? "No se pudieron cargar los cambios", {
          size: 12,
          color: "text-weak",
          textAlign: "center",
          wrap: true,
        }),
        ui.button({
          text: "Reintentar",
          icon: "refresh",
          size: "small",
          variant: "outline",
          onPress: view.Handler(() => doc.Retry()),
        }),
      ],
    );
  }

  if (status === "no-vcs") {
    return renderChangesEmptyState(view, app, {
      icon: "branch",
      title: "Este directorio no usa Git",
      body: "Los diffs de código aparecen cuando el hilo trabaja dentro de un repositorio Git.",
    });
  }

  if (files.length === 0) {
    return renderChangesEmptyState(view, app, {
      icon: "code-lines",
      title: "Sin cambios todavía",
      body: "Cuando este hilo modifique archivos aparecerán aquí para revisarlos.",
    });
  }

  return ui.col(
    {
      key: `thread-diff-wrap-${thread.id}-${doc.Version()}`,
      w: "full",
      grow: 1,
      shrink: true,
      minH: 0,
      scrollY: true,
    },
    [
      ui.diffView({
        key: `thread-diff-${thread.id}`,
        diff: doc,
        mode: Diff.Mode(),
        list: true,
        w: "full",
        grow: 1,
        shrink: true,
        minH: 0,
      }),
    ],
  );
}
