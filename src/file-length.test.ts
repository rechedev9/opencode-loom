import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const MAX_LINES = 1000;
const SCANNED_ROOTS = ["src", "gui"];

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

interface SourceFileEntry {
  readonly relPath: string;
  readonly lines: number;
}

function countLines(source: string): number {
  if (source.length === 0) return 0;
  const lines = source.split(/\r?\n/);
  if (lines.at(-1) === "") lines.pop();
  return lines.length;
}

function listNonTestTypeScriptFiles(rootName: string): string[] {
  const dirPath = path.join(repoRoot, rootName);
  return fs
    .readdirSync(dirPath)
    .filter((name) => name.endsWith(".ts"))
    .filter((name) => name.endsWith(".test.ts") === false)
    .sort();
}

function collectSourceEntries(): SourceFileEntry[] {
  const entries: SourceFileEntry[] = [];
  for (const rootName of SCANNED_ROOTS) {
    for (const name of listNonTestTypeScriptFiles(rootName)) {
      const fullPath = path.join(repoRoot, rootName, name);
      const source = fs.readFileSync(fullPath, "utf8");
      entries.push({ relPath: `${rootName}/${name}`, lines: countLines(source) });
    }
  }
  return entries;
}

test("file-length gate: no non-test src/*.ts or gui/*.ts exceeds 1000 lines", () => {
  const entries = collectSourceEntries();
  assert.ok(entries.length > 0, "expected to scan at least one source file");

  const violations = entries
    .filter((entry) => entry.lines > MAX_LINES)
    .map((entry) => `${entry.relPath}: ${entry.lines} lines (max ${MAX_LINES})`);

  assert.deepEqual(
    violations,
    [],
    `Source files exceeding ${MAX_LINES} lines (split them; no exceptions allowed):\n${violations.join("\n")}`,
  );
});
