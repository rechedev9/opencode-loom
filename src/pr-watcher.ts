import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { PrCheckStatus, ThreadPrInfo, ThreadStatus } from "./types.ts";

const execFileAsync = promisify(execFile);
const GH_PR_VIEW_TIMEOUT_MS = 10_000;
const GH_PR_VIEW_FIELDS =
  "state,mergeStateStatus,statusCheckRollup,reviewDecision,title,autoMergeRequest,headRefOid";

const FAILING_CONCLUSIONS = new Set([
  "FAILURE",
  "TIMED_OUT",
  "CANCELLED",
  "ACTION_REQUIRED",
  "STARTUP_FAILURE",
]);

const PASSING_CONCLUSIONS = new Set(["SUCCESS", "NEUTRAL", "SKIPPED"]);

const PENDING_STATUSES = new Set([
  "IN_PROGRESS",
  "QUEUED",
  "WAITING",
  "REQUESTED",
  "PENDING",
]);

const FAILING_STATES = new Set(["FAILURE", "ERROR"]);
const PENDING_STATES = new Set(["PENDING", "EXPECTED"]);
const MERGE_QUEUE_STATES = new Set(["QUEUED", "MERGE_QUEUE", "IN_QUEUE"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function prop(value: Record<string, unknown>, key: string): unknown {
  return Reflect.get(value, key);
}

function readString(value: Record<string, unknown>, key: string): string | undefined {
  const field = prop(value, key);
  return typeof field === "string" ? field : undefined;
}

function readBool(value: Record<string, unknown>, key: string): boolean | undefined {
  const field = prop(value, key);
  return typeof field === "boolean" ? field : undefined;
}

function parsePrState(value: string | undefined): ThreadPrInfo["state"] | undefined {
  switch (value?.trim().toUpperCase()) {
    case "OPEN":
      return "OPEN";
    case "MERGED":
      return "MERGED";
    case "CLOSED":
      return "CLOSED";
    default:
      return undefined;
  }
}

function extractCheckEntries(rawRollup: unknown): readonly unknown[] {
  if (Array.isArray(rawRollup)) {
    return rawRollup;
  }
  if (isRecord(rawRollup)) {
    const contexts = prop(rawRollup, "contexts");
    if (Array.isArray(contexts)) return contexts;
    const nodes = prop(rawRollup, "nodes");
    if (Array.isArray(nodes)) return nodes;
  }
  return [];
}

function classifyStatusCheckRollup(rawRollup: unknown): PrCheckStatus {
  const entries = extractCheckEntries(rawRollup);
  if (entries.length === 0) return "unknown";

  let hasFailing = false;
  let hasPending = false;
  let hasPassing = false;

  for (const entry of entries) {
    if (!isRecord(entry)) continue;
    const conclusion = readString(entry, "conclusion")?.trim().toUpperCase();
    const status = readString(entry, "status")?.trim().toUpperCase();
    const state = readString(entry, "state")?.trim().toUpperCase();

    if (
      (conclusion && FAILING_CONCLUSIONS.has(conclusion)) ||
      (state && FAILING_STATES.has(state))
    ) {
      hasFailing = true;
      continue;
    }

    if (
      (status && PENDING_STATUSES.has(status)) ||
      (status && status !== "COMPLETED" && !conclusion) ||
      (state && PENDING_STATES.has(state)) ||
      conclusion === "PENDING"
    ) {
      hasPending = true;
      continue;
    }

    if (
      (conclusion && PASSING_CONCLUSIONS.has(conclusion)) ||
      state === "SUCCESS"
    ) {
      hasPassing = true;
    }
  }

  if (hasFailing) return "failing";
  if (hasPending) return "pending";
  if (hasPassing) return "passing";
  return "unknown";
}

function extractFailingChecks(rawRollup: unknown): string[] {
  const entries = extractCheckEntries(rawRollup);
  const failing: string[] = [];
  const seen = new Set<string>();

  for (const entry of entries) {
    if (!isRecord(entry)) continue;
    const conclusion = readString(entry, "conclusion")?.trim().toUpperCase();
    const state = readString(entry, "state")?.trim().toUpperCase();
    const isFailing =
      (conclusion && FAILING_CONCLUSIONS.has(conclusion)) ||
      (state && FAILING_STATES.has(state));
    if (!isFailing) continue;

    const name =
      readString(entry, "name")?.trim() ||
      readString(entry, "context")?.trim() ||
      readString(entry, "title")?.trim();
    if (name && !seen.has(name)) {
      seen.add(name);
      failing.push(name);
    }
  }

  return failing;
}

function detectMergeQueue(parsed: Record<string, unknown>): boolean {
  const autoMergeRequest = prop(parsed, "autoMergeRequest");
  if (typeof autoMergeRequest === "object" && autoMergeRequest !== null) {
    return true;
  }
  if (autoMergeRequest === true) {
    return true;
  }
  if (readBool(parsed, "mergeQueue") === true) {
    return true;
  }
  const mergeStateStatus = readString(parsed, "mergeStateStatus")?.trim().toUpperCase();
  return Boolean(mergeStateStatus && MERGE_QUEUE_STATES.has(mergeStateStatus));
}

export function parseGhPrViewOutput(
  rawJson: string,
  now: number = Date.now(),
): ThreadPrInfo | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return undefined;
  }

  if (!isRecord(parsed)) {
    return undefined;
  }

  const state = parsePrState(readString(parsed, "state"));
  if (!state) return undefined;

  const rollup = prop(parsed, "statusCheckRollup");
  const checkStatus = classifyStatusCheckRollup(rollup);
  const failingChecks = extractFailingChecks(rollup);
  const reviewDecisionRaw = readString(parsed, "reviewDecision")?.trim();
  const titleRaw = readString(parsed, "title")?.trim();
  const headShaRaw = readString(parsed, "headRefOid")?.trim();
  const mergeQueue = detectMergeQueue(parsed);

  return {
    state,
    checkStatus,
    ...(reviewDecisionRaw ? { reviewDecision: reviewDecisionRaw } : {}),
    mergeQueue,
    ...(titleRaw ? { title: titleRaw } : {}),
    ...(headShaRaw ? { headSha: headShaRaw } : {}),
    ...(failingChecks.length > 0 ? { failingChecks } : {}),
    checkedAt: now,
  };
}

export interface DerivedPrTransition {
  readonly nextStatus?: ThreadStatus;
  readonly subtitle?: string;
  readonly waitingReason?: string;
  readonly notifyHeadline?: string;
}

export function deriveThreadTransitionFromPr(
  currentStatus: ThreadStatus,
  prInfo: ThreadPrInfo,
  prNumber?: number,
): DerivedPrTransition {
  const prLabel =
    prNumber !== undefined && Number.isFinite(prNumber) && prNumber > 0
      ? `PR #${prNumber}`
      : "PR";

  if (prInfo.state === "MERGED") {
    return {
      nextStatus: "resolved",
      subtitle: "PR fusionada",
      notifyHeadline: `${prLabel} fusionada`,
    };
  }

  if (prInfo.state === "CLOSED") {
    return {
      nextStatus: "idle",
      subtitle: "PR cerrada",
    };
  }

  if (prInfo.checkStatus === "failing") {
    return {
      nextStatus: "waiting_on_you",
      waitingReason: `CI fallando en ${prLabel}`,
      subtitle: "CI fallando",
      notifyHeadline: `CI fallando en ${prLabel}`,
    };
  }

  if (prInfo.mergeQueue === true) {
    return {
      nextStatus: "landing",
      subtitle: "PR en cola de merge",
    };
  }

  if (prInfo.checkStatus === "passing" && currentStatus !== "working") {
    return {
      nextStatus: "ready_for_review",
      subtitle: "PR lista para revisar (CI verde)",
    };
  }

  return {};
}

export async function fetchPrInfo(
  repoDir: string,
  prRef: string,
): Promise<ThreadPrInfo | undefined> {
  const trimmedDir = repoDir.trim();
  const trimmedRef = prRef.trim();
  if (!trimmedDir || !trimmedRef) return undefined;

  try {
    const { stdout } = await execFileAsync(
      "gh",
      ["pr", "view", trimmedRef, "--json", GH_PR_VIEW_FIELDS],
      {
        cwd: trimmedDir,
        timeout: GH_PR_VIEW_TIMEOUT_MS,
      },
    );
    return parseGhPrViewOutput(stdout);
  } catch {
    return undefined;
  }
}
