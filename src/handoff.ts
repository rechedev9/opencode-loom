import { redactSensitiveText } from "./security.ts";
import type { ProjectRecord, ThreadRecord } from "./types.ts";

function formatSafeIsoDate(timestamp: number): string | undefined {
  if (!Number.isFinite(timestamp)) return undefined;
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return undefined;
  return date.toISOString();
}

function formatThreadLine(thread: ThreadRecord): string {
  const details: string[] = [];
  if (thread.subtitle.trim()) {
    details.push(thread.subtitle.trim());
  }
  if (thread.waitingReason?.trim()) {
    details.push(`Motivo: ${thread.waitingReason.trim()}`);
  }
  if (thread.status === "snoozed" && thread.snoozeNote?.trim()) {
    details.push(`Recordatorio: ${thread.snoozeNote.trim()}`);
  }
  if (thread.status === "snoozed" && thread.snoozedUntil !== undefined) {
    const wakeIso = formatSafeIsoDate(thread.snoozedUntil);
    if (wakeIso) {
      details.push(`Despierta: ${wakeIso}`);
    }
  }
  if (thread.dependsOn && thread.dependsOn.length > 0) {
    details.push(`Depende de: ${thread.dependsOn.join(", ")}`);
  }
  if (thread.branch?.trim()) {
    details.push(`Rama: \`${thread.branch.trim()}\``);
  }
  if (thread.worktreeDirectory?.trim()) {
    details.push(`Worktree: \`${thread.worktreeDirectory.trim()}\``);
  }
  if (thread.prUrl?.trim()) {
    const prMeta = thread.prInfo
      ? ` (${thread.prInfo.state}, CI: ${thread.prInfo.checkStatus})`
      : "";
    details.push(`PR: ${thread.prUrl.trim()}${prMeta}`);
  }

  const suffix = details.length > 0 ? ` — ${details.join(" | ")}` : "";
  const lines = [`- **[${thread.status}] ${thread.title}** (\`${thread.id}\`)${suffix}`];
  if (thread.lastReportedSummary?.trim()) {
    lines.push(`  - Resumen: ${thread.lastReportedSummary.trim()}`);
  }
  return lines.join("\n");
}

function appendThreadGroup(
  lines: string[],
  heading: string,
  items: readonly ThreadRecord[],
): void {
  if (items.length === 0) return;
  lines.push(`### ${heading} (${items.length})`);
  for (const thread of items) {
    lines.push(formatThreadLine(thread));
  }
  lines.push("");
}

export function buildProjectHandoffMarkdown(
  project: ProjectRecord,
  threads: readonly ThreadRecord[],
  now: number = Date.now(),
): string {
  const generatedIso = formatSafeIsoDate(now) ?? new Date().toISOString();
  const lines: string[] = [
    `# HANDOFF: ${project.name}`,
    "",
    `- **Project ID:** \`${project.id}\``,
    `- **Directorio:** \`${project.directory}\``,
    `- **Generado:** ${generatedIso}`,
    "",
    "## Objetivo",
    project.goal.trim() || "_Sin objetivo definido._",
    "",
  ];

  if (project.instructions.trim()) {
    lines.push("## Instrucciones", project.instructions.trim(), "");
  }

  lines.push("## Memoria compartida");
  if (project.memory.length === 0) {
    lines.push("_Sin entradas de memoria._");
  } else {
    for (const entry of project.memory) {
      lines.push(`- **${entry.key}**: ${entry.content}`);
    }
  }
  lines.push("");

  const waiting = threads.filter((t) => t.status === "waiting_on_you");
  const review = threads.filter((t) => t.status === "ready_for_review");
  const active = threads.filter((t) => t.status === "working" || t.status === "landing");
  const queued = threads.filter((t) => t.status === "queued" || t.status === "snoozed");
  const rest = threads.filter((t) => t.status === "idle" || t.status === "resolved");

  lines.push("## Hilos");
  if (threads.length === 0) {
    lines.push("_No hay hilos registrados en este proyecto._", "");
  } else {
    lines.push("");
    appendThreadGroup(lines, "Bloqueados / Esperando respuesta", waiting);
    appendThreadGroup(lines, "En revisión (PR)", review);
    appendThreadGroup(lines, "Activos", active);
    appendThreadGroup(lines, "En cola / Pospuestos", queued);
    appendThreadGroup(lines, "Inactivos / Resueltos", rest);
  }

  lines.push("## Contexto vinculado");
  if (project.contextItems.length === 0) {
    lines.push("_Sin elementos de contexto vinculados._");
  } else {
    for (const item of project.contextItems) {
      lines.push(`- [${item.kind}] **${item.label}**: \`${item.target}\``);
    }
  }
  lines.push("");

  lines.push("## Artefactos");
  if (project.artifacts.length === 0) {
    lines.push("_Sin artefactos registrados._");
  } else {
    for (const artifact of project.artifacts) {
      lines.push(`- **${artifact.title}** (\`${artifact.path}\`): ${artifact.summary}`);
    }
  }

  return redactSensitiveText(`${lines.join("\n").trimEnd()}\n`);
}
