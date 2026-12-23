# Architecture

`opencode-loom` is packaged as a single OpenCode V2 plugin with three coordinated entrypoints declared in `package.json`:

- `.` → `src/index.ts` (OpenCode V2 server plugin)
- `./rpc` → `src/rpc.ts` (shared typed RPC & event contract)
- `./gui-experimental` → `gui/plugin.toml` (native OpenCode Desktop / Rune GUI plugin)

## Server Layer (`src/`)

1. **State (`src/store.ts`)**: persists all projects and threads in `~/.config/opencode/opencode-projects-state.json` using serialized atomic temp-file renames with Windows `EPERM` retries. Every project and thread update runs inside `#mutate` (`mutateProject`, `mutateThread`, `deleteThreads`) to prevent lost updates across concurrent hooks and events. In v0.7, `ProjectStore` keeps an in-memory O(1) cache/index of projects and threads that is updated in lockstep and invalidated/rebuilt on every `#mutate`, so hot-path reads no longer rescan the state file.
2. **Agents & Context (`src/prompts.ts`, `src/index.ts`)**: registers `project-coordinator` (`mode: "primary"`) and `project-worker` (`mode: "subagent"`). Live state—project instructions, `MEMORY.md`, linked context, and active thread summaries—is injected into sessions via `ctx.session.instructions.entry.put` without polluting chat history.
3. **Orchestration Loop (`src/index.ts`)**:
   - `project_spawn_thread` resolves model selection (`explicit > modelTiers[tier] > threadModel`), optionally creates a git worktree (`isolate: true`), spawns a worker session, records `launchedByMessageID`, and triggers the initial prompt.
   - **Concurrency queue & dependencies (v0.6):** each project caps simultaneously running threads via `maxConcurrentThreads`; extra threads wait in a queue and start automatically as slots free up. Threads can also declare `dependsOn` on other threads so they only start once their prerequisites resolve. In v0.7, a dependent thread automatically receives a **fan-in** of its prerequisites' outcomes/summaries (fan-in), and self/circular dependencies stay rejected.
   - **Shared-directory collision guard (v0.6):** when threads share the working directory (`isolate: false`), `project_spawn_thread` and the execution hooks detect overlapping file edits and warn/block to prevent clobbering each other's work. In v0.7, collisions carry **guided resolution** options (wait or serialize with `dependsOn`, isolate into a worktree, or reassign the file) instead of only a warning.
   - **Snooze & rate-limit handling (v0.6):** `project_snooze_thread` and `snoozeThread` defer a thread and schedule a reminder; the event loop detects provider rate limits (HTTP `429`), backs off, and marks the affected thread for retry.
   - **Verification, auto-fix & escalation (v0.7):** an optional per-project `verifyCommand` acts as a gate before a thread reports `ready_for_review`; the PR Watcher turns failing CI on a linked PR into a bounded auto-fix nudge to the owning thread; and threads that fail or stall can automatically escalate their model tier (`fast → standard → heavy`).
   - `ctx.event.subscribe` (guarded per workspace directory and reconnected with exponential backoff) tracks `working`, `waiting_on_you`, `ready_for_review`, `idle`, and `resolved` transitions and wakes the Coordinator via `ctx.session.synthetic({ resume: true })`.
   - `ctx.tool.hook("execute.before" / "execute.after")` derives live 1-line subtitles and detects GitHub PR URLs automatically.
4. **RPC Surface (`src/rpc.ts`)**: exposes `listProjects`, `getProject`, `createProject`, `updateProject`, `deleteProject`, `spawnThread`, `sendToThread`, `stopThread`, `setThreadStatus`, `setThreadModel`, `getThreadTimeline`, `replyPermission`, `replyForm`, `adoptSession`, `cleanupThreads`, `writeMemory`, `deleteMemory`, `addContextItem`, `removeContextItem`, `getProjectUsage`, `listAutomations`, `createAutomation`, `deleteAutomation`, `getWorkspaceOverview` (global Mission Control summary across all projects and threads needing attention), `snoozeThread`, `readArtifactContent` (reads a deliverable's content for the embedded viewer), and `exportProjectHandoff` (builds the `HANDOFF.md` markdown and suggested filename), plus live `rpc.projects.updated` events.

## Rune Desktop GUI Layer (`gui/`)

Runs natively inside OpenCode Desktop's Psychoscript host (contract `1.23`, zero Electron wrapper):

- `gui/init.ts` — wires host services (`Server`, `Sessions`, `Tabs`, `Layout`, `Models`, `Diff`, `Workspace`, `Notifications`, `Dialog`, `Menu`, `App`), reactive signals, taskbar badge, and event subscriptions. In v0.7, updates flow through **granular signals** (per-project/thread/per-panel revisions) rather than a single global snapshot version, so an event only re-renders the views it touches; a **compact mode** toggles denser spacing for the thread panel, and keyboard shortcuts `Mod+Alt+W` / `F` / `C` / `D` toggle the Hilos panel, fork the current thread, toggle compact mode, and open the Cambios diff view.
- `gui/sidebar.ts` — renders the pinned **Proyectos** section (`sidebar.section`) with per-project action menus.
- `gui/footer.ts` — renders clickable inline thread chips (`session.message.footer`) beneath Coordinator messages.
- `gui/thread-view.ts` — renders the `Hilos` list (collapsible status groups, inline `Aprobar / Denegar` permissions, cleanup actions) and the 3-zone embedded thread view (`Chat | Cambios` with native `ui.diffView`, live checklist, floating `#PR` pill, pinned composer, and model picker).
- `gui/context-view.ts` — renders the interactive `Contexto` and `Programadas` tabs.
- `gui/settings.ts` — renders the Project Settings modal (instructions, model tiers, cross-project messaging, shared memory, and live token/cost usage).

## Global Mission Control & Artifacts (v0.6)

- **Mission Control inbox:** a unified view across every project showing threads that are waiting on you, ready for review, or otherwise need attention. It is surfaced both in the Desktop GUI and in the TUI (`/loom-inbox`), backed by `getWorkspaceOverview` and the `project_workspace_overview` tool.
- **Embedded artifact viewer:** thread deliverables saved with `project_save_artifact` can be read in-place through `readArtifactContent`, without leaving the app.
- **Handoff export:** `exportProjectHandoff` (and TUI `/loom-handoff`) generates a `HANDOFF.md` summary of the project's state, active threads, and pending decisions so work can be resumed elsewhere.
- **Thread lifecycle helpers:** `snoozeThread` / `project_snooze_thread` defer threads with reminders, while concurrency limits, `dependsOn` dependencies, and shared-directory collision guards keep parallel work predictable.

## Security Hardening & Reliability (v0.7)

- **Artifact path containment:** `project_save_artifact` and `readArtifactContent` resolve paths against the project directory and reject any path that escapes it (`..` traversal, absolute paths outside the project, and symlink escapes).
- **Tool role enforcement:** tool handlers verify that the calling session matches the tool's role (Coordinator-only tools cannot be invoked from worker threads, and vice versa), returning a clear error instead of acting on the wrong session.
- **Anti-loop guards:** automatic Coordinator wake-ups, CI auto-fix nudges, and retry/escalation cycles are deduplicated per turn and capped, so an echoing or repeatedly failing thread cannot spin the event loop.
- **Secret redaction in `HANDOFF.md`:** `exportProjectHandoff` scrubs tokens, API keys, `Bearer` headers, and credential-like values before rendering the handoff markdown, so exported artifacts are safe to share.

## Performance & CI (v0.7)

- **O(1) `ProjectStore` reads:** the store keeps a synchronized in-memory cache of projects and threads, invalidated inside `#mutate`; `getProject`, `listProjects`, and thread lookups no longer re-read or scan the full state on every call.
- **Granular Rune signals:** the GUI's reactivity keys are scoped per panel/project/thread, reducing full-panel rebuilds during streaming and background events.
- **CI matrix:** `.github/workflows/ci.yml` validates `pnpm run check` on `ubuntu-latest` and `windows-latest` with Node 22 and Node 24 (`fail-fast: false`). Node 22 receives `NODE_OPTIONS=--experimental-strip-types` when needed (and `package.json`'s `test` script passes `--experimental-strip-types` explicitly for compatibility with both Node 22 and Node 24+). A final `pnpm pack --dry-run` step verifies the published package contents before release.
