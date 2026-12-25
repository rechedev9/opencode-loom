import crypto from "node:crypto";
import type { Plugin } from "@opencode/plugin";
import { nextEscalationTier } from "./queue.ts";
import {
  createGitWorktree,
  formatModelRef as formatModelRefBase,
  parseModelRef as parseModelRefBase,
  prop,
  readNumber,
  readString,
  slugify,
} from "./server-helpers.ts";
import type {
  ModelSelection,
  ModelTier,
  ProjectAutomationInfo,
  ProjectRecord,
  ThreadRecord,
} from "./types.ts";

export type ModelRef = { providerID: string; id: string; variant?: string };
export type HostAutomationInfo = Awaited<ReturnType<Plugin.Context["experimental"]["automation"]["list"]>>[number];

const RATE_LIMIT_MESSAGE_PATTERN = /rate[\s_-]*limit|too many requests|quota|\b429\b/i;

export function threadLocation(
  thread: Pick<ThreadRecord, "directory" | "worktreeDirectory">,
): { readonly location: { readonly directory: string } } {
  return { location: { directory: thread.worktreeDirectory ?? thread.directory } };
}

export function projectLocation(
  project: Pick<ProjectRecord, "directory">,
): { readonly location: { readonly directory: string } } {
  return { location: { directory: project.directory } };
}

export interface NotifyCoordinatorOptions {
  readonly deduplicate?: boolean;
  readonly otherThreadID?: string;
}

export function normalizeParsedModelRef(value: string | undefined): ModelRef | undefined {
  const parsed = parseModelRefBase(value);
  if (!parsed) return undefined;
  return parsed.variant
    ? { providerID: parsed.providerID, id: parsed.id, variant: parsed.variant }
    : { providerID: parsed.providerID, id: parsed.id };
}

export function formatModelRefValue(ref: ModelRef | undefined): string | undefined {
  return formatModelRefBase(ref);
}

export function modelSelectionToRef(selection: ModelSelection | undefined): ModelRef | undefined {
  if (!selection) return undefined;
  return selection.variant
    ? { providerID: selection.providerID, id: selection.modelID, variant: selection.variant }
    : { providerID: selection.providerID, id: selection.modelID };
}

export function resolveThreadModelRef(
  project: ProjectRecord | undefined,
  explicitModel?: string,
  tier?: ModelTier,
): ModelRef | undefined {
  const tierSelection = tier && project?.modelTiers ? project.modelTiers[tier] : undefined;
  return (
    normalizeParsedModelRef(explicitModel) ??
    modelSelectionToRef(tierSelection) ??
    modelSelectionToRef(project?.threadModel)
  );
}

export function cleanDependsOn(dependsOn?: readonly string[]): string[] {
  if (!dependsOn) return [];
  const seen = new Set<string>();
  const cleaned: string[] = [];
  for (const dep of dependsOn) {
    const trimmed = dep.trim();
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed);
      cleaned.push(trimmed);
    }
  }
  return cleaned;
}

export function parseAutomationTrigger(
  schedule: string,
):
  | { readonly type: "at"; readonly at: string }
  | { readonly type: "every"; readonly every: string }
  | { readonly type: "cron"; readonly cron: string } {
  const trimmed = schedule.trim();
  if (/^every\s+/i.test(trimmed)) return { type: "every", every: trimmed.replace(/^every\s+/i, "").trim() };
  if (/^\d+\s*(ms|s|m|h|d|w)$/i.test(trimmed)) return { type: "every", every: trimmed };
  if (/^at\s+/i.test(trimmed)) return { type: "at", at: trimmed.replace(/^at\s+/i, "").trim() };
  if (/^\d{4}-\d{2}-\d{2}(?:[T\s].*)?$/.test(trimmed)) return { type: "at", at: trimmed };
  return { type: "cron", cron: trimmed };
}

export function belongsToProject(info: HostAutomationInfo, project: ProjectRecord): boolean {
  const stateProjectID = readString(info.state, "projectID");
  return stateProjectID
    ? stateProjectID === project.id
    : info.sessionID === project.coordinatorSessionID || info.name.startsWith(`[${project.id}]`);
}

export function toProjectAutomationInfo(info: HostAutomationInfo, projectID: string): ProjectAutomationInfo {
  const prefix = `[${projectID}]`;
  const name = info.name.startsWith(prefix) ? info.name.slice(prefix.length).trim() || info.name : info.name;
  const schedule =
    info.trigger.type === "cron"
      ? info.trigger.cron
      : info.trigger.type === "every"
        ? info.trigger.every
        : info.trigger.type === "at"
          ? info.trigger.at
          : `${info.trigger.server}:${info.trigger.event}`;
  const prompt =
    info.action.type === "prompt"
      ? info.action.prompt
      : info.action.type === "shell"
        ? info.action.command
        : info.action.code;
  return { id: info.id, name, schedule, prompt, enabled: info.status === "active" };
}

export function isRateLimitError(error: unknown): boolean {
  if (readNumber(error, "status") === 429) return true;
  const message = readString(error, "message");
  if (message && RATE_LIMIT_MESSAGE_PATTERN.test(message)) return true;
  const body = readString(prop(error, "response"), "body");
  return Boolean(body && RATE_LIMIT_MESSAGE_PATTERN.test(body));
}

export function extractTextFromToolResult(result: unknown): string {
  const parts: string[] = [];
  const content = prop(result, "content");
  if (typeof content === "string") parts.push(content);
  else if (Array.isArray(content)) {
    for (const item of content) {
      if (readString(item, "type") === "text") {
        const text = readString(item, "text");
        if (text) parts.push(text);
      }
    }
  }
  const output = prop(result, "output");
  if (typeof output === "string") parts.push(output);
  else if (typeof output === "object" && output !== null) {
    const stdout = readString(output, "stdout");
    if (stdout) parts.push(stdout);
    const outText = readString(output, "output");
    if (outText) parts.push(outText);
  }
  return parts.join("\n");
}

export function sleepWithSignal(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

export function countActiveWorkingThreads(threads: readonly ThreadRecord[], now: number): number {
  let count = 0;
  for (const thread of threads) {
    if (thread.status !== "working") continue;
    if (
      !(
        thread.rateLimitedUntil !== undefined &&
        Number.isFinite(thread.rateLimitedUntil) &&
        thread.rateLimitedUntil > now
      )
    ) {
      count += 1;
    }
  }
  return count;
}

export function findNextConfiguredEscalationTier(
  project: ProjectRecord,
  currentTier: ModelTier | undefined,
): { readonly tier: ModelTier; readonly model: ModelRef } | undefined {
  let candidate = nextEscalationTier(currentTier);
  while (candidate !== undefined) {
    const model = modelSelectionToRef(project.modelTiers?.[candidate]);
    if (model !== undefined) return { tier: candidate, model };
    candidate = nextEscalationTier(candidate);
  }
  return undefined;
}

export async function maybeCreateIsolatedWorktree(
  repoDir: string,
  title: string,
  requestedBranch: string | undefined,
): Promise<{ readonly worktreeDirectory?: string; readonly branch?: string }> {
  const worktreeName = `${slugify(title)}-${crypto.randomBytes(2).toString("hex")}`;
  const worktreeBranch = requestedBranch ?? `thread/${worktreeName}`;
  try {
    return {
      worktreeDirectory: await createGitWorktree(repoDir, worktreeName, worktreeBranch),
      branch: worktreeBranch,
    };
  } catch {
    return { worktreeDirectory: undefined, branch: undefined };
  }
}
