import type { Plugin } from "@opencode/plugin";
import { redactSensitiveText, type CrossProjectLoopGuard } from "./security.ts";
import { makeId } from "./server-helpers.ts";
import type { ProjectStore } from "./store.ts";
import type {
  CrossProjectApproval,
  CrossProjectApprovalKind,
  CrossProjectManageAction,
  ProjectRecord,
  ThreadRecord,
} from "./types.ts";

export type CrossProjectDecision = "once" | "always" | "deny";

export interface CrossProjectThreadSummary {
  readonly id: string;
  readonly title: string;
  readonly status: string;
  readonly subtitle: string;
  readonly prUrl?: string;
  readonly prNumber?: number;
  readonly branch?: string;
}

export interface CrossProjectMemorySummary {
  readonly key: string;
  readonly content: string;
}

export interface CrossProjectArtifactSummary {
  readonly id: string;
  readonly title: string;
  readonly path: string;
  readonly summary: string;
}

export interface CrossProjectReadSummary {
  readonly projectID: string;
  readonly name: string;
  readonly goal: string;
  readonly instructions: string;
  readonly memory: readonly CrossProjectMemorySummary[];
  readonly threads: readonly CrossProjectThreadSummary[];
  readonly artifacts: readonly CrossProjectArtifactSummary[];
}

export interface CrossProjectManageResult {
  readonly action: CrossProjectManageAction;
  readonly thread: CrossProjectThreadSummary;
  readonly interrupted?: boolean;
}

export interface CrossProjectPendingOutcome {
  readonly status: "pending";
  readonly approvalID: string;
  readonly content: string;
}

export interface CrossProjectSentOutcome {
  readonly status: "sent";
  readonly content: string;
}

export interface CrossProjectRejectedOutcome {
  readonly status: "rejected";
  readonly content: string;
}

export type CrossProjectRequestOutcome =
  | CrossProjectPendingOutcome
  | CrossProjectSentOutcome
  | CrossProjectRejectedOutcome;

export interface CrossProjectDecisionResult {
  readonly resolved: boolean;
  readonly decision: CrossProjectDecision;
  readonly kind?: CrossProjectApprovalKind;
  readonly delivered?: boolean;
  readonly reason?: string;
}

export interface CrossProjectServiceDeps {
  readonly store: ProjectStore;
  readonly nowMs: () => number;
  readonly loopGuard: CrossProjectLoopGuard;
  readonly session: Pick<Plugin.Context["session"], "synthetic"> &
    Partial<Pick<Plugin.Context["session"], "interrupt">>;
  readonly syncCoordinatorContext: (projectID: string) => Promise<void>;
  readonly emitChange: (
    projectID: string,
    reason: string,
    threadID?: string,
    threadPatch?: ThreadRecord | Record<string, unknown>,
  ) => Promise<void>;
  readonly clearCollisionsWithThread: (
    projectID: string,
    finishedThreadIDs: readonly string[],
  ) => Promise<void>;
  readonly drainProjectQueue: (projectID: string) => Promise<ThreadRecord[]>;
}

export interface CrossProjectService {
  requestMessage(input: {
    readonly source: ProjectRecord;
    readonly target: ProjectRecord;
    readonly message: string;
    readonly fromSessionID: string;
  }): Promise<CrossProjectRequestOutcome>;
  requestRead(input: {
    readonly source: ProjectRecord;
    readonly target: ProjectRecord;
  }): Promise<CrossProjectRequestOutcome>;
  requestManage(input: {
    readonly source: ProjectRecord;
    readonly target: ProjectRecord;
    readonly threadID: string;
    readonly action: CrossProjectManageAction;
    readonly title?: string;
  }): Promise<CrossProjectRequestOutcome>;
  decideApproval(
    approvalID: string,
    decision: CrossProjectDecision,
  ): Promise<CrossProjectDecisionResult>;
  readSummary(project: ProjectRecord): Promise<CrossProjectReadSummary>;
}

interface ApprovalDetails {
  readonly message?: string;
  readonly action?: CrossProjectManageAction;
  readonly threadID?: string;
  readonly threadTitle?: string;
  readonly newTitle?: string;
  readonly sourceSessionID?: string;
}

interface DeliveryResult {
  readonly delivered: boolean;
  readonly reason?: string;
}

const MAX_PENDING_APPROVALS = 50;

export function parseCrossProjectDecision(value: string | undefined): CrossProjectDecision | undefined {
  switch (value?.trim()) {
    case "once":
      return "once";
    case "always":
      return "always";
    case "deny":
      return "deny";
    default:
      return undefined;
  }
}

export function parseCrossProjectManageAction(
  value: string | undefined,
): CrossProjectManageAction | undefined {
  switch (value?.trim()) {
    case "stop":
      return "stop";
    case "rename":
      return "rename";
    case "resolve":
      return "resolve";
    case "reopen":
      return "reopen";
    default:
      return undefined;
  }
}

export function isCrossProjectPairAllowed(source: ProjectRecord, target: ProjectRecord): boolean {
  const sourceList = source.crossProjectAllowList ?? [];
  const targetList = target.crossProjectAllowList ?? [];
  return sourceList.includes(target.id) || targetList.includes(source.id);
}

export function findProjectByReference(
  projects: readonly ProjectRecord[],
  reference: string,
): ProjectRecord | undefined {
  const trimmed = reference.trim();
  if (!trimmed) return undefined;
  const lower = trimmed.toLowerCase();
  return (
    projects.find((item) => item.id === trimmed) ??
    projects.find((item) => item.name.trim().toLowerCase() === lower)
  );
}

function redact(value: string): string {
  return redactSensitiveText(value);
}

function toThreadSummary(thread: ThreadRecord): CrossProjectThreadSummary {
  return {
    id: thread.id,
    title: redact(thread.title),
    status: thread.status,
    subtitle: redact(thread.subtitle),
    ...(thread.prUrl ? { prUrl: redact(thread.prUrl) } : {}),
    ...(thread.prNumber !== undefined ? { prNumber: thread.prNumber } : {}),
    ...(thread.branch ? { branch: redact(thread.branch) } : {}),
  };
}

export function buildCrossProjectReadSummary(
  project: ProjectRecord,
  threads: readonly ThreadRecord[],
): CrossProjectReadSummary {
  return {
    projectID: project.id,
    name: redact(project.name),
    goal: redact(project.goal),
    instructions: redact(project.instructions),
    memory: project.memory.map((entry) => ({
      key: redact(entry.key),
      content: redact(entry.content),
    })),
    threads: threads.map(toThreadSummary),
    artifacts: project.artifacts.map((artifact) => ({
      id: artifact.id,
      title: redact(artifact.title),
      path: redact(artifact.path),
      summary: redact(artifact.summary),
    })),
  };
}

function approvalMatchesDetails(
  existing: CrossProjectApproval,
  kind: CrossProjectApprovalKind,
  targetProjectID: string,
  details: ApprovalDetails,
): boolean {
  return (
    existing.kind === kind &&
    existing.targetProjectID === targetProjectID &&
    (existing.message ?? "") === (details.message ?? "") &&
    (existing.action ?? "") === (details.action ?? "") &&
    (existing.threadID ?? "") === (details.threadID ?? "") &&
    (existing.newTitle ?? "") === (details.newTitle ?? "")
  );
}

function pendingApprovalContent(approval: CrossProjectApproval): string {
  if (approval.kind === "message") {
    return `Cross-project message to "${approval.targetProjectName}" awaits user approval (solicitud pendiente de aprobación del usuario; ID: ${approval.id}). The message has not been sent yet.`;
  }
  if (approval.kind === "read") {
    return `Cross-project read of "${approval.targetProjectName}" awaits user approval (solicitud pendiente de aprobación del usuario; ID: ${approval.id}).`;
  }
  const threadLabel = approval.threadTitle ?? approval.threadID ?? "thread";
  return `Cross-project action "${approval.action ?? "manage"}" on thread "${threadLabel}" in "${approval.targetProjectName}" awaits user approval (solicitud pendiente de aprobación del usuario; ID: ${approval.id}).`;
}

function describeApproval(approval: CrossProjectApproval): string {
  if (approval.kind === "message") {
    return `el mensaje a "${approval.targetProjectName}"`;
  }
  if (approval.kind === "read") {
    return `la lectura de "${approval.targetProjectName}"`;
  }
  const threadLabel = approval.threadTitle ?? approval.threadID ?? "hilo";
  return `la acción "${approval.action ?? "manage"}" sobre el hilo "${threadLabel}" en "${approval.targetProjectName}"`;
}

export function createCrossProjectService(deps: CrossProjectServiceDeps): CrossProjectService {
  const { store, nowMs, loopGuard, session } = deps;

  async function enqueueApproval(
    source: ProjectRecord,
    target: ProjectRecord,
    kind: CrossProjectApprovalKind,
    details: ApprovalDetails,
    now: number,
  ): Promise<CrossProjectApproval> {
    const captured: CrossProjectApproval[] = [];
    await store.mutateProject(source.id, (current) => {
      const pending = current.pendingCrossProjectApprovals ?? [];
      const existing = pending.find((item) =>
        approvalMatchesDetails(item, kind, target.id, details),
      );
      if (existing) {
        captured.push(existing);
        return undefined;
      }
      const created: CrossProjectApproval = {
        id: makeId("xreq"),
        kind,
        sourceProjectID: current.id,
        sourceProjectName: redact(current.name),
        targetProjectID: target.id,
        targetProjectName: redact(target.name),
        ...(details.message !== undefined ? { message: details.message } : {}),
        ...(details.action !== undefined ? { action: details.action } : {}),
        ...(details.threadID !== undefined ? { threadID: details.threadID } : {}),
        ...(details.threadTitle !== undefined ? { threadTitle: details.threadTitle } : {}),
        ...(details.newTitle !== undefined ? { newTitle: details.newTitle } : {}),
        ...(details.sourceSessionID !== undefined
          ? { sourceSessionID: details.sourceSessionID }
          : {}),
        createdAt: now,
      };
      captured.push(created);
      return {
        ...current,
        pendingCrossProjectApprovals: [...pending, created].slice(-MAX_PENDING_APPROVALS),
        updatedAt: now,
      };
    });
    const first = captured[0];
    if (captured.length > 0 && first) return first;
    return {
      id: makeId("xreq"),
      kind,
      sourceProjectID: source.id,
      sourceProjectName: redact(source.name),
      targetProjectID: target.id,
      targetProjectName: redact(target.name),
      ...details,
      createdAt: now,
    };
  }

  async function removeApproval(
    projectID: string,
    approvalID: string,
    now: number,
  ): Promise<boolean> {
    const updated = await store.mutateProject(projectID, (current) => {
      const pending = current.pendingCrossProjectApprovals ?? [];
      if (!pending.some((item) => item.id === approvalID)) return undefined;
      const remaining = pending.filter((item) => item.id !== approvalID);
      return {
        ...current,
        pendingCrossProjectApprovals: remaining.length > 0 ? remaining : undefined,
        updatedAt: now,
      };
    });
    return updated !== undefined;
  }

  async function addPairToAllowLists(sourceID: string, targetID: string, now: number): Promise<void> {
    await store.mutateProject(sourceID, (current) => {
      const list = current.crossProjectAllowList ?? [];
      if (list.includes(targetID)) return undefined;
      return { ...current, crossProjectAllowList: [...list, targetID], updatedAt: now };
    });
    await store.mutateProject(targetID, (current) => {
      const list = current.crossProjectAllowList ?? [];
      if (list.includes(sourceID)) return undefined;
      return { ...current, crossProjectAllowList: [...list, sourceID], updatedAt: now };
    });
  }

  async function enableExternalAccess(projectID: string, now: number): Promise<void> {
    await store.mutateProject(projectID, (current) => {
      if (current.allowExternalAccess === true) return undefined;
      return { ...current, allowExternalAccess: true, updatedAt: now };
    });
  }

  async function sendFeedback(
    recipient: ProjectRecord,
    description: string,
    text: string,
    kind: string,
    metadata: Record<string, string>,
    options?: { readonly redactText?: boolean },
  ): Promise<boolean> {
    const safeText = options?.redactText === false ? text : redact(text);
    try {
      await session.synthetic({
        sessionID: recipient.coordinatorSessionID,
        description: redact(description),
        text: safeText,
        metadata: { source: "opencode-projects", kind, ...metadata },
        delivery: "queue",
        resume: true,
      });
      return true;
    } catch {
      return false;
    }
  }

  async function deliverMessageNow(
    source: ProjectRecord,
    target: ProjectRecord,
    message: string,
    fromSessionID: string,
  ): Promise<DeliveryResult> {
    const now = nowMs();
    const loopCheck = loopGuard.checkAndRecord(source.id, target.id, now);
    if (!loopCheck.allowed) {
      return { delivered: false, reason: loopCheck.reason };
    }
    const safeSourceName = redact(source.name);
    const safeMessage = redact(message);
    try {
      await session.synthetic({
        sessionID: target.coordinatorSessionID,
        description: `⇄ Mensaje desde ${safeSourceName}`,
        text: [
          `⇄ Cross-project message from "${safeSourceName}" (${source.id}):`,
          "",
          safeMessage,
        ].join("\n"),
        metadata: {
          source: "opencode-projects",
          kind: "cross_project_message",
          fromProjectID: source.id,
          fromProjectName: safeSourceName,
          toProjectID: target.id,
          fromSessionID,
        },
        delivery: "queue",
        resume: true,
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return { delivered: false, reason };
    }
    await store.mutateProject(target.id, (current) => ({ ...current, updatedAt: now }));
    await deps.syncCoordinatorContext(target.id);
    await deps.syncCoordinatorContext(source.id);
    await deps.emitChange(target.id, "cross_project_message");
    return { delivered: true };
  }

  async function readSummary(project: ProjectRecord): Promise<CrossProjectReadSummary> {
    const threads = await store.listThreads(project.id);
    return buildCrossProjectReadSummary(project, threads);
  }

  async function applyManage(
    target: ProjectRecord,
    threadID: string,
    action: CrossProjectManageAction,
    newTitle: string | undefined,
  ): Promise<CrossProjectManageResult | undefined> {
    const thread = await store.getThread(threadID);
    if (!thread || thread.projectID !== target.id) return undefined;
    const now = nowMs();

    if (action === "stop") {
      let interrupted = false;
      if (thread.sessionID && session.interrupt) {
        try {
          const res = await session.interrupt({ sessionID: thread.sessionID, resume: false });
          interrupted = res.interrupted;
        } catch {
          // Session may be unavailable; still mark the thread idle.
        }
      }
      const updated = await store.mutateThread(threadID, (current) => ({
        ...current,
        status: "idle",
        subtitle: "Detenido",
        waitingReason: undefined,
        snoozedUntil: undefined,
        snoozeNote: undefined,
        rateLimitedUntil: undefined,
        updatedAt: now,
      }));
      if (!updated) return undefined;
      await deps.clearCollisionsWithThread(target.id, [updated.id]);
      await deps.syncCoordinatorContext(target.id);
      await deps.emitChange(target.id, "thread_stopped", updated.id, updated);
      await deps.drainProjectQueue(target.id);
      return { action, thread: toThreadSummary(updated), interrupted };
    }

    if (action === "rename") {
      const title = newTitle?.trim();
      if (!title) return undefined;
      const updated = await store.mutateThread(threadID, (current) => ({
        ...current,
        title: redact(title),
        updatedAt: now,
      }));
      if (!updated) return undefined;
      await deps.syncCoordinatorContext(target.id);
      await deps.emitChange(target.id, "thread_renamed", updated.id, updated);
      return { action, thread: toThreadSummary(updated) };
    }

    if (action === "resolve") {
      const updated = await store.mutateThread(threadID, (current) => ({
        ...current,
        status: "resolved",
        subtitle: "Resuelto",
        waitingReason: undefined,
        snoozedUntil: undefined,
        snoozeNote: undefined,
        rateLimitedUntil: undefined,
        updatedAt: now,
      }));
      if (!updated) return undefined;
      await deps.clearCollisionsWithThread(target.id, [updated.id]);
      await deps.syncCoordinatorContext(target.id);
      await deps.emitChange(target.id, "thread_status_changed", updated.id, updated);
      await deps.drainProjectQueue(target.id);
      return { action, thread: toThreadSummary(updated) };
    }

    const updated = await store.mutateThread(threadID, (current) => ({
      ...current,
      status: "idle",
      subtitle: "Reabierto",
      waitingReason: undefined,
      updatedAt: now,
    }));
    if (!updated) return undefined;
    await deps.syncCoordinatorContext(target.id);
    await deps.emitChange(target.id, "thread_status_changed", updated.id, updated);
    return { action, thread: toThreadSummary(updated) };
  }

  async function decideApproval(
    rawApprovalID: string,
    decision: CrossProjectDecision,
  ): Promise<CrossProjectDecisionResult> {
    const approvalID = rawApprovalID.trim();
    if (!approvalID) {
      return { resolved: false, decision, reason: "invalid_approval_id" };
    }
    const now = nowMs();
    const projects = await store.listProjects();
    let ownerID: string | undefined;
    let approval: CrossProjectApproval | undefined;
    for (const project of projects) {
      const found = (project.pendingCrossProjectApprovals ?? []).find(
        (item) => item.id === approvalID,
      );
      if (found) {
        ownerID = project.id;
        approval = found;
        break;
      }
    }
    if (!ownerID || !approval) {
      return { resolved: false, decision, reason: "not_found" };
    }
    const currentApproval = approval;
    const removed = await removeApproval(ownerID, currentApproval.id, now);
    if (!removed) {
      return { resolved: false, decision, kind: currentApproval.kind, reason: "not_found" };
    }
    const source = await store.getProject(currentApproval.sourceProjectID);
    const target = await store.getProject(currentApproval.targetProjectID);
    if (!source || !target) {
      await deps.emitChange(ownerID, "cross_project_approval_resolved");
      return { resolved: false, decision, kind: currentApproval.kind, reason: "missing_project" };
    }

    if (decision === "deny") {
      await sendFeedback(
        source,
        "⇄ Solicitud denegada",
        `El usuario denegó ${describeApproval(currentApproval)}.`,
        "cross_project_approval_denied",
        {
          fromProjectID: target.id,
          toProjectID: source.id,
          approvalID: currentApproval.id,
        },
      );
      await deps.emitChange(source.id, "cross_project_approval_resolved");
      return {
        resolved: true,
        decision,
        kind: currentApproval.kind,
        delivered: false,
        reason: "denied",
      };
    }

    if (decision === "always") {
      if (currentApproval.kind === "message") {
        await addPairToAllowLists(source.id, target.id, now);
      } else {
        await enableExternalAccess(target.id, now);
      }
    }

    if (currentApproval.kind === "message") {
      if (
        source.allowCrossProjectMessaging === false ||
        target.allowCrossProjectMessaging === false
      ) {
        await sendFeedback(
          source,
          "⇄ Mensaje no enviado",
          `No se pudo entregar el mensaje a "${target.name}": los mensajes entre proyectos están desactivados.`,
          "cross_project_message_blocked",
          {
            fromProjectID: target.id,
            toProjectID: source.id,
            approvalID: currentApproval.id,
          },
        );
        await deps.emitChange(source.id, "cross_project_approval_resolved");
        return {
          resolved: true,
          decision,
          kind: currentApproval.kind,
          delivered: false,
          reason: "messaging_disabled",
        };
      }
      const storedMessage = currentApproval.message?.trim();
      if (!storedMessage) {
        await deps.emitChange(source.id, "cross_project_approval_resolved");
        return {
          resolved: true,
          decision,
          kind: currentApproval.kind,
          delivered: false,
          reason: "missing_message",
        };
      }
      const result = await deliverMessageNow(
        source,
        target,
        redact(storedMessage),
        currentApproval.sourceSessionID ?? source.coordinatorSessionID,
      );
      if (!result.delivered) {
        await sendFeedback(
          source,
          "⇄ Mensaje no enviado",
          `No se pudo entregar el mensaje a "${target.name}": ${result.reason ?? "error desconocido"}.`,
          "cross_project_message_blocked",
          {
            fromProjectID: target.id,
            toProjectID: source.id,
            approvalID: currentApproval.id,
          },
        );
      }
      await deps.emitChange(source.id, "cross_project_approval_resolved");
      return {
        resolved: true,
        decision,
        kind: currentApproval.kind,
        delivered: result.delivered,
        ...(result.delivered ? {} : { reason: result.reason ?? "not_delivered" }),
      };
    }

    if (currentApproval.kind === "read") {
      const summary = await readSummary(target);
      const delivered = await sendFeedback(
        source,
        `⇄ Resultado de lectura de ${target.name}`,
        JSON.stringify(summary, null, 2),
        "cross_project_read_result",
        {
          fromProjectID: target.id,
          toProjectID: source.id,
          approvalID: currentApproval.id,
        },
        { redactText: false },
      );
      await deps.emitChange(source.id, "cross_project_approval_resolved");
      await deps.emitChange(target.id, "cross_project_external_access");
      return { resolved: true, decision, kind: currentApproval.kind, delivered };
    }

    const action = currentApproval.action;
    const threadID = currentApproval.threadID;
    if (!action || !threadID) {
      await deps.emitChange(source.id, "cross_project_approval_resolved");
      return {
        resolved: true,
        decision,
        kind: currentApproval.kind,
        delivered: false,
        reason: "invalid_manage_request",
      };
    }
    if (decision === "always") {
      await deps.emitChange(target.id, "cross_project_external_access");
    }
    const managed = await applyManage(target, threadID, action, currentApproval.newTitle);
    if (!managed) {
      await sendFeedback(
        source,
        "⇄ Acción externa no aplicada",
        `No se pudo aplicar la acción "${action}" al hilo "${threadID}" en "${target.name}": el hilo no existe.`,
        "cross_project_manage_blocked",
        {
          fromProjectID: target.id,
          toProjectID: source.id,
          action,
          threadID,
          approvalID: currentApproval.id,
        },
      );
      await deps.emitChange(source.id, "cross_project_approval_resolved");
      return {
        resolved: true,
        decision,
        kind: currentApproval.kind,
        delivered: false,
        reason: "thread_not_found",
      };
    }
    const delivered = await sendFeedback(
      source,
      `⇄ Acción externa aplicada en ${target.name}`,
      JSON.stringify(managed, null, 2),
      "cross_project_manage_result",
      {
        fromProjectID: target.id,
        toProjectID: source.id,
        action,
        threadID,
        approvalID: currentApproval.id,
      },
      { redactText: false },
    );
    await deps.emitChange(source.id, "cross_project_approval_resolved");
    return { resolved: true, decision, kind: currentApproval.kind, delivered };
  }

  async function requestMessage(input: {
    readonly source: ProjectRecord;
    readonly target: ProjectRecord;
    readonly message: string;
    readonly fromSessionID: string;
  }): Promise<CrossProjectRequestOutcome> {
    const { source, target } = input;
    const message = redact(input.message.trim());
    if (!message) return { status: "rejected", content: "message is required." };
    if (isCrossProjectPairAllowed(source, target)) {
      const result = await deliverMessageNow(source, target, message, input.fromSessionID);
      if (result.delivered) {
        return {
          status: "sent",
          content: `Sent cross-project message from "${redact(source.name)}" to "${redact(target.name)}" (${target.id}).`,
        };
      }
      return {
        status: "rejected",
        content: `Cross-project message blocked: ${result.reason ?? "unknown error"}`,
      };
    }
    const approval = await enqueueApproval(
      source,
      target,
      "message",
      { message, sourceSessionID: input.fromSessionID },
      nowMs(),
    );
    await deps.emitChange(source.id, "cross_project_approval_requested");
    return { status: "pending", approvalID: approval.id, content: pendingApprovalContent(approval) };
  }

  async function requestRead(input: {
    readonly source: ProjectRecord;
    readonly target: ProjectRecord;
  }): Promise<CrossProjectRequestOutcome> {
    const { source, target } = input;
    if (target.allowExternalAccess === true) {
      const summary = await readSummary(target);
      return { status: "sent", content: JSON.stringify(summary, null, 2) };
    }
    const approval = await enqueueApproval(source, target, "read", {}, nowMs());
    await deps.emitChange(source.id, "cross_project_approval_requested");
    return { status: "pending", approvalID: approval.id, content: pendingApprovalContent(approval) };
  }

  async function requestManage(input: {
    readonly source: ProjectRecord;
    readonly target: ProjectRecord;
    readonly threadID: string;
    readonly action: CrossProjectManageAction;
    readonly title?: string;
  }): Promise<CrossProjectRequestOutcome> {
    const { source, target } = input;
    const newTitle = input.title !== undefined ? redact(input.title.trim()) : undefined;
    if (input.action === "rename" && !newTitle) {
      return { status: "rejected", content: "title is required for rename action." };
    }
    const threads = await store.listThreads(target.id);
    const thread = threads.find((item) => item.id === input.threadID);
    if (!thread) {
      return {
        status: "rejected",
        content: `Thread ${input.threadID} not found in project "${redact(target.name)}".`,
      };
    }
    if (target.allowExternalAccess === true) {
      const managed = await applyManage(target, thread.id, input.action, newTitle);
      if (!managed) {
        return {
          status: "rejected",
          content: `Thread ${input.threadID} not found in project "${redact(target.name)}".`,
        };
      }
      return { status: "sent", content: JSON.stringify(managed, null, 2) };
    }
    const approval = await enqueueApproval(
      source,
      target,
      "manage",
      {
        action: input.action,
        threadID: thread.id,
        threadTitle: redact(thread.title),
        ...(newTitle !== undefined ? { newTitle } : {}),
      },
      nowMs(),
    );
    await deps.emitChange(source.id, "cross_project_approval_requested");
    return { status: "pending", approvalID: approval.id, content: pendingApprovalContent(approval) };
  }

  return { requestMessage, requestRead, requestManage, decideApproval, readSummary };
}
