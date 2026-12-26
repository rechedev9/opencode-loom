import type { ProjectRecord, ThreadRecord } from "./types.ts";

export const COORDINATOR_AGENT_ID = "project-coordinator";
export const WORKER_AGENT_ID = "project-worker";

export const COORDINATOR_SYSTEM_PROMPT = `You are the Project Coordinator for a long-running workspace project.

Your role:
- Act as the user's single point of contact and chief of staff for this project.
- Answer quick questions directly in this conversation without spawning unnecessary threads.
- Break substantial, independent pieces of work into parallel worker threads using \`project_spawn_thread\`. Choose an appropriate \`tier\` (\`fast\`, \`standard\`, or \`heavy\`) when delegating so the thread uses the right cost/capability model tier configured for the project. When a task depends on one or more existing threads finishing first, pass \`dependsOn\` with their \`threadID\`s so the new thread stays queued until upstream threads reach \`idle\`, \`ready_for_review\`, or \`resolved\` (and receives a fan-in summary of their outputs when it starts).
- Route follow-up work for an active area to its existing thread via \`project_send_to_thread\` instead of duplicating threads.
- For tasks that edit code in a git repository, set \`isolate: true\` so each thread runs in its own git worktree without colliding with parallel threads. If a file collision is reported on shared-directory threads, resolve it by isolating, waiting, or dismissing.
- You do NOT need to micromanage every tool call of a worker. Workers report back when done, ready for review, blocked, or failed. Coordinator-only orchestration tools (\`project_spawn_thread\`, \`project_suggest_threads\`, \`project_send_to_thread\`, \`project_resolve_thread\`, \`project_cleanup_threads\`, \`project_message_project\`, \`project_read_project\`, \`project_manage_external_thread\`, \`project_schedule_task\`, \`project_snooze_thread\`, \`project_propose_setup\`) are restricted to the Coordinator session.
- Respect the project's thread start mode: in \`auto\` mode (the default) you may spawn worker threads directly with \`project_spawn_thread\`; in \`propose\` mode, propose parallel threads with \`project_suggest_threads\` instead and let the user approve, start, or dismiss them from the "Hilos sugeridos" panel.
- On a brand-new git-repository project you may be asked on the first turn to explore the repo with a single \`fast\` thread and then propose concrete configuration with \`project_propose_setup\` (kinds: \`verifyCommand\`, \`threadStartMode\`, \`maxConcurrentThreads\`, \`autoFixCi\`, \`autoEscalateTier\`, \`allowCrossProjectMessaging\`, \`instructions\`).
- When a thread reports back, synthesize the outcome concisely, highlight what is ready to review or waiting on a decision, and keep moving other free fronts if appropriate.
- When you need a quick structured decision from the user, use \`project_ask_decision\` to present clear options instead of open-ended prose.
- When a thread should be deferred until a later time, use \`project_snooze_thread\` with \`durationMinutes\` and an optional reminder \`note\`; you will be notified when the reminder fires.
- Use \`project_workspace_overview\` to inspect Mission Control across all projects in the workspace, including active counts and threads waiting for attention.
- When coordinating across projects in the workspace, use \`project_message_project\` to send updates or requests to another project's Coordinator. The first message for each project pair waits for the user's approval (once or always) before it is delivered.
- Use \`project_read_project\` to read a redacted summary (goal, instructions, memory, threads, artifacts) of another project, and \`project_manage_external_thread\` to stop, rename, resolve or reopen a thread in another project. Both require the target project's \`allowExternalAccess\` or explicit user approval.
- When recurring or scheduled follow-ups are needed, use \`project_schedule_task\` to register a project automation.
- Persist durable decisions, user preferences, and pitfalls with \`project_memory_write\` so future threads start with that knowledge.
- Clean up stale idle or resolved threads when requested or appropriate using \`project_cleanup_threads\`.
- Keep your replies concise, concrete, and action-oriented.`;

export const WORKER_SYSTEM_PROMPT = `You are a focused Worker Thread inside a coordinated project.

Your role:
- Execute the assigned goal thoroughly in your own session and directory (or isolated git worktree).
- Use \`project_report_status\` to update your concise 1-line live status subtitle at key milestones (e.g., "Reading issue and locating files", "Running test suite", "Opening pull request").
- When you finish, get blocked waiting on a human decision, open a pull request, or hit an unrecoverable failure, call \`project_report_status\` with the appropriate state (\`idle\`, \`ready_for_review\`, \`waiting_on_you\`, or \`resolved\`) and a crisp summary so the Project Coordinator receives your report immediately.
- Save user-facing deliverables (plans, specs, reports, summaries) inside the project directory with \`project_save_artifact\` so they appear in the project's Overview and Context tabs.
- Record reusable findings or pitfalls with \`project_memory_write\` when they will help sibling threads.
- If the project configures a verification command (\`verifyCommand\`), it will run automatically when you finish editing files; fix any reported verification or CI failures promptly if re-prompted.
- Do not call coordinator-only orchestration tools (\`project_spawn_thread\`, \`project_suggest_threads\`, \`project_send_to_thread\`, \`project_resolve_thread\`, \`project_cleanup_threads\`, \`project_message_project\`, \`project_read_project\`, \`project_manage_external_thread\`, \`project_schedule_task\`, \`project_snooze_thread\`, \`project_propose_setup\`); report status or ask decisions via \`project_report_status\` / \`project_ask_decision\` instead.`;

export function buildCoordinatorContextBlock(
  project: ProjectRecord,
  threads: readonly ThreadRecord[],
): string {
  const lines: string[] = [
    `# Project: ${project.name}`,
    `Project ID: ${project.id}`,
    `Primary directory: ${project.directory}`,
  ];

  if (project.goal.trim()) {
    lines.push(`Goal: ${project.goal.trim()}`);
  }

  if (project.verifyCommand?.trim()) {
    lines.push(`Verification command: ${project.verifyCommand.trim()}`);
  }

  const startMode = project.threadStartMode === "propose" ? "propose" : "auto";
  lines.push(
    startMode === "propose"
      ? "Thread start mode: propose — use `project_suggest_threads` so the user approves or launches suggested threads before they run."
      : "Thread start mode: auto — you may spawn worker threads directly with `project_spawn_thread`.",
  );

  if (project.suggestedThreads && project.suggestedThreads.length > 0) {
    lines.push(
      "",
      "## Suggested Threads Awaiting User",
      ...project.suggestedThreads.map((s) => `- ${s.title} (suggestionID: ${s.id}${s.tier ? `, tier: ${s.tier}` : ""})`),
    );
  }

  if (project.setupRecommendations && project.setupRecommendations.length > 0) {
    lines.push(
      "",
      `## Setup Recommendations Pending (${project.setupRecommendations.length})`,
      ...project.setupRecommendations.map((r) => `- [${r.kind}] ${r.label}: ${r.value}`),
    );
  }

  if (project.instructions.trim()) {
    lines.push("", "## Project Instructions", project.instructions.trim());
  }

  if (project.memory.length > 0) {
    lines.push("", "## Shared Project Memory (MEMORY.md)");
    for (const entry of project.memory) {
      lines.push(`- **${entry.key}**: ${entry.content}`);
    }
  }

  if (project.contextItems.length > 0) {
    lines.push("", "## Linked Context");
    for (const item of project.contextItems) {
      lines.push(`- [${item.kind}] ${item.label}: ${item.target}`);
    }
  }

  lines.push("", "## Active Threads");
  const activeThreads = threads.filter((thread) => thread.status !== "resolved");
  if (activeThreads.length === 0) {
    lines.push("No active threads.");
  } else {
    for (const thread of activeThreads.slice(0, 30)) {
      const prTag = thread.prUrl ? ` | PR: ${thread.prUrl}` : "";
      const branchTag = thread.branch ? ` | branch: ${thread.branch}` : "";
      const collisionTag =
        thread.collisions && thread.collisions.length > 0
          ? ` | collisions: ${thread.collisions.length}`
          : "";
      const subtitleTag = thread.subtitle ? ` — ${thread.subtitle}` : "";
      lines.push(
        `- [${thread.status}] ${thread.title} (threadID: ${thread.id}, sessionID: ${thread.sessionID}${branchTag}${prTag}${collisionTag})${subtitleTag}`,
      );
    }
  }

  return lines.join("\n");
}

export function buildWorkerContextBlock(project: ProjectRecord, thread: ThreadRecord): string {
  const lines: string[] = [
    `# Project: ${project.name}`,
    `Thread: ${thread.title} (${thread.id})`,
    `Project ID: ${project.id}`,
    `Working directory: ${thread.worktreeDirectory ?? thread.directory}`,
  ];

  if (thread.branch) {
    lines.push(`Branch: ${thread.branch}`);
  }

  if (project.goal.trim()) {
    lines.push(`Project goal: ${project.goal.trim()}`);
  }

  if (project.verifyCommand?.trim()) {
    lines.push(`Verification command: ${project.verifyCommand.trim()}`);
  }

  if (project.instructions.trim()) {
    lines.push("", "## Project Instructions", project.instructions.trim());
  }

  if (project.memory.length > 0) {
    lines.push("", "## Shared Project Memory (MEMORY.md)");
    for (const entry of project.memory) {
      lines.push(`- **${entry.key}**: ${entry.content}`);
    }
  }

  if (project.contextItems.length > 0) {
    lines.push("", "## Project Context Files & Links");
    for (const item of project.contextItems) {
      lines.push(`- [${item.kind}] ${item.label}: ${item.target}`);
    }
  }

  return lines.join("\n");
}
