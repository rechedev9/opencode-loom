import ui from "@opencode/ui";
import { TEXT_HINT } from "./constants";
import { renderEmptyState } from "./format";
import type { ProjectsApp, ThreadRecord } from "./types";
import { t } from "./i18n.ts";

export function renderChangesEmptyState(
  view: View,
  app: ProjectsApp,
  opts: { icon: IconName; title: string; body: string },
): UiNode {
  const { I18n } = app.services;
  return ui.col({ w: "full", grow: 1, shrink: true, minH: 0, center: true }, [
    renderEmptyState({
      icon: opts.icon,
      title: opts.title,
      body: opts.body,
      actionLabel: t(I18n, "changes.backToChat"),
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
  const { Diff, I18n } = app.services;
  if (!thread.sessionID || sessionMissing) {
    return renderChangesEmptyState(view, app, {
      icon: "code-lines",
      title: t(I18n, "changes.noChangesTitle"),
      body: t(I18n, "changes.noChangesBody"),
    });
  }

  const doc = app.getOrCreateThreadDiff(thread.sessionID);
  if (!doc) {
    return renderChangesEmptyState(view, app, {
      icon: "code-lines",
      title: t(I18n, "changes.noChangesTitle"),
      body: t(I18n, "changes.noChangesBody"),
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
        ui.text(t(I18n, "changes.loadingChanges"), TEXT_HINT),
      ],
    );
  }

  if (status === "error" || status === "offline") {
    return ui.col(
      { w: "full", grow: 1, shrink: true, minH: 0, center: true, pad: 24, gap: 10 },
      [
        ui.icon("circle-exclamation", { size: 18, tone: "warning" }),
        ui.text(doc.Error() ?? t(I18n, "changes.loadFailed"), {
          size: 12,
          color: "text-weak",
          textAlign: "center",
          wrap: true,
        }),
        ui.button({
          text: t(I18n, "changes.retry"),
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
      title: t(I18n, "changes.noGitTitle"),
      body: t(I18n, "changes.noGitBody"),
    });
  }

  if (files.length === 0) {
    return renderChangesEmptyState(view, app, {
      icon: "code-lines",
      title: t(I18n, "changes.noChangesTitle"),
      body: t(I18n, "changes.noChangesBody"),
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
