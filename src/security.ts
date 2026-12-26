import fs from "node:fs/promises";
import path from "node:path";
import type { ThreadStatus } from "./types.ts";

export type SafePathResult = { readonly resolvedPath: string } | { readonly error: string };

export type GuardResult = { readonly allowed: true } | { readonly allowed: false; readonly reason: string };

const COORDINATOR_ONLY_TOOLS = new Set<string>([
  "project_spawn_thread",
  "project_suggest_threads",
  "project_send_to_thread",
  "project_resolve_thread",
  "project_cleanup_threads",
  "project_message_project",
  "project_read_project",
  "project_manage_external_thread",
  "project_schedule_task",
  "project_snooze_thread",
  "project_propose_setup",
]);

function isEnoentError(error: unknown): boolean {
  return typeof error === "object" && error !== null && Reflect.get(error, "code") === "ENOENT";
}

function normalizeForCompare(targetPath: string): string {
  const resolved = path.resolve(targetPath);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function isPathInside(baseDir: string, candidatePath: string): boolean {
  const normBase = normalizeForCompare(baseDir);
  const normTarget = normalizeForCompare(candidatePath);
  const rel = path.relative(normBase, normTarget);
  if (rel === "") return true;
  if (rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    return false;
  }
  return true;
}

const MAX_SYMLINK_HOPS = 40;

async function resolveWithExistingAncestor(
  targetPath: string,
  depth: number = 0,
): Promise<string> {
  if (depth > MAX_SYMLINK_HOPS) {
    throw new Error("Too many symbolic link levels.");
  }

  const absolute = path.resolve(targetPath);
  const trailingSegments: string[] = [];
  let cursor = absolute;

  while (true) {
    try {
      const real = await fs.realpath(cursor);
      return trailingSegments.length === 0
        ? real
        : path.join(real, ...trailingSegments);
    } catch (error) {
      if (!isEnoentError(error)) {
        throw error;
      }

      // Check if cursor itself is a dangling symlink (lstat succeeds where realpath fails with ENOENT).
      try {
        const stat = await fs.lstat(cursor);
        if (stat.isSymbolicLink()) {
          const linkTarget = await fs.readlink(cursor);
          const resolvedLink = path.resolve(path.dirname(cursor), linkTarget);
          const resolvedTarget = await resolveWithExistingAncestor(resolvedLink, depth + 1);
          return trailingSegments.length === 0
            ? resolvedTarget
            : path.join(resolvedTarget, ...trailingSegments);
        }
      } catch (lstatError) {
        if (!isEnoentError(lstatError)) {
          throw lstatError;
        }
      }

      const parent = path.dirname(cursor);
      if (parent === cursor) {
        return absolute;
      }
      trailingSegments.unshift(path.basename(cursor));
      cursor = parent;
    }
  }
}

export async function resolveSafeArtifactPath(
  projectDir: string,
  rawPath: string,
): Promise<SafePathResult> {
  const trimmedDir = projectDir.trim();
  const trimmedRaw = rawPath.trim();

  if (!trimmedDir) {
    return { error: "Project directory cannot be empty." };
  }
  if (!trimmedRaw) {
    return { error: "Artifact path cannot be empty." };
  }
  if (trimmedDir.includes("\0") || trimmedRaw.includes("\0")) {
    return { error: "Artifact path cannot contain null bytes." };
  }

  const segments = trimmedRaw.split(/[\\/]+/);
  if (segments.includes("..")) {
    return { error: "Artifact path cannot contain '..' traversal segments." };
  }

  if (/^[a-zA-Z]:(?![\\/])/.test(trimmedRaw)) {
    return { error: "Artifact path cannot use drive-relative syntax." };
  }

  const looksWindowsAbsolute = /^[a-zA-Z]:[\\/]/.test(trimmedRaw) || trimmedRaw.startsWith("\\");
  if (process.platform !== "win32" && looksWindowsAbsolute) {
    return { error: "Artifact path is outside the project directory." };
  }

  const baseDir = path.resolve(trimmedDir);
  const isAbs =
    path.isAbsolute(trimmedRaw) || looksWindowsAbsolute || trimmedRaw.startsWith("/");
  const candidatePath = isAbs ? path.resolve(trimmedRaw) : path.resolve(baseDir, trimmedRaw);

  if (!isPathInside(baseDir, candidatePath)) {
    return { error: "Artifact path resolves outside the project directory." };
  }

  let realBase: string;
  try {
    realBase = await resolveWithExistingAncestor(baseDir);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { error: `Failed to resolve project directory: ${reason}` };
  }

  let realCandidate: string;
  try {
    realCandidate = await fs.realpath(candidatePath);
  } catch (error) {
    if (!isEnoentError(error)) {
      const reason = error instanceof Error ? error.message : String(error);
      return { error: `Failed to resolve artifact path: ${reason}` };
    }
    try {
      realCandidate = await resolveWithExistingAncestor(candidatePath);
    } catch (parentError) {
      const reason = parentError instanceof Error ? parentError.message : String(parentError);
      return { error: `Failed to resolve artifact parent directory: ${reason}` };
    }
  }

  if (!isPathInside(realBase, realCandidate)) {
    return { error: "Artifact path escapes the project directory via symlink." };
  }

  return { resolvedPath: realCandidate };
}

const ENV_ASSIGNMENT_REGEX =
  /\b([A-Za-z0-9_]*(?:API_KEY|ACCESS_KEY|SECRET_KEY|PRIVATE_KEY|AUTH_TOKEN|ACCESS_TOKEN|REFRESH_TOKEN|CLIENT_SECRET|PASSWORD|SECRET|TOKEN))([ \t]*=[ \t]*)(?:"[^"\r\n]*"|'[^'\r\n]*'|`[^`\r\n]*`|[^\s\r\n`]+)/gi;

const ENV_COLON_REGEX =
  /\b([A-Z0-9_]*(?:API_KEY|ACCESS_KEY|SECRET_KEY|PRIVATE_KEY|AUTH_TOKEN|ACCESS_TOKEN|REFRESH_TOKEN|CLIENT_SECRET|PASSWORD|SECRET|TOKEN))([ \t]*:[ \t]*)(?:"[^"\r\n]*"|'[^'\r\n]*'|`[^`\r\n]*`|[^\s\r\n`,}]+)/g;

const BEARER_TOKEN_REGEX =
  /\b(Bearer)[ \t]+(?=[A-Za-z0-9._~+/-]*[0-9._+/=-]|[A-Za-z0-9._~+/-]{16,})[A-Za-z0-9._~+/-]+=*/gi;

const GITHUB_TOKEN_REGEX = /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9_]{6,}\b/g;
const GITHUB_PAT_REGEX = /\bgithub_pat_[A-Za-z0-9_]{6,}\b/g;
const SK_TOKEN_REGEX = /(?<![A-Za-z0-9_-])sk-(?:ant-[A-Za-z0-9_-]{6,}|[A-Za-z0-9_-]{8,})/g;
const GOOGLE_API_KEY_REGEX = /\bAIza[A-Za-z0-9_-]{6,}\b/g;
const SLACK_TOKEN_REGEX = /\bxox[bpars]-[A-Za-z0-9-]{6,}\b/g;

const WIN_USER_PATH_REGEX = /(?<![A-Za-z0-9_])[A-Za-z]:[\\/]Users[\\/][^\\/\s"'`<>|;,)]+/gi;
const MAC_USER_PATH_REGEX = /(?<=^|[\s"'`(=:,[{<])\/Users\/[^/\s"'`<>|;,)]+/g;
const LINUX_USER_PATH_REGEX = /(?<=^|[\s"'`(=:,[{<])\/home\/[^/\s"'`<>|;,)]+/g;

export function redactSensitiveText(text: string): string {
  if (!text) return text;
  return text
    .replace(ENV_ASSIGNMENT_REGEX, "$1$2[REDACTED]")
    .replace(ENV_COLON_REGEX, "$1$2[REDACTED]")
    .replace(BEARER_TOKEN_REGEX, "$1 [REDACTED]")
    .replace(GITHUB_TOKEN_REGEX, "[REDACTED]")
    .replace(GITHUB_PAT_REGEX, "[REDACTED]")
    .replace(SK_TOKEN_REGEX, "[REDACTED]")
    .replace(GOOGLE_API_KEY_REGEX, "[REDACTED]")
    .replace(SLACK_TOKEN_REGEX, "[REDACTED]")
    .replace(WIN_USER_PATH_REGEX, "<home>")
    .replace(MAC_USER_PATH_REGEX, "<home>")
    .replace(LINUX_USER_PATH_REGEX, "<home>");
}

export function isCoordinatorOnlyTool(toolName: string): boolean {
  return COORDINATOR_ONLY_TOOLS.has(toolName);
}

interface HopRecord {
  readonly fromProjectID: string;
  readonly toProjectID: string;
  readonly timestamp: number;
}

export interface CrossProjectLoopGuardOptions {
  readonly maxHops?: number;
  readonly windowMs?: number;
  readonly bounceWindowMs?: number;
}

export class CrossProjectLoopGuard {
  readonly #maxHops: number;
  readonly #windowMs: number;
  readonly #bounceWindowMs: number;
  readonly #hopsByPair = new Map<string, HopRecord[]>();

  constructor(options: CrossProjectLoopGuardOptions = {}) {
    this.#maxHops = options.maxHops ?? 3;
    this.#windowMs = options.windowMs ?? 5 * 60 * 1000;
    this.#bounceWindowMs = options.bounceWindowMs ?? 60 * 1000;
  }

  #pairKey(a: string, b: string): string {
    return a < b ? `${a}::${b}` : `${b}::${a}`;
  }

  checkAndRecord(
    fromProjectID: string,
    toProjectID: string,
    now: number = Date.now(),
  ): GuardResult {
    const from = fromProjectID.trim();
    const to = toProjectID.trim();
    if (!from || !to) {
      return { allowed: false, reason: "Source and target project IDs are required." };
    }
    if (from === to) {
      return { allowed: false, reason: "Self-directed cross-project message is not allowed." };
    }

    const key = this.#pairKey(from, to);
    const existing = this.#hopsByPair.get(key) ?? [];
    const active = existing.filter((entry) => now - entry.timestamp < this.#windowMs);

    const immediateBounce = active.find(
      (entry) =>
        entry.fromProjectID === to &&
        entry.toProjectID === from &&
        now - entry.timestamp >= 0 &&
        now - entry.timestamp < this.#bounceWindowMs,
    );
    if (immediateBounce) {
      this.#hopsByPair.set(key, active);
      return {
        allowed: false,
        reason: `Immediate cross-project cycle detected (${to} -> ${from} -> ${to} within ${Math.round(this.#bounceWindowMs / 1000)}s).`,
      };
    }

    if (active.length >= this.#maxHops) {
      this.#hopsByPair.set(key, active);
      return {
        allowed: false,
        reason: `Cross-project hop limit exceeded (${this.#maxHops} hops within ${Math.round(this.#windowMs / 60000)} minutes).`,
      };
    }

    active.push({ fromProjectID: from, toProjectID: to, timestamp: now });
    this.#hopsByPair.set(key, active);
    return { allowed: true };
  }

  clear(): void {
    this.#hopsByPair.clear();
  }
}

interface ThreadNotifyState {
  timestamps: number[];
  lastNotifiedAt?: number;
  lastStatus?: string;
}

export interface NotifyCooldownGuardOptions {
  readonly cooldownMs?: number;
  readonly maxPerWindow?: number;
  readonly windowMs?: number;
}

export class NotifyCooldownGuard {
  readonly #cooldownMs: number;
  readonly #maxPerWindow: number;
  readonly #windowMs: number;
  readonly #stateByThread = new Map<string, ThreadNotifyState>();

  constructor(options: NotifyCooldownGuardOptions = {}) {
    this.#cooldownMs = options.cooldownMs ?? 5 * 1000;
    this.#maxPerWindow = options.maxPerWindow ?? 20;
    this.#windowMs = options.windowMs ?? 10 * 60 * 1000;
  }

  checkAndRecord(
    threadID: string,
    status?: ThreadStatus | string,
    now: number = Date.now(),
  ): GuardResult {
    const id = threadID.trim();
    if (!id) {
      return { allowed: false, reason: "Thread ID is required." };
    }

    const current = this.#stateByThread.get(id) ?? { timestamps: [] };
    const active = current.timestamps.filter((ts) => now - ts < this.#windowMs);
    current.timestamps = active;

    if (active.length >= this.#maxPerWindow) {
      this.#stateByThread.set(id, current);
      return {
        allowed: false,
        reason: `Notification rate limit exceeded (${this.#maxPerWindow} within ${Math.round(this.#windowMs / 60000)} minutes) for thread ${id}.`,
      };
    }

    const inCooldown =
      current.lastNotifiedAt !== undefined &&
      now - current.lastNotifiedAt >= 0 &&
      now - current.lastNotifiedAt < this.#cooldownMs;
    const isPriorityTransition =
      (status === "waiting_on_you" || status === "resolved") && current.lastStatus !== status;

    if (inCooldown && !isPriorityTransition) {
      this.#stateByThread.set(id, current);
      return {
        allowed: false,
        reason: `Notification cooldown active (${Math.round(this.#cooldownMs / 1000)}s) for thread ${id}.`,
      };
    }

    active.push(now);
    current.lastNotifiedAt = now;
    if (status !== undefined) {
      current.lastStatus = status;
    }
    this.#stateByThread.set(id, current);
    return { allowed: true };
  }

  clear(threadID?: string): void {
    if (threadID !== undefined) {
      this.#stateByThread.delete(threadID.trim());
      return;
    }
    this.#stateByThread.clear();
  }
}
