import ui from "@opencode/ui";
import { getArray, getNumber, getString } from "./parsers-common";
import { t, type Translator } from "./i18n.ts";
import type {
  CrossProjectApprovalInfo,
  CrossProjectApprovalKind,
  ProjectsApp,
} from "./types";

function parseApprovalKind(value: string | undefined): CrossProjectApprovalKind | undefined {
  if (value === "message" || value === "read" || value === "manage") return value;
  return undefined;
}

export function parsePendingCrossProjectApprovals(rawProject: unknown): CrossProjectApprovalInfo[] {
  const rawList = getArray(rawProject, "pendingCrossProjectApprovals");
  if (!rawList) return [];
  const approvals: CrossProjectApprovalInfo[] = [];
  for (const item of rawList) {
    const id = getString(item, "id");
    const kind = parseApprovalKind(getString(item, "kind"));
    const sourceProjectID = getString(item, "sourceProjectID");
    const targetProjectID = getString(item, "targetProjectID");
    if (!id || !kind || !sourceProjectID || !targetProjectID) continue;
    const message = getString(item, "message");
    const action = getString(item, "action");
    const threadID = getString(item, "threadID");
    const threadTitle = getString(item, "threadTitle");
    const newTitle = getString(item, "newTitle");
    approvals.push({
      id,
      kind,
      sourceProjectID,
      sourceProjectName: getString(item, "sourceProjectName") ?? sourceProjectID,
      targetProjectID,
      targetProjectName: getString(item, "targetProjectName") ?? targetProjectID,
      ...(message !== undefined ? { message } : {}),
      ...(action !== undefined ? { action } : {}),
      ...(threadID !== undefined ? { threadID } : {}),
      ...(threadTitle !== undefined ? { threadTitle } : {}),
      ...(newTitle !== undefined ? { newTitle } : {}),
      createdAt: getNumber(item, "createdAt") ?? 0,
    });
  }
  return approvals;
}

function approvalTitle(approval: CrossProjectApprovalInfo, translator: Translator): string {
  if (approval.kind === "message") return t(translator, "cross.titleMessage", { name: approval.targetProjectName });
  if (approval.kind === "read") return t(translator, "cross.titleRead", { name: approval.targetProjectName });
  return t(translator, "cross.titleAction", { name: approval.targetProjectName });
}

function approvalIcon(approval: CrossProjectApprovalInfo): BuiltinIconName {
  if (approval.kind === "message") return "comment";
  if (approval.kind === "read") return "eye";
  return "shield";
}

function manageActionLabel(action: string | undefined, translator: Translator): string {
  if (action === "stop") return t(translator, "cross.action.stop");
  if (action === "rename") return t(translator, "cross.action.rename");
  if (action === "resolve") return t(translator, "cross.action.resolve");
  if (action === "reopen") return t(translator, "cross.action.reopen");
  return t(translator, "cross.action.manage");
}

// Describes exactly what "always" persists: one origin, one target and one kind of
// permission. The manage permission covers every manage action, not only this one.
function alwaysScopeHelp(approval: CrossProjectApprovalInfo, translator: Translator): string {
  const scope =
    approval.kind === "message"
      ? t(translator, "cross.scopeMessage")
      : approval.kind === "read"
        ? t(translator, "cross.scopeRead")
        : t(translator, "cross.scopeManage");
  return t(translator, "cross.scopeHelp", { source: approval.sourceProjectName, target: approval.targetProjectName, scope });
}

function approvalBody(approval: CrossProjectApprovalInfo, translator: Translator): string {
  if (approval.kind === "message") {
    return approval.message ?? "";
  }
  if (approval.kind === "read") {
    return t(translator, "cross.readBody", { source: approval.sourceProjectName, target: approval.targetProjectName });
  }
  const threadLabel = approval.threadTitle ?? approval.threadID ?? t(translator, "cross.threadFallback");
  const renameSuffix = approval.newTitle ? ` → "${approval.newTitle}"` : "";
  return t(translator, "cross.manageBody", { source: approval.sourceProjectName, action: manageActionLabel(approval.action, translator), thread: threadLabel, suffix: renameSuffix, target: approval.targetProjectName });
}

export function renderCrossApprovalCard(
  view: View,
  app: ProjectsApp,
  approval: CrossProjectApprovalInfo,
  sessionId: string,
): UiNode {
  const { I18n } = app.services;
  const busy = app.pendingPermissionBusy.has(approval.id);
  const body = approvalBody(approval, I18n);
  return ui.frame(
    {
      key: `cross-approval-${approval.id}`,
      direction: "col",
      w: "full",
      px: 8,
      py: 6,
      gap: 6,
      radius: 6,
      fill: "status-warning-bg",
      border: "border-weak",
      borderWidth: 1,
    },
    [
      ui.row({ w: "full", align: "center", gap: 6 }, [
        ui.icon(approvalIcon(approval), { size: 12, tone: "warning", shrink: false }),
        ui.text(approvalTitle(approval, I18n), {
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
      ui.text(t(I18n, "cross.fromTo", { source: approval.sourceProjectName, target: approval.targetProjectName }), {
        size: 10,
        color: "text-weak",
        noWrap: true,
        truncate: true,
      }),
      ...(body
        ? [
            ui.text(body, {
              size: 11,
              color: "text-base",
              wrap: true,
              maxLines: approval.kind === "message" ? 5 : 3,
            }),
          ]
        : []),
      ui.row({ w: "full", align: "center", gap: 4, wrap: true }, [
        ui.button({
          key: `cross-approval-once-${approval.id}`,
          text: busy ? "..." : t(I18n, "cross.allowOnce"),
          icon: "check",
          size: "small",
          variant: "primary",
          disabled: busy,
          onPress: view.Handler(() =>
            app.handleDecideCrossProjectApproval(approval.id, "once", sessionId),
          ),
        }),
        ui.button({
          key: `cross-approval-always-${approval.id}`,
          text: t(I18n, "cross.allowAlways"),
          icon: "check",
          size: "small",
          variant: "outline",
          disabled: busy,
          onPress: view.Handler(() =>
            app.handleDecideCrossProjectApproval(approval.id, "always", sessionId),
          ),
        }),
        ui.button({
          key: `cross-approval-deny-${approval.id}`,
          text: t(I18n, "cross.deny"),
          icon: "close",
          size: "small",
          variant: "ghost",
          disabled: busy,
          onPress: view.Handler(() =>
            app.handleDecideCrossProjectApproval(approval.id, "deny", sessionId),
          ),
        }),
      ]),
      ui.text(alwaysScopeHelp(approval, I18n), {
        size: 10,
        color: "text-weak",
        wrap: true,
      }),
    ],
  );
}

export function renderPendingCrossApprovals(
  view: View,
  app: ProjectsApp,
  approvals: readonly CrossProjectApprovalInfo[],
  sessionId: string,
): UiNode[] {
  return approvals.map((approval) => renderCrossApprovalCard(view, app, approval, sessionId));
}
