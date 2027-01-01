import ui from "@opencode/ui";
import { LABEL_MUTED } from "./constants";
import { t, type Translator } from "./i18n";
import type {
  FileCollisionWarning,
  PendingFormInfo,
  PendingPermission,
  ProjectSnapshot,
  ProjectsApp,
  ThreadRecord,
  ThreadViewActions,
  TimelineTodo,
} from "./types";

export function renderCollisionsBanner(
  view: View,
  app: ProjectsApp,
  snap: ProjectSnapshot,
  thread: ThreadRecord,
  callbacks?: ThreadViewActions,
 ): UiNode {
  const { I18n } = app.services;
  const collisions: FileCollisionWarning[] = thread.collisions ?? [];
  const primary = collisions[0];
  const rivalThread = primary
    ? snap.threads.find((item) => item.id === primary.otherThreadID)
    : undefined;
  const resolveCollision = callbacks?.onResolveCollision ?? app.onResolveCollision;

  return ui.frame(
    {
      key: `collisions-${thread.id}`,
      direction: "col",
      w: "full",
      px: 10,
      py: 7,
      gap: 5,
      radius: 6,
      fill: "status-warning-bg",
      border: "border-weak",
      borderWidth: 1,
    },
    [
      ui.row({ align: "center", gap: 6 }, [
        ui.icon("warning", { size: 12, tone: "warning", shrink: false }),
        ui.text(
          collisions.length === 1
            ? t(I18n, "cards.collisionOne")
            : t(I18n, "cards.collisionMany", { count: collisions.length }),
          {
            size: 11,
            weight: "semibold",
            color: "status-warning",
          },
        ),
      ]),
      ...collisions.map((col, idx) =>
        ui.row(
          {
            key: `collision-${thread.id}-${idx}-${col.otherThreadID}`,
            w: "full",
            align: "center",
            justify: "between",
            gap: 6,
          },
          [
            ui.text(col.filePath, {
              size: 11,
              color: "text-strong",
              mono: true,
              noWrap: true,
              truncate: true,
              grow: 1,
              shrink: true,
              minW: 0,
            }),
            ui.text(`↔ ${col.otherThreadTitle}`, {
              size: 11,
              color: "status-danger",
              noWrap: true,
              truncate: true,
              maxW: 160,
              shrink: false,
            }),
          ],
        ),
      ),
      ...(primary
        ? [
            ui.row({ w: "full", align: "center", gap: 4, pt: 2, wrap: true }, [
              ui.button({
                text: t(I18n, "cards.waitSibling"),
                icon: "clock",
                size: "small",
                variant: "outline",
                onPress: view.Handler(() => {
                  if (resolveCollision) {
                    resolveCollision(thread.id, "wait", primary.otherThreadID);
                  }
                }),
              }),
              ui.button({
                text: t(I18n, "cards.isolateWorktree"),
                icon: "branch",
                size: "small",
                variant: "outline",
                onPress: view.Handler(() => {
                  if (resolveCollision) {
                    resolveCollision(thread.id, "isolate", primary.otherThreadID);
                  }
                }),
              }),
              ui.button({
                text: t(I18n, "cards.openRival"),
                icon: "square-arrow-top-right",
                size: "small",
                variant: "ghost",
                disabled: !rivalThread,
                help: rivalThread
                  ? t(I18n, "cards.openRivalTitle", { title: rivalThread.title })
                  : t(I18n, "cards.rivalGone"),
                onPress: view.Handler(() => {
                  if (rivalThread) {
                    app.openThreadInPanel(rivalThread);
                  }
                }),
              }),
              ui.button({
                text: t(I18n, "cards.ignore"),
                size: "small",
                variant: "ghost-muted",
                onPress: view.Handler(() => {
                  if (resolveCollision) {
                    resolveCollision(thread.id, "dismiss", primary.otherThreadID);
                  }
                }),
              }),
            ]),
          ]
        : []),
    ],
  );
}

export function renderPermissionCard(
  view: View,
  app: ProjectsApp,
  threadID: string,
  perm: PendingPermission,
  sessionId: string,
  compact: boolean,
 ): UiNode {
  const { I18n } = app.services;
  const busy = app.pendingPermissionBusy.has(perm.requestID);
  return ui.frame(
    {
      key: `perm-${threadID}-${perm.requestID}`,
      direction: "col",
      w: "full",
      px: compact ? 8 : 10,
      py: compact ? 6 : 8,
      gap: 6,
      radius: 6,
      fill: "status-warning-bg",
      border: "border-weak",
      borderWidth: 1,
    },
    [
      ui.row({ w: "full", align: "center", gap: 6 }, [
        ui.icon("shield", { size: 12, tone: "warning" }),
        ui.text(perm.title, {
          size: 11,
          weight: "semibold",
          color: "text-strong",
          noWrap: true,
          truncate: true,
          grow: 1,
          shrink: true,
          minW: 0,
        }),
      ]),
      ...(perm.detail
        ? [
            ui.text(perm.detail, {
              size: 11,
              color: "text-base",
              mono: true,
              maxLines: compact ? 2 : 4,
            }),
          ]
        : []),
      ui.row({ w: "full", align: "center", gap: 6 }, [
        ui.button({
          text: busy ? t(I18n, "cards.approving") : t(I18n, "cards.approve"),
          icon: "check",
          size: "small",
          variant: "primary",
          disabled: busy,
          loading: busy,
          onPress: view.Handler(() =>
            app.handleReplyPermission(threadID, perm.requestID, "once", sessionId),
          ),
        }),
        ui.button({
          text: busy ? t(I18n, "cards.denying") : t(I18n, "cards.deny"),
          icon: "close",
          size: "small",
          variant: "ghost",
          disabled: busy,
          loading: busy,
          onPress: view.Handler(() =>
            app.handleReplyPermission(threadID, perm.requestID, "reject", sessionId),
          ),
        }),
      ]),
    ],
  );
}

const FORM_OPTION_LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";

export function renderFormCard(
  view: View,
  app: ProjectsApp,
  threadID: string,
  form: PendingFormInfo,
  sessionId: string,
  compact: boolean,
  callbacks?: ThreadViewActions,
 ): UiNode {
  const { I18n } = app.services;
  const onReplyForm = callbacks?.onReplyForm ?? app.onReplyForm;
  const options = form.options ?? [];
  const fieldKey = form.fieldKey ?? "answer";

  const sendOption = (optionValue: string): void => {
    const answer: Record<string, unknown> = { [fieldKey]: optionValue };
    if (onReplyForm) {
      onReplyForm(threadID, form.formID, answer, sessionId);
    } else {
      app.services.Toast.Show({ title: t(I18n, "cards.replySendFailed"), variant: "error" });
    }
  };

  return ui.frame(
    {
      key: `form-${threadID}-${form.formID}`,
      direction: "col",
      w: "full",
      px: compact ? 8 : 10,
      py: compact ? 6 : 8,
      gap: 6,
      radius: 6,
      fill: "status-warning-bg",
      border: "border-weak",
      borderWidth: 1,
    },
    [
      ui.row({ w: "full", align: "center", gap: 6 }, [
        ui.icon("comment", { size: 12, tone: "warning", shrink: false }),
        ui.text(form.title, {
          size: 11,
          weight: "semibold",
          color: "text-strong",
          noWrap: true,
          truncate: true,
          grow: 1,
          shrink: true,
          minW: 0,
        }),
      ]),
      ...(form.question && form.question !== form.title
        ? [
            ui.text(form.question, {
              size: 11,
              color: "text-base",
              wrap: true,
              maxLines: compact ? 2 : 4,
            }),
          ]
        : []),
      ...(options.length > 0
        ? [
            ui.row({ w: "full", align: "center", gap: 5, wrap: true }, [
              ...options.map((option, idx) => {
                const letter =
                  idx < FORM_OPTION_LETTERS.length
                    ? FORM_OPTION_LETTERS.charAt(idx)
                    : String(idx + 1);
                return ui.button({
                  key: `form-opt-${threadID}-${form.formID}-${idx}`,
                  text: `[${letter}] ${option}`,
                  size: "small",
                  variant: idx === 0 ? "primary" : "outline",
                  onPress: view.Handler(() => sendOption(option)),
                });
              }),
            ]),
          ]
        : []),
    ],
  );
}

export function renderChecklistCard(todos: TimelineTodo[], translator?: Translator): UiNode {
  const I18n = translator;
  const completedCount = todos.filter((item) => item.status === "completed").length;
  const totalCount = todos.length;
  return ui.frame(
    {
      key: "thread-checklist-card",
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
      ui.row({ w: "full", align: "center", justify: "between", gap: 6 }, [
        ui.row({ align: "center", gap: 5 }, [
          ui.icon("checklist", { size: 12, color: "icon-weak" }),
          ui.text(I18n ? t(I18n, "cards.steps") : "Pasos", LABEL_MUTED),
        ]),
        ui.text(`${completedCount}/${totalCount}`, {
          size: 11,
          color: "text-faint",
          tabular: true,
          noWrap: true,
        }),
      ]),
      ui.progressBar({
        key: "thread-checklist-progress",
        w: "full",
        value: completedCount,
        max: Math.max(1, totalCount),
        tone: "success",
        height: 4,
      }),
      ui.col({ w: "full", gap: 5 }, [
        ...todos.map((item) => {
          const indicator =
            item.status === "completed"
              ? ui.icon("circle-check", { size: 13, tone: "success" })
              : item.status === "in_progress"
                ? ui.loader({ size: 12 })
                : item.status === "cancelled"
                  ? ui.icon("circle-x", { size: 13, color: "icon-weaker" })
                  : ui.box({
                      w: 11,
                      h: 11,
                      mt: 2,
                      radius: 6,
                      border: "icon-weaker",
                      borderWidth: 1,
                      shrink: false,
                    });

          return ui.row({ key: item.id, w: "full", align: "start", gap: 7 }, [
            ui.box({ pt: 1, shrink: false }, [indicator]),
            ui.text(item.content, {
              size: 12,
              weight: item.status === "in_progress" ? "medium" : "regular",
              color:
                item.status === "in_progress"
                  ? "text-strong"
                  : item.status === "cancelled"
                    ? "text-weaker"
                    : "text-weak",
              wrap: true,
              grow: 1,
              shrink: true,
              minW: 0,
            }),
          ]);
        }),
      ]),
    ],
  );
}
