#!/usr/bin/env node
/**
 * Deterministic, zero-dependency mutation testing runner for opencode-loom core modules.
 *
 * Copies the repository's src/ + package.json into an isolated temporary directory
 * (never mutating the working tree in place), runs a baseline sanity check, applies
 * semantic & boundary mutations, executes relevant unit tests concurrently with
 * bounded parallelism, and reports mutation score and surviving mutants.
 *
 * Usage:
 *   node scripts/mutation-test.mjs
 *   node scripts/mutation-test.mjs --module=security
 *   node scripts/mutation-test.mjs --concurrency=4
 *   node scripts/mutation-test.mjs --json
 *   node scripts/mutation-test.mjs --min-score 90
 */

import { spawn } from "node:child_process";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..");

const TARGETS = [
  {
    name: "security",
    file: "src/security.ts",
    testFiles: ["src/v07.test.ts", "src/mutation-gaps.test.ts"],
    testNamePattern: "security\\.ts|handoff\\.ts|\\[security\\]",
  },
  {
    name: "queue",
    file: "src/queue.ts",
    testFiles: ["src/v06.test.ts", "src/v07.test.ts", "src/mutation-gaps.test.ts"],
    testNamePattern: "queue\\.ts|\\[queue\\]",
  },
  {
    name: "pr-watcher",
    file: "src/pr-watcher.ts",
    testFiles: ["src/v05.test.ts", "src/mutation-gaps.test.ts"],
    testNamePattern: "parseGhPrViewOutput|deriveThreadTransitionFromPr|\\[pr-watcher\\]",
  },
  {
    name: "handoff",
    file: "src/handoff.ts",
    testFiles: ["src/v06.test.ts", "src/v07.test.ts", "src/mutation-gaps.test.ts"],
    testNamePattern: "handoff\\.ts|\\[handoff\\]",
  },
  {
    name: "fsm",
    file: "src/fsm.ts",
    testFiles: ["src/model-checker.test.ts"],
    testNamePattern: "\\[fsm\\]",
  },
];

function parseArgs(argv) {
  let concurrency = Math.min(6, Math.max(2, Math.floor(os.cpus().length / 2) || 2));
  let moduleFilter = null;
  let jsonOutput = false;
  let timeoutMs = 15_000;
  let minScore = null;

  const parseMinScore = (raw) => {
    const parsed = Number(raw);
    if (raw === undefined || raw.trim() === "" || !Number.isFinite(parsed) || parsed < 0 || parsed > 100) {
      console.error(`Invalid --min-score value: ${String(raw)} (expected a number between 0 and 100)`);
      process.exit(2);
    }
    return parsed;
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith("--concurrency=")) {
      const parsed = Number.parseInt(arg.slice("--concurrency=".length), 10);
      if (Number.isFinite(parsed) && parsed > 0) concurrency = parsed;
    } else if (arg.startsWith("--module=")) {
      moduleFilter = arg.slice("--module=".length).trim();
    } else if (arg === "--json") {
      jsonOutput = true;
    } else if (arg.startsWith("--timeout=")) {
      const parsed = Number.parseInt(arg.slice("--timeout=".length), 10);
      if (Number.isFinite(parsed) && parsed > 0) timeoutMs = parsed;
    } else if (arg === "--min-score") {
      i += 1;
      minScore = parseMinScore(argv[i]);
    } else if (arg.startsWith("--min-score=")) {
      minScore = parseMinScore(arg.slice("--min-score=".length));
    }
  }

  return { concurrency, moduleFilter, jsonOutput, timeoutMs, minScore };
}

/**
 * Masks comments, string literals, template text, and regex literals with spaces
 * (preserving line breaks and string length) so operator searches never corrupt
 * non-code regions.
 */
function maskNonCodeRegions(source) {
  const chars = Array.from(source);
  const len = chars.length;
  let i = 0;

  const maskAt = (idx) => {
    if (chars[idx] !== "\n" && chars[idx] !== "\r") {
      chars[idx] = " ";
    }
  };

  let lastSignificant = "";

  const canStartRegex = (prev) => {
    if (!prev) return true;
    return "([{:;,=!&|?+-*%^~<>".includes(prev);
  };

  while (i < len) {
    const ch = source[i];
    const next = source[i + 1];

    // Single-line comment
    if (ch === "/" && next === "/") {
      while (i < len && source[i] !== "\n") {
        maskAt(i);
        i += 1;
      }
      continue;
    }

    // Block comment
    if (ch === "/" && next === "*") {
      maskAt(i);
      maskAt(i + 1);
      i += 2;
      while (i < len && !(source[i] === "*" && source[i + 1] === "/")) {
        maskAt(i);
        i += 1;
      }
      if (i < len) {
        maskAt(i);
        maskAt(i + 1);
        i += 2;
      }
      continue;
    }

    // Single or double quoted string
    if (ch === "'" || ch === '"') {
      const quote = ch;
      maskAt(i);
      i += 1;
      while (i < len && source[i] !== quote) {
        if (source[i] === "\\") {
          maskAt(i);
          i += 1;
        }
        if (i < len) {
          maskAt(i);
          i += 1;
        }
      }
      if (i < len) {
        maskAt(i);
        i += 1;
      }
      lastSignificant = "s";
      continue;
    }

    // Template literal (mask static parts, keep ${...} expressions)
    if (ch === "`") {
      maskAt(i);
      i += 1;
      while (i < len && source[i] !== "`") {
        if (source[i] === "\\") {
          maskAt(i);
          i += 1;
          if (i < len) {
            maskAt(i);
            i += 1;
          }
          continue;
        }
        if (source[i] === "$" && source[i + 1] === "{") {
          maskAt(i);
          maskAt(i + 1);
          i += 2;
          let depth = 1;
          while (i < len && depth > 0) {
            const inner = source[i];
            if (inner === "'" || inner === '"') {
              const q = inner;
              maskAt(i);
              i += 1;
              while (i < len && source[i] !== q) {
                if (source[i] === "\\") {
                  maskAt(i);
                  i += 1;
                }
                if (i < len) {
                  maskAt(i);
                  i += 1;
                }
              }
              if (i < len) {
                maskAt(i);
                i += 1;
              }
              continue;
            }
            if (inner === "{") depth += 1;
            else if (inner === "}") {
              depth -= 1;
              if (depth === 0) {
                maskAt(i);
                i += 1;
                break;
              }
            }
            i += 1;
          }
          continue;
        }
        maskAt(i);
        i += 1;
      }
      if (i < len) {
        maskAt(i);
        i += 1;
      }
      lastSignificant = "s";
      continue;
    }

    // Regex literal
    if (ch === "/" && canStartRegex(lastSignificant)) {
      let j = i + 1;
      let inClass = false;
      let valid = false;
      while (j < len && source[j] !== "\n" && source[j] !== "\r") {
        if (source[j] === "\\") {
          j += 2;
          continue;
        }
        if (source[j] === "[") inClass = true;
        else if (source[j] === "]") inClass = false;
        else if (source[j] === "/" && !inClass) {
          valid = true;
          j += 1;
          while (j < len && /[a-z]/i.test(source[j])) j += 1;
          break;
        }
        j += 1;
      }
      if (valid) {
        for (let k = i; k < j; k += 1) maskAt(k);
        i = j;
        lastSignificant = "r";
        continue;
      }
    }

    if (!/\s/.test(ch)) {
      lastSignificant = ch;
    }
    i += 1;
  }

  return chars.join("");
}

function buildLineStarts(source) {
  const starts = [0];
  for (let i = 0; i < source.length; i += 1) {
    if (source[i] === "\n") starts.push(i + 1);
  }
  return starts;
}

function offsetToLine(lineStarts, offset) {
  let lo = 0;
  let hi = lineStarts.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lineStarts[mid] <= offset) lo = mid + 1;
    else hi = mid - 1;
  }
  return hi + 1;
}

function isTypeOrImportLine(lineText) {
  const trimmed = lineText.trim();
  return (
    trimmed.startsWith("import ") ||
    trimmed.startsWith("import{") ||
    trimmed.startsWith("export type ") ||
    trimmed.startsWith("export interface ") ||
    trimmed.startsWith("interface ") ||
    trimmed.startsWith("type ") ||
    trimmed.startsWith("readonly ")
  );
}

/**
 * Domain-specific semantic mutators targeting critical invariants across the 5 core modules.
 */
const SEMANTIC_RULES = {
  "src/security.ts": [
    {
      category: "security/path-containment",
      description: "Skip baseDir path containment guard",
      find: "if (!isPathInside(baseDir, candidatePath)) {",
      replace: "if (false) {",
    },
    {
      category: "security/symlink-containment",
      description: "Skip realBase symlink containment guard",
      find: "if (!isPathInside(realBase, realCandidate)) {",
      replace: "if (false) {",
    },
    {
      category: "security/path-traversal",
      description: "Skip '..' traversal segment guard",
      find: 'if (segments.includes("..")) {',
      replace: "if (false) {",
    },
    {
      category: "security/null-byte",
      description: "Skip null-byte path guard",
      find: 'if (trimmedDir.includes("\\0") || trimmedRaw.includes("\\0")) {',
      replace: "if (false) {",
    },
    {
      category: "security/drive-relative",
      description: "Skip Windows drive-relative path guard",
      find: "if (/^[a-zA-Z]:(?![\\\\/])/.test(trimmedRaw)) {",
      replace: "if (false) {",
    },
    {
      category: "security/redaction",
      description: "Skip ENV_ASSIGNMENT_REGEX redaction",
      find: '.replace(ENV_ASSIGNMENT_REGEX, "$1$2[REDACTED]")',
      replace: "",
    },
    {
      category: "security/redaction",
      description: "Skip ENV_COLON_REGEX redaction",
      find: '.replace(ENV_COLON_REGEX, "$1$2[REDACTED]")',
      replace: "",
    },
    {
      category: "security/redaction",
      description: "Skip BEARER_TOKEN_REGEX redaction",
      find: '.replace(BEARER_TOKEN_REGEX, "$1 [REDACTED]")',
      replace: "",
    },
    {
      category: "security/redaction",
      description: "Skip GITHUB_TOKEN_REGEX redaction",
      find: '.replace(GITHUB_TOKEN_REGEX, "[REDACTED]")',
      replace: "",
    },
    {
      category: "security/redaction",
      description: "Skip GITHUB_PAT_REGEX redaction",
      find: '.replace(GITHUB_PAT_REGEX, "[REDACTED]")',
      replace: "",
    },
    {
      category: "security/redaction",
      description: "Skip SK_TOKEN_REGEX redaction",
      find: '.replace(SK_TOKEN_REGEX, "[REDACTED]")',
      replace: "",
    },
    {
      category: "security/redaction",
      description: "Skip GOOGLE_API_KEY_REGEX redaction",
      find: '.replace(GOOGLE_API_KEY_REGEX, "[REDACTED]")',
      replace: "",
    },
    {
      category: "security/redaction",
      description: "Skip SLACK_TOKEN_REGEX redaction",
      find: '.replace(SLACK_TOKEN_REGEX, "[REDACTED]")',
      replace: "",
    },
    {
      category: "security/redaction",
      description: "Skip WIN_USER_PATH_REGEX redaction",
      find: '.replace(WIN_USER_PATH_REGEX, "<home>")',
      replace: "",
    },
    {
      category: "security/redaction",
      description: "Skip MAC_USER_PATH_REGEX redaction",
      find: '.replace(MAC_USER_PATH_REGEX, "<home>")',
      replace: "",
    },
    {
      category: "security/redaction",
      description: "Skip LINUX_USER_PATH_REGEX redaction",
      find: '.replace(LINUX_USER_PATH_REGEX, "<home>")',
      replace: "",
    },
    {
      category: "security/role-guard",
      description: "Disable isCoordinatorOnlyTool check",
      find: "return COORDINATOR_ONLY_TOOLS.has(toolName);",
      replace: "return false;",
    },
    {
      category: "security/loop-guard",
      description: "Break #pairKey symmetry (direction-dependent pair key)",
      find: "return a < b ? `${a}::${b}` : `${b}::${a}`;",
      replace: "return `${a}::${b}`;",
    },
    {
      category: "security/loop-guard",
      description: "Skip immediateBounce cycle guard",
      find: "if (immediateBounce) {",
      replace: "if (false) {",
    },
    {
      category: "security/notify-guard",
      description: "Skip cooldown enforcement in NotifyCooldownGuard",
      find: "if (inCooldown && !isPriorityTransition) {",
      replace: "if (false) {",
    },
    {
      category: "security/notify-guard",
      description: "Remove priority transition bypass in NotifyCooldownGuard",
      find: "if (inCooldown && !isPriorityTransition) {",
      replace: "if (inCooldown) {",
    },
  ],
  "src/queue.ts": [
    {
      category: "queue/paused",
      description: "Invert project.paused guard",
      find: "if (project.paused) {",
      replace: "if (!project.paused) {",
    },
    {
      category: "queue/paused",
      description: "Bypass project.paused guard",
      find: "if (project.paused) {",
      replace: "if (false) {",
    },
    {
      category: "queue/rate-limit",
      description: "Invert !isRateLimited in workingCount",
      find: "return !isRateLimited;",
      replace: "return isRateLimited;",
    },
    {
      category: "queue/rate-limit",
      description: "Always count rate-limited threads against concurrency limit",
      find: "return !isRateLimited;",
      replace: "return true;",
    },
    {
      category: "queue/depends-on",
      description: "Skip areDependenciesSatisfied check in pickRunnableQueuedThreads",
      find: "if (!areDependenciesSatisfied(thread, threads)) continue;",
      replace: "if (false) continue;",
    },
    {
      category: "queue/depends-on",
      description: "Invert areDependenciesSatisfied check in pickRunnableQueuedThreads",
      find: "if (!areDependenciesSatisfied(thread, threads)) continue;",
      replace: "if (areDependenciesSatisfied(thread, threads)) continue;",
    },
    {
      category: "queue/fan-out",
      description: "Invert fan-out priority ordering",
      find: "const fanDiff = (fanOut.get(b.id) ?? 0) - (fanOut.get(a.id) ?? 0);",
      replace: "const fanDiff = (fanOut.get(a.id) ?? 0) - (fanOut.get(b.id) ?? 0);",
    },
    {
      category: "queue/fan-out",
      description: "Disable fan-out priority ordering",
      find: "const fanDiff = (fanOut.get(b.id) ?? 0) - (fanOut.get(a.id) ?? 0);",
      replace: "const fanDiff = 0;",
    },
    {
      category: "queue/fifo",
      description: "Invert FIFO createdAt tie-breaker ordering",
      find: "return a.createdAt - b.createdAt;",
      replace: "return b.createdAt - a.createdAt;",
    },
    {
      category: "queue/escalation",
      description: "Disable fast -> standard escalation",
      find: '    case "fast":\n      return "standard";',
      replace: '    case "fast":\n      return undefined;',
    },
    {
      category: "queue/escalation",
      description: "Disable standard -> heavy escalation",
      find: '    case "standard":\n      return "heavy";',
      replace: '    case "standard":\n      return undefined;',
    },
    {
      category: "queue/collision",
      description: "Ignore effective directory check in findFileCollision",
      find: "if (otherEffectiveDir !== targetEffectiveDir) continue;",
      replace: "if (false) continue;",
    },
    {
      category: "queue/collision",
      description: "Ignore working status check in findFileCollision",
      find: 'if (other.status !== "working") continue;',
      replace: "if (false) continue;",
    },
    {
      category: "queue/collision",
      description: "Ignore self-thread skip in findFileCollision",
      find: "if (other.id === targetThread.id) continue;",
      replace: "if (false) continue;",
    },
  ],
  "src/pr-watcher.ts": [
    {
      category: "pr-watcher/merged",
      description: "Skip MERGED state transition",
      find: 'if (prInfo.state === "MERGED") {',
      replace: "if (false) {",
    },
    {
      category: "pr-watcher/closed",
      description: "Skip CLOSED state transition",
      find: 'if (prInfo.state === "CLOSED") {',
      replace: "if (false) {",
    },
    {
      category: "pr-watcher/ci-failing",
      description: "Skip failing CI transition",
      find: 'if (prInfo.checkStatus === "failing") {',
      replace: "if (false) {",
    },
    {
      category: "pr-watcher/merge-queue",
      description: "Skip mergeQueue landing transition",
      find: "if (prInfo.mergeQueue === true) {",
      replace: "if (false) {",
    },
    {
      category: "pr-watcher/ready-for-review",
      description: "Skip passing CI ready_for_review transition",
      find: 'if (prInfo.checkStatus === "passing" && currentStatus !== "working") {',
      replace: "if (false) {",
    },
    {
      category: "pr-watcher/rollup-priority",
      description: "Prefer pending over failing in classifyStatusCheckRollup",
      find: '  if (hasFailing) return "failing";\n  if (hasPending) return "pending";',
      replace: '  if (hasPending) return "pending";\n  if (hasFailing) return "failing";',
    },
    {
      category: "pr-watcher/rollup-priority",
      description: "Prefer passing over pending in classifyStatusCheckRollup",
      find: '  if (hasPending) return "pending";\n  if (hasPassing) return "passing";',
      replace: '  if (hasPassing) return "passing";\n  if (hasPending) return "pending";',
    },
    {
      category: "pr-watcher/failing-checks",
      description: "Skip deduplication in extractFailingChecks",
      find: "if (name && !seen.has(name)) {",
      replace: "if (name) {",
    },
  ],
  "src/handoff.ts": [
    {
      category: "handoff/redaction",
      description: "Skip redactSensitiveText in buildProjectHandoffMarkdown",
      find: "return redactSensitiveText(`${lines.join(\"\\n\").trimEnd()}\\n`);",
      replace: "return `${lines.join(\"\\n\").trimEnd()}\\n`;",
    },
    {
      category: "handoff/groups",
      description: "Skip instructions section guard",
      find: "if (project.instructions.trim()) {",
      replace: "if (false) {",
    },
    {
      category: "handoff/groups",
      description: "Skip appendThreadGroup empty guard",
      find: "if (items.length === 0) return;",
      replace: "if (false) return;",
    },
    {
      category: "handoff/thread-details",
      description: "Skip waitingReason detail line",
      find: "if (thread.waitingReason?.trim()) {",
      replace: "if (false) {",
    },
    {
      category: "handoff/thread-details",
      description: "Skip lastReportedSummary line",
      find: "if (thread.lastReportedSummary?.trim()) {",
      replace: "if (false) {",
    },
    {
      category: "handoff/thread-details",
      description: "Skip PR metadata suffix when prInfo is present",
      find: "const prMeta = thread.prInfo",
      replace: "const prMeta = false && thread.prInfo",
    },
  ],
  "src/fsm.ts": [
    {
      category: "fsm/cycle-guard",
      description: "Skip direct self-loop check in hasDependencyCycle",
      find: "if (cleanedDeps.includes(id)) return true;",
      replace: "if (false) return true;",
    },
    {
      category: "fsm/cycle-guard",
      description: "Skip cycle guard on spawn",
      find: "if (id && !findThread(id) && !hasDependencyCycle(threads, id, dependsOn)) {",
      replace: "if (id && !findThread(id)) {",
    },
    {
      category: "fsm/paused",
      description: "Bypass paused check in reconcileAndDrain",
      find: "if (!paused) {",
      replace: "if (true) {",
    },
    {
      category: "fsm/depends-on",
      description: "Skip areDependenciesSatisfied check in reconcileAndDrain",
      find: "if (!areDependenciesSatisfied(candidate, byId)) continue;",
      replace: "if (false) continue;",
    },
    {
      category: "fsm/fan-out",
      description: "Invert fan-out priority ordering in reconcileAndDrain",
      find: "const fanDiff = (fanOut.get(b.id) ?? 0) - (fanOut.get(a.id) ?? 0);",
      replace: "const fanDiff = (fanOut.get(a.id) ?? 0) - (fanOut.get(b.id) ?? 0);",
    },
    {
      category: "fsm/fan-out",
      description: "Disable fan-out priority ordering in reconcileAndDrain",
      find: "const fanDiff = (fanOut.get(b.id) ?? 0) - (fanOut.get(a.id) ?? 0);",
      replace: "const fanDiff = 0;",
    },
    {
      category: "fsm/rate-limit",
      description: "Always count rate-limited threads in countActiveWorking",
      find: 'if (thread.status === "working" && !isActivelyRateLimited(thread, now)) count += 1;',
      replace: 'if (thread.status === "working") count += 1;',
    },
    {
      category: "fsm/rate-limit",
      description: "Consume concurrency slot when promoting a rate-limited queued thread",
      find: "if (!isActivelyRateLimited(candidate, now)) availableSlots -= 1;",
      replace: "availableSlots -= 1;",
    },
    {
      category: "fsm/demotion",
      description: "Invert recently-expired rate-limit demotion priority",
      find: "const expDiff = (expiredNowIDs.has(b.id) ? 1 : 0) - (expiredNowIDs.has(a.id) ? 1 : 0);",
      replace: "const expDiff = (expiredNowIDs.has(a.id) ? 1 : 0) - (expiredNowIDs.has(b.id) ? 1 : 0);",
    },
    {
      category: "fsm/fifo",
      description: "Invert FIFO createdAt tie-breaker ordering when draining queue",
      find: "return a.createdAt !== b.createdAt ? a.createdAt - b.createdAt : a.id.localeCompare(b.id);",
      replace: "return a.createdAt !== b.createdAt ? b.createdAt - a.createdAt : a.id.localeCompare(b.id);",
    },
    {
      category: "fsm/resolved",
      description: "Allow transitions/notifications on resolved threads",
      find: 'if (target && target.status !== "resolved") {',
      replace: "if (target) {",
    },
    {
      category: "fsm/resolved",
      description: "Skip waitingReason invariant check for resolved threads",
      find: "if (thread.waitingReason !== undefined) {",
      replace: "if (false) {",
    },
    {
      category: "fsm/resolved",
      description: "Skip snoozedUntil invariant check for resolved threads",
      find: "if (thread.snoozedUntil !== undefined) {",
      replace: "if (false) {",
    },
    {
      category: "fsm/invariants",
      description: "Skip cycle detection check in checkFsmInvariants",
      find: "if (graphHasAnyCycle(state.threads)) {",
      replace: "if (false) {",
    },
    {
      category: "fsm/invariants",
      description: "Skip queue deadlock check in checkFsmInvariants",
      find: 'if (thread.status === "queued" && areDependenciesSatisfied(thread, byId)) {',
      replace: "if (false) {",
    },
    {
      category: "fsm/snooze",
      description: "Skip snoozedUntil expiration boundary check",
      find: "target.snoozedUntil <= now",
      replace: "true",
    },
  ],
};

/**
 * Operator replacement pairs applied to masked code (outside strings/comments/regex/types).
 */
const OPERATOR_MUTATIONS = [
  { token: " < ", replacement: " <= ", category: "boundary" },
  { token: " <= ", replacement: " < ", category: "boundary" },
  { token: " > ", replacement: " >= ", category: "boundary" },
  { token: " >= ", replacement: " > ", category: "boundary" },
  { token: " === ", replacement: " !== ", category: "equality" },
  { token: " !== ", replacement: " === ", category: "equality" },
  { token: " && ", replacement: " || ", category: "logical" },
  { token: " || ", replacement: " && ", category: "logical" },
];

function generateMutants(relFile, source) {
  const mutants = [];
  const seenCode = new Set();
  const masked = maskNonCodeRegions(source);
  const lineStarts = buildLineStarts(source);
  const lines = source.split("\n");

  const addMutant = (line, category, description, mutatedCode) => {
    if (mutatedCode === source || seenCode.has(mutatedCode)) return;
    seenCode.add(mutatedCode);
    mutants.push({
      id: `${relFile}:${mutants.length + 1}`,
      file: relFile,
      line,
      category,
      description,
      snippet: (lines[line - 1] ?? "").trim(),
      code: mutatedCode,
    });
  };

  // 1. Domain-specific semantic mutators
  const semanticRules = SEMANTIC_RULES[relFile] ?? [];
  for (const rule of semanticRules) {
    let idx = source.indexOf(rule.find);
    while (idx !== -1) {
      const line = offsetToLine(lineStarts, idx);
      const mutated =
        source.slice(0, idx) + rule.replace + source.slice(idx + rule.find.length);
      addMutant(line, rule.category, rule.description, mutated);
      idx = source.indexOf(rule.find, idx + rule.find.length);
    }
  }

  // 2. Generic operator mutators (boundary, equality, logical)
  for (const op of OPERATOR_MUTATIONS) {
    let idx = masked.indexOf(op.token);
    while (idx !== -1) {
      const line = offsetToLine(lineStarts, idx);
      const lineText = lines[line - 1] ?? "";
      if (!isTypeOrImportLine(lineText)) {
        const mutated =
          source.slice(0, idx) + op.replacement + source.slice(idx + op.token.length);
        addMutant(
          line,
          op.category,
          `${op.token.trim()} -> ${op.replacement.trim()}`,
          mutated,
        );
      }
      idx = masked.indexOf(op.token, idx + op.token.length);
    }
  }

  // 3. Boolean return literal flips (return true; <-> return false;)
  for (const [from, to] of [
    ["return true;", "return false;"],
    ["return false;", "return true;"],
  ]) {
    let idx = masked.indexOf(from);
    while (idx !== -1) {
      const line = offsetToLine(lineStarts, idx);
      const lineText = lines[line - 1] ?? "";
      if (!isTypeOrImportLine(lineText)) {
        const mutated = source.slice(0, idx) + to + source.slice(idx + from.length);
        addMutant(line, "boolean-return", `${from} -> ${to}`, mutated);
      }
      idx = masked.indexOf(from, idx + from.length);
    }
  }

  // 4. Boolean guard negations on single-line `if (!ident)` / `if (ident)` statements
  const guardPattern = /\bif \(([!]?)([a-zA-Z_$][a-zA-Z0-9_$.]*)\)\s*(?:\{|return|continue|break)/g;
  let match;
  while ((match = guardPattern.exec(masked)) !== null) {
    const bang = match[1];
    const expr = match[2];
    if (expr === "true" || expr === "false") continue;
    const condStart = match.index + "if (".length;
    const condLen = bang.length + expr.length;
    const line = offsetToLine(lineStarts, match.index);
    const lineText = lines[line - 1] ?? "";
    if (isTypeOrImportLine(lineText)) continue;
    const flipped = bang ? expr : `!${expr}`;
    const mutated =
      source.slice(0, condStart) + flipped + source.slice(condStart + condLen);
    addMutant(
      line,
      "guard-negation",
      `if (${bang}${expr}) -> if (${flipped})`,
      mutated,
    );
  }

  return mutants;
}

function runNodeTest(workerDir, testFiles, testNamePattern, timeoutMs) {
  return new Promise((resolve) => {
    const args = [
      "--experimental-strip-types",
      "--test",
      `--test-name-pattern=${testNamePattern}`,
      ...testFiles,
    ];
    const child = spawn(process.execPath, args, {
      cwd: workerDir,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });

    let stdout = "";
    let stderr = "";
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, timeoutMs);

    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });

    child.on("close", (code) => {
      clearTimeout(timer);
      const combined = `${stdout}\n${stderr}`;
      const isSyntaxError =
        /SyntaxError:|ERR_INVALID_TYPESCRIPT_SYNTAX|Unexpected token/.test(combined);
      resolve({
        exitCode: code ?? 1,
        timedOut,
        isSyntaxError,
        stdout,
        stderr,
      });
    });

    child.on("error", (err) => {
      clearTimeout(timer);
      resolve({
        exitCode: 1,
        timedOut: false,
        isSyntaxError: false,
        stdout,
        stderr: `${stderr}\n${String(err)}`,
      });
    });
  });
}

async function copyWorkspaceInto(workerDir) {
  await fs.mkdir(path.join(workerDir, "src"), { recursive: true });
  await fs.copyFile(
    path.join(REPO_ROOT, "package.json"),
    path.join(workerDir, "package.json"),
  );

  const srcDir = path.join(REPO_ROOT, "src");
  const entries = await fs.readdir(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isFile() && entry.name.endsWith(".ts")) {
      await fs.copyFile(
        path.join(srcDir, entry.name),
        path.join(workerDir, "src", entry.name),
      );
    }
  }

  const nmSrc = path.join(REPO_ROOT, "node_modules");
  const nmDst = path.join(workerDir, "node_modules");
  if (fsSync.existsSync(nmSrc)) {
    const linkType = process.platform === "win32" ? "junction" : "dir";
    await fs.symlink(nmSrc, nmDst, linkType);
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const selectedTargets = opts.moduleFilter
    ? TARGETS.filter(
        (t) => t.name === opts.moduleFilter || t.file === opts.moduleFilter,
      )
    : TARGETS;

  if (selectedTargets.length === 0) {
    console.error(`Unknown module filter: ${opts.moduleFilter}`);
    process.exit(2);
  }

  const startedAt = Date.now();
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "opencode-loom-mut-"));

  const cleanupSync = () => {
    try {
      fsSync.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch {
      // Best-effort cleanup on signal
    }
  };
  const onSignal = (sig) => {
    cleanupSync();
    process.exit(sig === "SIGINT" ? 130 : 143);
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);

  try {
    // Load original sources and build mutant list
    const originals = new Map();
    const activeTestFilesByTarget = new Map();
    const allMutants = [];

    for (const target of selectedTargets) {
      const absPath = path.join(REPO_ROOT, target.file);
      const source = await fs.readFile(absPath, "utf8");
      originals.set(target.file, source);

      const existingTestFiles = target.testFiles.filter((tf) =>
        fsSync.existsSync(path.join(REPO_ROOT, tf)),
      );
      activeTestFilesByTarget.set(target.name, existingTestFiles);

      const mutants = generateMutants(target.file, source);
      for (const m of mutants) {
        allMutants.push({ ...m, target });
      }
    }

    // Prepare isolated worker directories
    const workerCount = Math.min(opts.concurrency, Math.max(1, allMutants.length));
    const workerDirs = [];
    for (let i = 0; i < workerCount; i += 1) {
      const dir = path.join(tmpRoot, `worker-${i}`);
      await copyWorkspaceInto(dir);
      workerDirs.push(dir);
    }

    // Baseline check on unmutated code in worker-0
    for (const target of selectedTargets) {
      const testFiles = activeTestFilesByTarget.get(target.name);
      const baseline = await runNodeTest(
        workerDirs[0],
        testFiles,
        target.testNamePattern,
        opts.timeoutMs,
      );
      if (baseline.exitCode !== 0) {
        console.error(
          `Baseline tests failed for ${target.file} (exit=${baseline.exitCode}):\n${baseline.stdout}\n${baseline.stderr}`,
        );
        process.exit(1);
      }
    }

    // Execute mutants concurrently across isolated worker slots
    let nextIdx = 0;
    const results = new Array(allMutants.length);

    const runWorker = async (workerDir) => {
      while (true) {
        const idx = nextIdx;
        nextIdx += 1;
        if (idx >= allMutants.length) return;

        const mutant = allMutants[idx];
        const targetPath = path.join(workerDir, mutant.file);
        const testFiles = activeTestFilesByTarget.get(mutant.target.name);

        await fs.writeFile(targetPath, mutant.code, "utf8");
        const run = await runNodeTest(
          workerDir,
          testFiles,
          mutant.target.testNamePattern,
          opts.timeoutMs,
        );
        // Restore original file in this worker slot immediately
        await fs.writeFile(targetPath, originals.get(mutant.file), "utf8");

        let outcome;
        if (run.isSyntaxError) {
          outcome = "invalid";
        } else if (run.timedOut) {
          outcome = "timeout";
        } else if (run.exitCode !== 0) {
          outcome = "killed";
        } else {
          outcome = "survived";
        }

        results[idx] = {
          id: mutant.id,
          module: mutant.target.name,
          file: mutant.file,
          line: mutant.line,
          category: mutant.category,
          description: mutant.description,
          snippet: mutant.snippet,
          outcome,
        };
      }
    };

    await Promise.all(workerDirs.map((dir) => runWorker(dir)));

    const durationMs = Date.now() - startedAt;
    const perModule = {};
    for (const target of selectedTargets) {
      const modResults = results.filter((r) => r.module === target.name);
      const killed = modResults.filter(
        (r) => r.outcome === "killed" || r.outcome === "timeout",
      ).length;
      const survived = modResults.filter((r) => r.outcome === "survived");
      const invalid = modResults.filter((r) => r.outcome === "invalid");
      const validTotal = modResults.length - invalid.length;
      const score = validTotal === 0 ? 100 : (killed / validTotal) * 100;
      perModule[target.name] = {
        file: target.file,
        total: validTotal,
        killed,
        survivedCount: survived.length,
        invalidCount: invalid.length,
        score: Number(score.toFixed(2)),
        survived,
        invalid,
      };
    }

    const totalInvalid = results.filter((r) => r.outcome === "invalid");
    const totalKilled = results.filter(
      (r) => r.outcome === "killed" || r.outcome === "timeout",
    ).length;
    const totalSurvived = results.filter((r) => r.outcome === "survived");
    const validTotal = results.length - totalInvalid.length;
    const overallScore = validTotal === 0 ? 100 : (totalKilled / validTotal) * 100;
    const roundedScore = Number(overallScore.toFixed(2));
    const belowMinScore = opts.minScore !== null && roundedScore < opts.minScore;

    if (opts.jsonOutput) {
      console.log(
        JSON.stringify(
          {
            durationMs,
            total: validTotal,
            killed: totalKilled,
            survived: totalSurvived.length,
            invalid: totalInvalid.length,
            score: roundedScore,
            ...(opts.minScore !== null ? { minScore: opts.minScore, passed: !belowMinScore } : {}),
            modules: perModule,
          },
          null,
          2,
        ),
      );
      if (belowMinScore) {
        console.error(
          `Mutation score ${roundedScore.toFixed(2)}% is below required minimum ${opts.minScore}%.`,
        );
        process.exitCode = 1;
      }
      return;
    }

    console.log("============================================================");
    console.log("  Mutation Testing Report (opencode-loom core modules)");
    console.log("============================================================");
    for (const target of selectedTargets) {
      const m = perModule[target.name];
      console.log(
        `  ${target.file.padEnd(20)} ${String(m.killed).padStart(3)}/${String(m.total).padEnd(3)} killed  (${m.score.toFixed(2)}%)  survived=${m.survivedCount}${m.invalidCount > 0 ? ` invalid=${m.invalidCount}` : ""}`,
      );
    }
    console.log("------------------------------------------------------------");
    console.log(
      `  TOTAL: ${totalKilled}/${validTotal} killed | ${totalSurvived.length} survived | Mutation Score: ${overallScore.toFixed(2)}%  (${(durationMs / 1000).toFixed(2)}s)`,
    );
    console.log("============================================================");

    if (totalInvalid.length > 0) {
      console.log("\nInvalid (syntax-error) mutants (excluded from score):");
      for (const m of totalInvalid) {
        console.log(`  [INVALID] ${m.file}:${m.line} (${m.category}) ${m.description} :: ${m.snippet}`);
      }
    }

    if (totalSurvived.length > 0) {
      console.log(`\nSurviving mutants (${totalSurvived.length}):`);
      for (const m of totalSurvived) {
        console.log(`  [SURVIVED] ${m.file}:${m.line} (${m.category}) ${m.description}`);
        console.log(`             ${m.snippet}`);
      }
    } else {
      console.log("\nAll mutants killed! 100% mutation score.");
    }

    if (belowMinScore) {
      console.error(
        `\nMutation score ${roundedScore.toFixed(2)}% is below required minimum ${opts.minScore}%.`,
      );
      process.exitCode = 1;
    }
  } finally {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
    await fs.rm(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

await main();
