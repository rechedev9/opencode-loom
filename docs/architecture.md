# Architecture

`opencode-loom` is packaged as a single OpenCode V2 plugin (version `0.10.0`, aligned with `gui/plugin.toml`) with four coordinated entrypoints declared in `package.json`:

- `.` → `src/index.ts` (OpenCode V2 server plugin)
- `./rpc` → `src/rpc.ts` (shared typed RPC & event contract)
- `./tui` → `src/tui.ts` (lightweight OpenCode TUI companion)
- `./gui-experimental` → `gui/plugin.toml` (native OpenCode Desktop / Rune GUI plugin)

## Server Layer (`src/`)

1. **State & Strict JSON (`src/store.ts`, `src/rpc-sanitize.ts`)**: persists all projects and threads in `~/.config/opencode/opencode-projects-state.json` using serialized atomic temp-file renames with Windows `EPERM` retries. Every project and thread update runs inside `#mutate` (`mutateProject`, `mutateThread`, `deleteThreads`) to prevent lost updates across concurrent hooks and events. `ProjectStore` maintains an in-memory O(1) NTFS-backed cache/index updated in lockstep on every `#mutate`, reconciles stale in-flight threads on startup after restarts, and uses `src/rpc-sanitize.ts` (`stripUndefinedJson`, `assertStrictJsonValue`) so RPC handlers never emit `undefined` own properties (avoiding Effect Schema HTTP 500 `Expected JSON value` errors). In v0.9, `mutateThreadSoft` updates the cache and indices immediately while coalescing high-frequency disk writes until `flush()`; durable mutations flush pending soft edits first so no update can be lost if a durable write arrives before the coalesce timer fires. Projects persist optional `icon` and `color` fields returned by `listSummaries`.
2. **Agents & Context (`src/prompts.ts`, `src/index.ts`)**: registers `project-coordinator` (`mode: "primary"`) and `project-worker` (`mode: "subagent"`). Live state—project instructions, `MEMORY.md`, linked context, and active (non-`resolved`) thread summaries—is injected into sessions via `ctx.session.instructions.entry.put` without polluting chat history. `resolved` threads are omitted from Coordinator `<context>`.
3. **Pure FSM & Extracted Orchestration Modules (`src/fsm.ts`, `src/forms.ts`, `src/plugin-helpers.ts`, `src/thread-runtime.ts`, `src/project-runtime.ts`, `src/notify.ts`, `src/events.ts`, `src/tools.ts`, `src/rpc-handlers.ts`, `src/server-helpers.ts`, `src/server-timeline.ts`, `src/server-usage.ts`, `src/queue.ts`, `src/security.ts`, `src/pr-watcher.ts`, `src/handoff.ts`)**:
   - `src/fsm.ts` — pure thread lifecycle finite state machine returning deterministic next state + side effects (`FsmEffect`).
   - `src/forms.ts` — pure pending-form enrichment (`buildPendingFormInfo`, `extractFormOptions`) and appearance text normalization (`normalizeOptionalText`).
   - `src/plugin-helpers.ts` — shared model-ref parsing/formatting/resolution, thread/project locations, automation mapping, rate-limit detection, tool-result text extraction, signal-aware sleep, active thread counting, and isolated worktree creation.
   - `src/thread-runtime.ts` — `ThreadRuntimeState` and `createThreadRuntime`: spawn/deliver/cleanup/snooze/unsnooze, collision clearing, queue draining, session recovery prompts, and error marking.
   - `src/project-runtime.ts` — `createProjectRuntime`: project creation, workspace overview, project automations, and `refreshProjectPrStatus` (PR transitions, CI auto-fix nudge/limits).
   - `src/notify.ts` — `createCoordinatorNotifier`: cooldown, resolved-thread/collision filtering, immediate urgent notices, and `ThreadNotificationBatcher`.
   - `src/events.ts` — `createEventHandler`: typed event loop handler (transitions, permission/form events, verifyCommand gate/retries, auto-resolve, escalation).
   - `src/tools.ts` — tool registrations (`project_spawn_thread`, `project_send_to_thread`, `project_read_thread`, `project_report_status`, `project_resolve_thread`, `project_cleanup_threads`, `project_snooze_thread`, `project_save_artifact`, `project_memory_write`, `project_ask_decision`, `project_schedule_task`, `project_message_project`, `project_workspace_overview`).
   - `src/rpc-handlers.ts` — thin `registerProjectsRpc` wrapper with strict-JSON sanitization; handler factories live in `src/rpc-handlers-projects.ts` (project CRUD, context/memory, automations, usage, overview, handoff, artifacts) and `src/rpc-handlers-threads.ts` (spawn/send/stop/status/model/timeline/reply/snooze/cleanup), sharing `src/rpc-handlers-deps.ts` (deps, parsers, strict-JSON helpers).
   - `src/server-helpers.ts` — shared server helpers (model ref parsing, PR URL extraction, `gh pr` detection gate, `verifyCommand` execution/limits).
   - `src/server-timeline.ts` — timeline extraction, message filtering, checklist (`todos`), and token/model usage parsing.
   - `src/server-usage.ts` — per-project token/USD usage aggregation and batched thread notification formatting (`ThreadNotificationBatcher`: windowed per-project coalescing, `maxBatchSize` immediate flush, secret redaction, error tolerance).
   - `src/security.ts` — artifact path containment, Coordinator/worker role enforcement, anti-loop guards, and `HANDOFF.md` secret redaction.
   - `src/queue.ts` — concurrency queue (`maxConcurrentThreads`), `dependsOn` satisfaction and fan-in context building, tier escalation (`fast → standard → heavy`), and shared-directory file collision detection/guided resolution.
   - `src/pr-watcher.ts` — GitHub PR check/merge parsing and thread state derivation.
   - `src/handoff.ts` — `HANDOFF.md` markdown generation.
4. **Orchestration Loop (`src/index.ts`, 664 lines)**: wires the modules above (project/thread runtimes, notifier, event handler, tools, RPC, hooks, timers).
   - `project_spawn_thread` resolves model selection (`explicit > modelTiers[tier] > threadModel`, with `standard` defaulting to `google-ai-plan/gemini-helium`), optionally creates a git worktree (`isolate: true`), spawns a worker session, records `launchedByMessageID`, and triggers the initial prompt.
   - **Concurrency queue & dependencies (v0.6):** each project caps simultaneously running threads via `maxConcurrentThreads`; extra threads wait in a queue and start automatically as slots free up. Threads can also declare `dependsOn` on other threads so they only start once their prerequisites resolve. In v0.7, a dependent thread automatically receives a **fan-in** of its prerequisites' outcomes/summaries, and self/circular dependencies stay rejected.
   - **Shared-directory collision guard (v0.6):** when threads share the working directory (`isolate: false`), `project_spawn_thread` and the execution hooks detect overlapping file edits and warn/block to prevent clobbering each other's work. In v0.7, collisions carry **guided resolution** options (wait or serialize with `dependsOn`, isolate into a worktree, or reassign the file) instead of only a warning.
   - **Snooze & rate-limit handling (v0.6):** `project_snooze_thread` and `snoozeThread` defer a thread and schedule a reminder; the event loop detects provider rate limits (HTTP `429`), backs off, and marks the affected thread for retry.
   - **Verification, auto-fix & escalation (v0.7):** an optional per-project `verifyCommand` acts as a gate before a thread reports `ready_for_review`; the PR Watcher turns failing CI on a linked PR into a bounded auto-fix nudge to the owning thread; and threads that fail or stall can automatically escalate their model tier (`fast → standard → heavy`).
   - `ctx.event.subscribe` (guarded per workspace directory and reconnected with exponential backoff) tracks `working`, `waiting_on_you`, `ready_for_review`, `idle`, and `resolved` transitions and wakes the Coordinator via `ctx.session.synthetic({ resume: true })`; Coordinator report notifications are coalesced through `ThreadNotificationBatcher` (`notificationBatchWindowMs`, immediate unbatched delivery for `waiting_on_you` and urgent errors).
   - `ctx.tool.hook("execute.before" / "execute.after")` derives live 1-line subtitles and detects GitHub PR URLs automatically. PRs are only accepted from `gh pr create` / `gh pr view` output of that thread's shell tool (or `project_report_status`) after `fetchPrInfo` confirms them; URLs in arbitrary files or test output are ignored. High-frequency non-collision activity uses `mutateThreadSoft` for coalesced writes, while collisions or status transitions use durable `mutateThread` mutations; both include the updated thread patch in `rpc.projects.updated` events.
5. **RPC Surface (`src/rpc.ts`, 998 lines)**: exposes `listProjects`, `getProject`, `createProject`, `updateProject`, `deleteProject`, `spawnThread`, `sendToThread`, `stopThread`, `setThreadStatus`, `setThreadModel`, `getThreadTimeline`, `replyPermission`, `replyForm`, `adoptSession`, `cleanupThreads`, `writeMemory`, `deleteMemory`, `addContextItem`, `removeContextItem`, `getProjectUsage`, `listAutomations`, `createAutomation`, `deleteAutomation`, `getWorkspaceOverview` (global Mission Control summary across all projects and threads needing attention), `snoozeThread`, `readArtifactContent` (reads a deliverable's content for the embedded viewer), and `exportProjectHandoff` (builds the `HANDOFF.md` markdown and suggested filename), plus live `rpc.projects.updated` events that now include a sanitized incremental `thread` patch (v0.9) alongside `projectID`/`threadID`/`reason`.

## Rune Desktop GUI Layer (`gui/`)

Runs natively inside OpenCode Desktop's Psychoscript host (contract `1.23`, zero Electron wrapper):

- `gui/init.ts` — wires host services (`Server`, `Sessions`, `Tabs`, `Layout`, `Models`, `Diff`, `Workspace`, `Notifications`, `Dialog`, `Menu`, `App`), persistent UI prefs, granular reactive signals (per-project/thread/panel revisions), taskbar badge, compact mode, and delegates commands/events/slots to `init-commands.ts`, `init-events.ts`, and `init-slots.ts`.
- `gui/init-commands.ts` — registers window commands and abbreviations (`new`, `overview` / `Mod+Shift+P`, `mission-control`, `settings`, `new-thread`, next-waiting shortcuts, `/new-project`, `/btw`, `/fork`, etc.).
- `gui/init-events.ts` — connects host events: `rpc.projects.` incremental thread-patch application with debounced fallback refresh, streaming `session.text.delta`, connection/visibility signals, and timeline reload scheduling.
- `gui/init-slots.ts` — registers UI slots (`home.main` projects grid, sidebar, panel tabs, thread detail, artifact preview) with signal-scoped renderers.
- `gui/types.ts` — shared GUI domain and UI types.
- `gui/constants.ts` — shared constants (`GROUP_ORDER`, text styles, `PROJECT_ICON_CHOICES`, `PROJECT_COLOR_CHOICES`, folder color resolution).
- `gui/parsers.ts` — Psychoscript-safe accessors (`getProp`, `getString`, `getNumber`, `getBool`, `getArray`), type guards, RPC payload parsers, and pending permission/form extraction and merging.
- `gui/format.ts` — model tier parsing, relative/day-time/elapsed/countdown/token/cost/PR-badge formatters, status and context helpers, empty timeline/automation/project-usage state factories.
- `gui/rpc-bridge.ts` — RPC transport and live state maps, transient reload retries, `server-rpc` revocation recovery with **Abrir Ajustes** CTA, `createRpcBridge`, and connection banner; action groups are delegated to `gui/rpc-actions-threads.ts` (thread lifecycle, permissions/forms, timeline, messages/artifacts) and `gui/rpc-actions-settings.ts` (project creation/update, automations, usage, overview, appearance).
- `gui/dialogs.ts` — registers project dialogs and session/sidebar action menus (including **Convertir/Mover a proyecto**), with the icon/color appearance picker in the New Project dialog.
- `gui/sidebar.ts` — renders the pinned **Proyectos** section (`sidebar.section`) with per-project icon/color resolution, blue activity dot, per-project action menus, project header slot, and shared appearance picker.
- `gui/footer.ts` — renders clickable inline thread chips (`session.message.footer`) beneath Coordinator messages.
- `gui/thread-list.ts` — renders the `Hilos` list with Claude Desktop Projects parity: collapsed `Artefactos >`, `Sin actividad · N` group, merged PR badges, collapsed `Resuelto · N >` pinned at the bottom, filter/sort toolbar, `revealOnHover` quick actions, pending form cards, inline permissions, cleanup actions, and `+ Nuevo hilo`.
- `gui/thread-list-toolbar.ts` — Hilos filter/sort mode labels, `matchesThreadFilter`, `sortThreads`, compact PR badges, and list PR indicators.
- `gui/thread-cards.ts` — collision banners, permission cards, pending form cards, and checklist cards.
- `gui/thread-changes.ts` — `Cambios` empty state and embedded thread changes diff view (`ui.diffView`).
- `gui/thread-detail.ts` — 3-zone embedded thread view (`Chat | Cambios` with native `ui.diffView`, live checklist with progress bar, day/time header, `revealOnHover` copy button, pending permission & form cards, floating `#PR` pill, pinned composer, model picker).
- `gui/context-view.ts` — interactive `Contexto` and `Programadas` tabs.
- `gui/settings.ts` — Project Settings modal (instructions, icon/color picker, model tiers defaulting `standard` to `google-ai-plan/gemini-helium`, cross-project messaging, shared memory, token/cost usage with horizontal `ui.chart` per-thread breakdown and tier summary).
- `gui/templates.ts` — reusable project templates (`blank`, `code-repo`, `monorepo`, `research`) with `standard: "google-ai-plan/gemini-helium"`.
- `gui/mission-control.ts` — global Mission Control inbox view.
- `gui/artifact-viewer.ts` — inline artifact preview component.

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

## Incremental Updates & Coalesced Writes (v0.9)

- **Incremental `rpc.projects.updated` patches:** the server attaches the affected `thread` (strict-JSON sanitized) to update events; `gui/init.ts` merges it into the cached snapshot and recomputes project summaries counts locally instead of scheduling a full-project RPC refresh on every status change.
- **`mutateThreadSoft` + `flush()`:** high-frequency thread updates mutate the O(1) cache/index immediately, schedule a coalesced disk write, and can be flushed on demand (`flush()`); durable writes always serialize behind pending soft mutations and persist them first, so a durable write before the timer fires cannot drop in-memory updates. Temp-file renames keep Windows `EPERM` retries and atomic state intact.
- **`ThreadNotificationBatcher`:** batches per-project Coordinator report notifications inside a configurable window (`notificationBatchWindowMs`: 2500ms in production, disabled by default for deterministic tests with an injected clock; immediate flush at `maxBatchSize`, secret redaction, bounded errors) to avoid flooding the Coordinator session. `waiting_on_you` and urgent error reports bypass the batcher immediately, and plugin cleanup disposes the batcher and awaits `store.flush()` so pending soft edits are persisted.
- **Rune UX polish:** `revealOnHover` hides secondary actions until hover, `pendingForms` renders answerable form cards backed by `replyForm`, per-project `icon`/`color` flow through create/update/listSummaries to sidebar/header/home via `home.main`, and Settings visualizes per-thread token usage with `ui.chart`.

## Module Splits, Length Gate & Reliability Fixes (v0.10)

- **Server module map (v0.10):** `src/index.ts` shrank from 1525 to 664 lines and `src/rpc-handlers.ts` from 1240 to 77 lines (thin strict-JSON registration wrapper), leaving `src/rpc.ts` at 998 lines. The extracted modules are `plugin-helpers.ts`, `thread-runtime.ts`, `project-runtime.ts`, `notify.ts`, `events.ts`, plus `rpc-handlers-deps.ts`, `rpc-handlers-threads.ts`, and `rpc-handlers-projects.ts`.
- **GUI module map (v0.10):** removed `gui/helpers.ts` and split its responsibilities across `constants.ts`, `format.ts`, and `parsers.ts`; extracted `init-commands.ts`, `init-events.ts`, `init-slots.ts`, `rpc-actions-settings.ts`, `rpc-actions-threads.ts`, `thread-cards.ts`, `thread-changes.ts`, and `thread-list-toolbar.ts`, leaving `init.ts`, `rpc-bridge.ts`, `thread-list.ts`, and `thread-detail.ts` slimmer.
- **1000-line module gate (`src/file-length.test.ts`):** a permanent `node:test` gate scans every non-test `src/*.ts` and `gui/*.ts` and fails if any file exceeds 1000 lines, with no exception list. It keeps future changes from regrowing the modules.
- **Verified PR detection:** `execute.after` only accepts PR URLs from `gh pr create` / `gh pr view` output of that thread's shell tool and always validates with `fetchPrInfo` before persisting; `project_report_status` does the same and discards unverifiable URLs. URLs found in files or test output are ignored.
- **Resolved threads stay silent:** immediate and batched Coordinator notifications re-read the thread (and collision counterpart) and drop any notice for `resolved` threads; host events for resolved threads never revive them.
- **Docs & tests (v0.10):** `src/v010.test.ts` adds 6 regression tests and `src/file-length.test.ts` adds the length gate, bringing the suite to **115 tests**; `package.json` and `gui/plugin.toml` are aligned at `0.10.0`.

## Performance, Formal Verification & CI (v0.7–0.10)

- **O(1) `ProjectStore` reads:** the store keeps a synchronized in-memory NTFS-backed cache of projects and threads, invalidated inside `#mutate`; `getProject`, `listProjects`, and thread lookups no longer re-read or scan the full state on every call. Startup reconciliation cleans up stale in-flight threads after restarts.
- **Granular Rune signals:** the GUI's reactivity keys are scoped per panel/project/thread, reducing full-panel rebuilds during streaming and background events.
- **Deterministic formal verification (`pnpm run verify:formal`):**
  - **115 tests** run via `node --experimental-strip-types --test src/**/*.test.ts`.
  - **Module length gate (`src/file-length.test.ts`):** fails if any non-test `src/*.ts` or `gui/*.ts` exceeds 1000 lines (no exception list).
  - **Exhaustive BFS Model Checker (`src/model-checker.test.ts`):** 24 tests verifying thousands of reachable FSM states against safety and liveness invariants on `src/fsm.ts`.
  - **Property-based testing (`src/property.test.ts`):** 450 randomized operations plus a 2,000-thread scaling benchmark.
  - **Deterministic simulation testing (`src/simulation.test.ts`):** end-to-end event/timer/recovery scenarios.
  - **AST GUI contract gate (`src/gui-contract.test.ts`):** enforces Psychoscript rules and Rune host API compatibility.
  - **Mutation testing (`scripts/mutation-test.mjs`):** `pnpm run verify:formal` enforces a `>= 90%` mutation score (currently **94.24%**), reinforced by `src/mutation-gaps.test.ts`.
- **CI matrix:** `.github/workflows/ci.yml` validates `pnpm run check` on `ubuntu-latest` and `windows-latest` with Node 22 and Node 24 (`fail-fast: false`). Node 22 receives `NODE_OPTIONS=--experimental-strip-types` when needed (and `package.json`'s `test` script passes `--experimental-strip-types` explicitly for compatibility with both Node 22 and Node 24+). On `ubuntu-latest` / Node 24, CI also enforces `node scripts/mutation-test.mjs --min-score 90`. A final `pnpm pack --dry-run` step verifies the published package contents before release.
