# opencode-loom

**Weave parallel coding threads from one Project Coordinator — natively inside OpenCode V2 and OpenCode Desktop (Rune).**

[![CI](https://github.com/rechedev9/opencode-loom/actions/workflows/ci.yml/badge.svg)](https://github.com/rechedev9/opencode-loom/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

`opencode-loom` brings the **Projects (Coordinator + Parallel Threads)** workflow directly into OpenCode V2 without forking OpenCode or running a second Electron app:

- **One Coordinator chat per project:** drop bugs, ideas, PR reviews, or multi-part tasks into a single conversation. Quick questions are answered inline; substantial work fans out into parallel worker threads.
- **Native OpenCode Desktop (Rune) UI:** pinned **Projects** sidebar, right-hand **`Hilos | Contexto | Programadas`** overview panel, 1-click embedded thread view with live streaming in the right-hand panel, checklist (`todos`), native **`Chat | Cambios`** diff viewer (`ui.diffView`), and clickable inline thread pills in Coordinator messages.
- **Global Mission Control:** a unified inbox across all projects showing the threads that need your attention, backed by `getWorkspaceOverview` and `project_workspace_overview` (also available in the TUI as **Loom: Mission Control** / `/loom-inbox`).
- **Concurrency queue & dependencies:** per-project `maxConcurrentThreads` queues extra threads until a slot frees up, and threads can wait on prerequisites with `dependsOn`. When threads share a directory (`isolate: false`), a file-collision guard detects overlapping edits before they clobber each other.
- **Snooze, reminders & rate-limit recovery:** defer a thread with `snoozeThread` / `project_snooze_thread` to get reminded later, and let the event loop back off and retry when a provider rate-limits (HTTP `429`).
- **PR Watcher & project templates:** watch linked PRs with their CI and merge status, and start new projects from reusable templates.
- **Security hardening (v0.7):** artifact save/read paths are confined to the project directory (blocking `..`, absolute and symlink escapes), tools enforce the caller's Coordinator/worker role, automatic wake-ups and retries are bounded by anti-loop guards, and `HANDOFF.md` exports redact tokens, API keys, and credential-like values.
- **Closed-loop orchestration (v0.7):** an optional per-project `verifyCommand` gate checks work before `ready_for_review`, failing PR checks trigger CI auto-fix nudges to the owning thread, `dependsOn` threads automatically receive a fan-in of their prerequisites' outcomes, stalled threads auto-escalate `fast → standard → heavy`, and shared-directory collisions come with guided resolution options.
- **Fast state & UI (v0.7):** `ProjectStore` serves reads from an O(1) in-memory cache invalidated on every mutation, Rune updates granular signals instead of re-rendering whole snapshots, and a compact thread-panel mode plus new shortcuts (`Mod+Alt+W` / `F` / `C` / `D`) keep large projects snappy.
- **Formal verification & reliability (v0.8):** pure thread lifecycle FSM (`src/fsm.ts`), exhaustive BFS model checker (24 tests, thousands of states verified), mutation testing enforced in CI (`pnpm run verify:formal`, `>= 90%` threshold, currently **94.24%**), property-based testing (450 randomized ops + 2,000-thread benchmark), deterministic simulation testing, and an AST GUI contract gate — **100 tests** in total.
- **Strict JSON RPC & resilient Rune bridge (v0.8):** recursive strict-JSON sanitization (`src/rpc-sanitize.ts`) prevents HTTP 500 `Expected JSON value` errors, `ProjectStore` adds an O(1) NTFS-backed cache with startup stale-thread reconciliation, and `gui/rpc-bridge.ts` handles revoked `server-rpc` permissions with transient reload retries and an **Abrir Ajustes** CTA.
- **Claude Desktop Projects visual parity (v0.8):** colored sidebar icons with a blue dot, collapsed single-line `Artefactos >`, `Sin actividad · N` group, purple merged PR badges, collapsed `Resuelto · N >` pinned at the bottom, and `resolved` threads excluded from Coordinator `<context>`.
- **Faster Hilos panel & project identity (v0.9):** filter threads (`Todos / Esperando / Trabajando / Con PR / Colisiones`) and sort them (`Recientes / Prioridad / Más antiguos`), hover-revealed quick actions (`revealOnHover`), per-project icon & color rendered across sidebar/header/home, actionable **pending form cards** (`pendingForms` + `replyForm`), a `home.main` projects grid on OpenCode Desktop's home screen, and a `ui.chart` token usage breakdown in Settings.
- **Incremental updates & coalesced writes (v0.9):** `rpc.projects.updated` now carries a sanitized incremental `thread` patch that the Rune GUI applies in place without refetching the project; `ProjectStore.mutateThreadSoft` updates the O(1) cache/index immediately while coalescing NTFS-friendly disk writes until `flush()` (a durable mutation flushes pending soft edits first, so nothing is lost); Coordinator report notifications are batched through `ThreadNotificationBatcher` within `notificationBatchWindowMs` (2500ms in production) while `waiting_on_you` and urgent errors bypass the batch immediately.
- **Session to project in one click:** the session menu includes **Convertir/Mover a proyecto** to adopt an existing session as a Coordinator or thread.
- **Terminal companion (`./tui`):** a lightweight OpenCode TUI plugin that adds **OpenCode Loom** commands to the command palette to browse projects and active threads, open Mission Control, export a handoff, clean up idle threads, create projects, and refresh PR status without leaving the terminal.
- **Local-first & multi-model:** runs on your machine with all your local MCP servers, git hooks, and skills. Route threads by tier (**`fast` / `standard` / `heavy`**, with `standard` defaulting to **`google-ai-plan/gemini-helium`**) or switch any thread's model on the fly, with real per-thread token & cost tracking.
- **Shared memory, context & artifacts:** durable `MEMORY.md` shared across Coordinator and threads, live local file/folder/URL context links, and thread deliverables surfaced in Overview with an embedded viewer (`readArtifactContent`). Export the whole project as `HANDOFF.md` with `exportProjectHandoff`.
- **Optional git worktree isolation:** work in the shared repo by default (`isolate: false`, saving RAM and letting agents see shared code) or isolate colliding edits into per-thread git worktrees (`isolate: true`).

---

## Install

### Option 1: Install from GitHub via OpenCode CLI

```sh
opencode plugin add github:rechedev9/opencode-loom
```

### Option 2: Add directly to `~/.config/opencode/opencode.json(c)`

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    "github:rechedev9/opencode-loom"
  ]
}
```

### Enable the Desktop GUI

In **OpenCode Desktop**, open **Settings → Extensions → Plugins**, approve **OpenCode Projects** (`server-rpc`, `server-write`), and reload if prompted.

---

## Quick Start

1. Open the left sidebar → **Proyectos** → **`+`** (or press `Ctrl/Cmd+P` → **Proyectos: Nuevo proyecto**).
2. Name your project, point it at a local repository, and add standing instructions.
3. Open **⚙ Ajustes** to configure your model tiers (`fast`, `standard`, `heavy`) and inspect token/cost usage.
4. Talk to the Coordinator as your chief of staff — or launch threads manually (`+`), branch side thoughts with `/btw`, fork a thread with `/fork`, or ask the Coordinator to clean up idle threads.
5. Working from the terminal? Run the TUI and open the command palette → **OpenCode Loom** (see [TUI Companion](#tui-companion-tui)).

---

## Key Features

| Area | What it includes |
|---|---|
| **Coordinator & Threads** | `project_spawn_thread`, `project_send_to_thread`, `project_read_thread`, `project_report_status`, `project_resolve_thread`, `project_cleanup_threads`, `project_snooze_thread`, automatic `↩` wake-ups via `ctx.session.synthetic` |
| **Mission Control (v0.6)** | Unified cross-project inbox of threads needing attention (`getWorkspaceOverview`, `project_workspace_overview`), concurrency queue (`maxConcurrentThreads`), dependencies (`dependsOn`), shared-directory collision guard, and `429` rate-limit backoff |
| **Live Thread View (Rune)** | 3-zone layout (slim header + scrollable timeline & checklist + pinned composer), `Chat \| Cambios` native `ui.diffView`, inline `Aprobar / Denegar` permission cards, actionable pending form cards (`pendingForms` / `replyForm`), hover-revealed copy actions (`revealOnHover`), floating `#PR` pill, per-thread model picker |
| **Hilos Filtering, Sorting & Appearance (v0.9)** | Filter by `Todos / Esperando / Trabajando / Con PR / Colisiones`, sort by `Recientes / Prioridad / Más antiguos`, hover-revealed quick actions, per-project icon & color pickers persisted in projects, `home.main` projects card grid, and a `ui.chart` token usage bar chart in Project Settings |
| **Incremental RPC & Coalesced Store (v0.9)** | `rpc.projects.updated` emits a sanitized `thread` patch applied in place, `ProjectStore.mutateThreadSoft` + `flush()` coalesce high-frequency writes with immediate O(1) cache/index updates and durable-before-timer safety, and `ThreadNotificationBatcher` batches Coordinator reports (`notificationBatchWindowMs`, immediate bypass for `waiting_on_you`/urgent errors) |
| **Model Routing & Usage** | Per-project `fast` / `standard` / `heavy` model tiers (`standard` defaults to `google-ai-plan/gemini-helium`), automatic tier escalation on stuck/failed threads (v0.7), Coordinator vs thread default models, live token & USD usage breakdown (`getProjectUsage`) with a per-thread `ui.chart` and tier summary |
| **Security & Guardrails (v0.7–0.8)** | Project-confined artifact paths, role checks on tools, anti-loop bounds on automatic wake-ups/retries, secret redaction in `HANDOFF.md`, strict JSON RPC sanitization (`src/rpc-sanitize.ts`), and resilient `server-rpc` revocation recovery with **Abrir Ajustes** CTA |
| **Formal Verification (v0.8)** | **108 tests** including pure FSM (`src/fsm.ts`), exhaustive BFS model checker (24 tests), property-based testing (450 ops + 2,000-thread benchmark), deterministic simulation testing, AST GUI contract gate, and CI mutation testing (`>= 90%`, currently `94.24%`) |
| **Orchestration (v0.7)** | `verifyCommand` gate, CI auto-fix for failing linked PRs, automatic fan-in into `dependsOn` threads, guided collision resolution |
| **Context, Memory & Artifacts** | Live `<context>` injection (`ctx.session.instructions.entry.put`), shared `MEMORY.md`, interactive `Contexto` links opened via `Workspace`, `project_save_artifact`, embedded artifact viewer (`readArtifactContent`), and `HANDOFF.md` export (`exportProjectHandoff`) |
| **Decisions, Automations & Cross-Project** | `project_ask_decision` (`ctx.session.form`), `Programadas` tab & `project_schedule_task` (`ctx.experimental.automation`), `project_message_project`, desktop notifications & taskbar badge (`App.SetBadge`) |
| **PR Watcher, Templates & Session Menu** | Linked PRs with CI and merge state, reusable project templates, and the **Convertir/Mover a proyecto** action in the session menu |
| **TUI Companion (`./tui`)** | Command-palette actions and slash commands powered by `ProjectsRpc` via `@opencode/plugin/tui` |

---

## Shortcuts & Slash Commands

- `Ctrl/Cmd + Shift + P` — Toggle the right-hand **Hilos** panel
- `Mod + Alt + W` — Toggle the right-hand **Hilos** panel (`Mod` is `Ctrl` on Windows/Linux, `Cmd` on macOS)
- `Mod + Alt + F` — Fork the current thread
- `Mod + Alt + C` — Toggle compact mode for the thread view
- `Mod + Alt + D` — Open the **Cambios** (diff) view
- `/new-project` — Open the New Project dialog
- `/btw <task>` — Spin a side task into its own parallel thread without derailing the current chat
- `/fork [note]` — Fork the current thread/session into a new parallel thread

---

## Migrating from Claude Projects

Already organize work as a **Claude Project** with custom instructions, knowledge files, and a main chat? Here is the short map to `opencode-loom`:

| Claude Projects | `opencode-loom` |
|---|---|
| Project + custom instructions | Project + standing instructions (`project` → **⚙ Ajustes**) |
| Project knowledge / files | `Contexto` links (local files, folders, URLs) + shared `MEMORY.md` |
| Main project chat | **Project Coordinator** chat |
| Separate chats for sub-tasks | Parallel worker **threads** (`project_spawn_thread`, `/btw`, `/fork`) |
| Copy-pasting results between chats | `dependsOn` fan-in, inline thread pills, linked PRs, and thread deliverables in **Overview** |
| "Where did I leave off?" | `HANDOFF.md` export (`exportProjectHandoff`) and **Mission Control** (`/loom-inbox`) |

To adopt work you already started in Claude, copy your project instructions into **⚙ Ajustes**, add your reusable files under **Contexto**, move durable facts into `MEMORY.md`, then drop the current task into the Coordinator chat. You can also adopt an existing OpenCode session via **Convertir/Mover a proyecto** in the session menu instead of starting from scratch.

---

## TUI Companion (`./tui`)

`opencode-loom` also ships a lightweight terminal companion exported as `./tui`. When the plugin package is installed, OpenCode discovers that entrypoint automatically and registers the **OpenCode Loom** group in the TUI command palette.

| Command | What it does |
|---|---|
| **Loom: Proyectos e hilos activos** (`/loom-projects`) | Lists projects and their active threads; selecting one jumps to its Coordinator or thread session |
| **Loom: Mission Control** (`/loom-inbox`) | Shows the global overview of every project and highlights the threads waiting for attention; selecting one opens its session |
| **Loom: Exportar handoff** (`/loom-handoff`) | Generates a `HANDOFF.md` summary for a chosen project via `exportProjectHandoff` and shows the suggested filename and a preview to save |
| **Loom: Limpiar hilos inactivos** (`/loom-cleanup`) | Resolves or deletes `idle`/`resolved` threads older than 24 hours from a chosen project |
| **Loom: Nuevo proyecto rápido** (`/loom-new`) | Prompts for name, goal, and directory, creates the project, and offers to open its Coordinator |
| **Loom: Refrescar estado de PRs** | Re-reads every thread with a linked PR from the server and lets you open the thread session or copy its PR URL |

The companion talks only to the existing `ProjectsRpc` contract (`listProjects`, `getProject`, `createProject`, `cleanupThreads`, `getWorkspaceOverview`, `exportProjectHandoff`), so it stays in sync with the server plugin and the Desktop GUI.

---

## Development

Requires **Node.js 22+** (CI tests Node 22 and 24 on Ubuntu and Windows), **pnpm**, and **OpenCode V2 (`2.6.x`)**. The `test` script passes `--experimental-strip-types` explicitly so TypeScript tests run on both Node 22 and Node 24+; on Windows CI the matrix also sets `NODE_OPTIONS=--experimental-strip-types` for Node 22 and runs `pnpm pack --dry-run` to validate the published package.

```sh
git clone https://github.com/rechedev9/opencode-loom.git
cd opencode-loom
pnpm install
pnpm run check
pnpm run verify:formal
```

`pnpm run check` runs server typecheck, GUI typecheck, and all **108** unit/integration/formal tests. `pnpm run verify:formal` additionally runs mutation testing (`node scripts/mutation-test.mjs --min-score 90`, currently **94.24%**), which is also enforced in CI on `ubuntu-latest` / Node 24.

To test a local checkout in OpenCode Desktop, add the local directory URI to `~/.config/opencode/opencode.json(c)`:

```jsonc
{
  "plugins": [
    "file:///path/to/opencode-loom"
  ]
}
```

See [docs/architecture.md](docs/architecture.md) for the internal server, RPC, and Rune GUI module layout, and [AGENTS.md](AGENTS.md) for coding conventions.

---

## License

MIT — see [LICENSE](LICENSE).
