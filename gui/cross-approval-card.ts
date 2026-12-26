import ui from "@opencode/ui";
import { getArray, getNumber, getString } from "./parsers-common";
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

function approvalTitle(approval: CrossProjectApprovalInfo): string {
  if (approval.kind === "message") return `Mensaje para ${approval.targetProjectName}`;
  if (approval.kind === "read") return `Lectura de ${approval.targetProjectName}`;
  return `Acción en ${approval.targetProjectName}`;
}

function approvalIcon(approval: CrossProjectApprovalInfo): BuiltinIconName {
  if (approval.kind === "message") return "comment";
  if (approval.kind === "read") return "eye";
  return "shield";
}

function manageActionLabel(action: string | undefined): string {
  if (action === "stop") return "detener";
  if (action === "rename") return "renombrar";
  if (action === "resolve") return "resolver";
  if (action === "reopen") return "reabrir";
  return "gestionar";
}

function approvalBody(approval: CrossProjectApprovalInfo): string {
  if (approval.kind === "message") {
    return approval.message ?? "";
  }
  if (approval.kind === "read") {
    return `El coordinador de "${approval.sourceProjectName}" quiere leer el resumen de "${approval.targetProjectName}" (objetivo, instrucciones, memoria, hilos y artefactos).`;
  }
  const threadLabel = approval.threadTitle ?? approval.threadID ?? "hilo";
  const renameSuffix = approval.newTitle ? ` → "${approval.newTitle}"` : "";
  return `El coordinador de "${approval.sourceProjectName}" quiere ${manageActionLabel(approval.action)} el hilo "${threadLabel}"${renameSuffix} en "${approval.targetProjectName}".`;
}

export function renderCrossApprovalCard(
  view: View,
  app: ProjectsApp,
  approval: CrossProjectApprovalInfo,
  sessionId: string,
): UiNode {
  const busy = app.pendingPermissionBusy.has(approval.id);
  const body = approvalBody(approval);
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
        ui.text(approvalTitle(approval), {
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
      ui.text(`De: ${approval.sourceProjectName} · Destino: ${approval.targetProjectName}`, {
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
          text: busy ? "..." : "Permitir una vez",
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
          text: "Permitir siempre",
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
          text: "Denegar",
          icon: "close",
          size: "small",
          variant: "ghost",
          disabled: busy,
          onPress: view.Handler(() =>
            app.handleDecideCrossProjectApproval(approval.id, "deny", sessionId),
          ),
        }),
      ]),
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
