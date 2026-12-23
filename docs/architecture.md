# Architecture

`opencode-loom` is packaged as a single OpenCode V2 plugin with three coordinated entrypoints declared in `package.json`:

- `.` → `src/index.ts` (OpenCode V2 server plugin)
- `./rpc` → `src/rpc.ts` (shared typed RPC & event contract)
- `./gui-experimental` → `gui/plugin.toml` (native OpenCode Desktop / Rune GUI plugin)

## Server Layer (`src/`)

1. **State (`src/store.ts`)**: persists all projects and threads in `~/.config/opencode/opencode-projects-state.json` using serialized atomic temp-file renames with Windows `EPERM` retries. Every project and thread update runs inside `#mutate` (`mutateProject`, `mutateThread`, `deleteThreads`) to prevent lost updates across concurrent hooks and events.
2. **Agents & Context (`src/prompts.ts`, `src/index.ts`)**: registers `project-coordinator` (`mode: "primary"`) and `project-worker` (`mode: "subagent"`). Live state—project instructions, `MEMORY.md`, linked context, and active thread summaries—is injected into sessions via `ctx.session.instructions.entry.put` without polluting chat history.
3. **Orchestration Loop (`src/index.ts`)**:
   - `project_spawn_thread` resolves model selection (`explicit > modelTiers[tier] > threadModel`), optionally creates a git worktree (`isolate: true`), spawns a worker session, records `launchedByMessageID`, and triggers the initial prompt.
   - `ctx.event.subscribe` (guarded per workspace directory and reconnected with exponential backoff) tracks `working`, `waiting_on_you`, `ready_for_review`, `idle`, and `resolved` transitions and wakes the Coordinator via `ctx.session.synthetic({ resume: true })`.
   - `ctx.tool.hook("execute.before" / "execute.after")` derives live 1-line subtitles and detects GitHub PR URLs automatically.
4. **RPC Surface (`src/rpc.ts`)**: exposes `listProjects`, `getProject`, `createProject`, `updateProject`, `deleteProject`, `spawnThread`, `sendToThread`, `stopThread`, `setThreadStatus`, `setThreadModel`, `getThreadTimeline`, `replyPermission`, `replyForm`, `adoptSession`, `cleanupThreads`, `writeMemory`, `deleteMemory`, `addContextItem`, `removeContextItem`, `getProjectUsage`, `listAutomations`, `createAutomation`, and `deleteAutomation`, plus live `rpc.projects.updated` events.

## Rune Desktop GUI Layer (`gui/`)

Runs natively inside OpenCode Desktop's Psychoscript host (contract `1.23`, zero Electron wrapper):

- `gui/init.ts` — wires host services (`Server`, `Sessions`, `Tabs`, `Layout`, `Models`, `Diff`, `Workspace`, `Notifications`, `Dialog`, `Menu`, `App`), reactive signals, taskbar badge, and event subscriptions.
- `gui/sidebar.ts` — renders the pinned **Proyectos** section (`sidebar.section`) with per-project action menus.
- `gui/footer.ts` — renders clickable inline thread chips (`session.message.footer`) beneath Coordinator messages.
- `gui/thread-view.ts` — renders the `Hilos` list (collapsible status groups, inline `Aprobar / Denegar` permissions, cleanup actions) and the 3-zone embedded thread view (`Chat | Cambios` with native `ui.diffView`, live checklist, floating `#PR` pill, pinned composer, and model picker).
- `gui/context-view.ts` — renders the interactive `Contexto` and `Programadas` tabs.
- `gui/settings.ts` — renders the Project Settings modal (instructions, model tiers, cross-project messaging, shared memory, and live token/cost usage).
