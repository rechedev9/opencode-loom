import { exec, execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { redactSensitiveText } from "./security.ts";
import type { ModelTier, ThreadStatus } from "./types.ts";

const execAsync = promisify(exec);
const execFileAsync = promisify(execFile);

export const PR_URL_PATTERN = /https:\/\/github\.com\/[^/\s]+\/[^/\s]+\/pull\/(\d+)/;
const GH_PR_COMMAND_PATTERN = /(?:^|[;&|\r\n])\s*gh\s+pr\s+(?:create|view)\b/i;
export const DEFAULT_VERIFY_TIMEOUT_MS = 120 * 1000;
export const MAX_VERIFY_ERROR_CHARS = 4000;

export interface ParsedModelRef {
  readonly providerID: string;
  readonly id: string;
  readonly variant?: string;
}

export interface ExtractedPrLink {
  readonly prUrl: string;
  readonly prNumber: number;
}

export type VerifyCommandResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly output: string };

export function prop(value: unknown, key: string): unknown {
  if (typeof value !== "object" || value === null) return undefined;
  return Reflect.get(value, key);
}

export function readString(value: unknown, key: string): string | undefined {
  const field = prop(value, key);
  return typeof field === "string" ? field : undefined;
}

export function readBool(value: unknown, key: string): boolean | undefined {
  const field = prop(value, key);
  return typeof field === "boolean" ? field : undefined;
}

export function readNumber(value: unknown, key: string): number | undefined {
  const field = prop(value, key);
  return typeof field === "number" ? field : undefined;
}

export function readStringArray(value: unknown, key: string): string[] | undefined {
  const field = prop(value, key);
  if (!Array.isArray(field)) return undefined;
  const items: string[] = [];
  for (const item of field) {
    if (typeof item === "string") {
      items.push(item);
    }
  }
  return items;
}

export function normalizeDir(dir: string, platform: NodeJS.Platform = process.platform): string {
  const trimmed = dir.trim();
  if (!trimmed) return "";
  const isWin = platform === "win32" || /^[a-zA-Z]:[\\/]/.test(trimmed);
  const pathMod = isWin ? path.win32 : path.posix;
  let normalized = pathMod.normalize(trimmed).replace(/\\/g, "/");
  if (normalized.length > 1 && !/^[a-zA-Z]:\/$/.test(normalized)) {
    normalized = normalized.replace(/\/+$/, "");
  }
  return isWin ? normalized.toLowerCase() : normalized;
}

export function isSameDir(
  a: string | undefined,
  b: string | undefined,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (!a || !b) return false;
  return normalizeDir(a, platform) === normalizeDir(b, platform);
}

export function shortPath(filePath: string): string {
  const normalized = filePath.replace(/\\/g, "/");
  const parts = normalized.split("/").filter(Boolean);
  return parts.slice(-2).join("/") || filePath;
}

export function slugify(value: string): string {
  return (
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "thread"
  );
}

export function makeId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(6).toString("hex")}`;
}

export function parseModelRef(value: string | undefined): ParsedModelRef | undefined {
  if (!value?.trim()) return undefined;
  const trimmed = value.trim();
  const slash = trimmed.indexOf("/");
  if (slash <= 0 || slash === trimmed.length - 1) return undefined;
  const providerID = trimmed.slice(0, slash);
  const rest = trimmed.slice(slash + 1);
  const hash = rest.indexOf("#");
  if (hash > 0 && hash < rest.length - 1) {
    return {
      providerID,
      id: rest.slice(0, hash),
      variant: rest.slice(hash + 1),
    };
  }
  return { providerID, id: rest };
}

export function formatModelRef(ref: ParsedModelRef | undefined): string | undefined {
  if (!ref) return undefined;
  return ref.variant ? `${ref.providerID}/${ref.id}#${ref.variant}` : `${ref.providerID}/${ref.id}`;
}

export function parseThreadStatus(value: unknown): ThreadStatus | undefined {
  switch (value) {
    case "waiting_on_you":
    case "ready_for_review":
    case "working":
    case "landing":
    case "queued":
    case "idle":
    case "snoozed":
    case "resolved":
      return value;
    default:
      return undefined;
  }
}

export function parseModelTier(value: string | undefined): ModelTier | undefined {
  const trimmed = value?.trim();
  if (trimmed === "fast" || trimmed === "standard" || trimmed === "heavy") {
    return trimmed;
  }
  return undefined;
}

export function summarizeToolActivity(tool: string, input: unknown): string | undefined {
  const pathArg = readString(input, "path") ?? readString(input, "filePath");
  if (tool === "read" && pathArg) {
    return `Leyendo ${shortPath(pathArg)}`;
  }
  if ((tool === "edit" || tool === "write" || tool === "patch") && pathArg) {
    return `Editando ${shortPath(pathArg)}`;
  }
  const patternArg = readString(input, "pattern");
  if (tool === "grep" && patternArg) {
    return `Buscando "${patternArg.slice(0, 40)}"`;
  }
  const commandArg = readString(input, "command");
  if ((tool === "shell" || tool === "bash") && commandArg) {
    return `Ejecutando ${commandArg.slice(0, 52)}`;
  }
  const queryArg = readString(input, "query");
  if (tool === "websearch" && queryArg) {
    return `Buscando en web: ${queryArg.slice(0, 42)}`;
  }
  return undefined;
}

export function extractPrUrlFromText(text: string): ExtractedPrLink | undefined {
  const match = text.match(PR_URL_PATTERN);
  if (!match) return undefined;
  const prUrl = match[0];
  const prNumber = Number(match[1]);
  if (!Number.isFinite(prNumber) || prNumber <= 0) return undefined;
  return { prUrl, prNumber };
}

export function isGhPrDetectionCommand(command: string | undefined): boolean {
  if (!command) return false;
  return GH_PR_COMMAND_PATTERN.test(command.trim());
}

export function extractPrUrlFromGhCommandOutput(
  command: string | undefined,
  outputText: string,
): ExtractedPrLink | undefined {
  if (!isGhPrDetectionCommand(command)) return undefined;
  return extractPrUrlFromText(outputText);
}

export function extractSessionID(event: unknown): string | undefined {
  return readString(event, "sessionID") ?? readString(prop(event, "data"), "sessionID");
}

export async function createGitWorktree(
  repoDir: string,
  worktreeName: string,
  branch: string,
  baseRoot?: string,
): Promise<string> {
  const root =
    baseRoot ??
    path.join(os.homedir(), ".local", "share", "opencode", "projects-worktrees", path.basename(repoDir));
  await fs.mkdir(root, { recursive: true });
  const targetDir = path.join(root, worktreeName);
  await execFileAsync("git", ["worktree", "add", "-b", branch, targetDir], { cwd: repoDir });
  return targetDir;
}

export async function removeCleanGitWorktree(repoDir: string, worktreeDir: string): Promise<boolean> {
  try {
    const { stdout } = await execFileAsync("git", ["status", "--porcelain"], { cwd: worktreeDir });
    if (stdout.trim().length > 0) {
      return false;
    }
    await execFileAsync("git", ["worktree", "remove", worktreeDir], { cwd: repoDir });
    return true;
  } catch {
    return false;
  }
}

export async function runVerifyCommand(
  command: string,
  cwd: string,
  timeoutMs: number = DEFAULT_VERIFY_TIMEOUT_MS,
  maxOutputChars: number = MAX_VERIFY_ERROR_CHARS,
): Promise<VerifyCommandResult> {
  const effectiveTimeoutMs =
    Number.isFinite(timeoutMs) && timeoutMs > 0 ? Math.floor(timeoutMs) : DEFAULT_VERIFY_TIMEOUT_MS;
  const safeMaxChars =
    Number.isFinite(maxOutputChars) && maxOutputChars > 0
      ? Math.floor(maxOutputChars)
      : MAX_VERIFY_ERROR_CHARS;

  try {
    await execAsync(command, {
      cwd,
      timeout: effectiveTimeoutMs,
      maxBuffer: 2 * 1024 * 1024,
    });
    return { ok: true };
  } catch (error) {
    const stdout = readString(error, "stdout")?.trim() ?? "";
    const stderr = readString(error, "stderr")?.trim() ?? "";
    const timedOut = readBool(error, "killed") === true || readString(error, "signal") === "SIGTERM";
    const message = error instanceof Error ? error.message.trim() : String(error).trim();
    const parts = [stderr, stdout].filter(Boolean);
    const baseOutput =
      parts.length > 0 ? parts.join("\n\n") : message || "Verification command failed";
    const rawOutput =
      timedOut && !/timed? out/i.test(baseOutput)
        ? `Verification command timed out after ${effectiveTimeoutMs}ms.\n${baseOutput}`
        : baseOutput;
    const redacted = redactSensitiveText(rawOutput);
    const truncated =
      redacted.length > safeMaxChars
        ? safeMaxChars <= 16
          ? redacted.slice(0, safeMaxChars)
          : `${redacted.slice(0, safeMaxChars - 16)}\n...[truncado]`
        : redacted;
    return { ok: false, output: truncated };
  }
}
