# Changelog

All notable changes to `opencode-loom` are documented in this file.

## [0.11.0] - 2026-12-26

### Added
- **Suggested threads:** coordinator-only `project_suggest_threads` stores proposals on the project; the Overview panel shows "Hilos sugeridos · N" with start, "Iniciar todos" and dismiss (`startSuggestedThread`, `startAllSuggestedThreads`, `dismissSuggestedThread`).
- **Thread start mode:** per-project `threadStartMode` (`auto` | `propose`) in Settings > General, injected into the coordinator context.
- **First-turn setup:** a new git-repository project asks the coordinator to explore with a `fast` thread and call `project_propose_setup`; the "Recomendaciones de configuración" card applies the checked items (`applySetupRecommendations`).
- **Cross-project approvals:** the first message between two projects waits for "Permitir una vez" / "Permitir siempre" / "Denegar" (`decideCrossProjectMessage`); "always" stores the pair in both projects' `crossProjectAllowList`, cleared when messaging is turned off.
- **External project access:** `allowExternalAccess` setting plus `project_read_project` and `project_manage_external_thread` (stop, rename, resolve, reopen), gated by the same approval card. Everything that crosses projects is redacted.
- **Archive projects:** `archiveProject` / `unarchiveProject` stop working threads, suspend automations, and hide the project from the sidebar, home and Mission Control, with a collapsed "Archivados · N" section.
- **Restart coordinator:** `restartCoordinator` creates a fresh coordinator session and keeps threads, memory and artifacts (Settings > Advanced > "Reiniciar Claude").
- **Usage-limit behaviour:** `autoContinueAfterLimit` (default on); when off, a rate-limited thread waits in `waiting_on_you` with "Límite de uso alcanzado".
- **Per-project notifications:** `notifications` (`all` | `important` | `off`) drives desktop notices and panel dots.

### Fixed
- **Plugin dispose race:** cleanup waits for in-flight event handlers before `store.flush()` and ignores events that arrive after dispose.

### Changed
- Split `src/rpc.ts` into `src/rpc-schema-*.ts` and `gui/parsers.ts` into `gui/parsers-*.ts`; settings accessors moved to `gui/settings-state.ts`. Suite is now 131 tests.

## [0.10.0] - 2026-12-25

### Added
- **Permanent 1000-line module gate (`src/file-length.test.ts`):** every non-test `src/*.ts` and `gui/*.ts` file is scanned and the test fails if any file exceeds 1000 lines, with no exception list. Keeps future changes from regrowing the extracted modules.
- **Regression tests (`src/v010.test.ts`, 6 tests):** covers the `gh pr` command gate and verified-PR persistence, `project_report_status` verification, resolved-thread notification suppression (immediate, batched, collision), and resolved-thread event immutability.

### Changed
- **Server modularization:** `src/index.ts` (1525 → 664 lines) and `src/rpc-handlers.ts` (1240 → 77 lines) were split without touching `src/rpc.ts` (998 lines):
  - `src/plugin-helpers.ts` — model refs, locations, automation mapping, rate-limit and tool-text helpers, active thread counting, worktree creation.
  - `src/thread-runtime.ts` — `ThreadRuntimeState` and `createThreadRuntime` thread lifecycle operations.
  - `src/project-runtime.ts` — `createProjectRuntime` project CRUD, PR refresh, usage, and overview operations.
  - `src/notify.ts` — `createCoordinatorNotifier` with cooldown, resolved-thread filtering, and notification batching.
  - `src/events.ts` — `createEventHandler` typed event loop (transitions, auto-resolve, verification, escalation).
  - `src/rpc-handlers-deps.ts` — shared RPC deps and parsers; `src/rpc-handlers-threads.ts` and `src/rpc-handlers-projects.ts` — thread/project RPC handlers; `src/rpc-handlers.ts` remains a thin strict-JSON registration wrapper.
- **GUI modularization:** replaced `gui/helpers.ts` with focused Psychoscript-safe modules: `gui/constants.ts` (constants and icon/color choices), `gui/parsers.ts` (safe accessors and payload parsing), `gui/format.ts` (formatting/status helpers), `gui/init-commands.ts`, `gui/init-events.ts`, `gui/init-slots.ts`, `gui/rpc-actions-settings.ts`, `gui/rpc-actions-threads.ts`, `gui/thread-cards.ts`, `gui/thread-changes.ts`, and `gui/thread-list-toolbar.ts`, slimming `gui/init.ts`, `gui/rpc-bridge.ts`, `gui/thread-list.ts`, and `gui/thread-detail.ts`.
- **PR detection hardening:** a thread PR is only registered when it comes from `gh pr create` / `gh pr view` output of that thread's shell tool or from `project_report_status`, and is validated with `fetchPrInfo` before persisting; URLs found in arbitrary files, tests, or unverifiable `gh` results are discarded.
- **Resolved threads stay silent:** `notifyCoordinator` and `ThreadNotificationBatcher` re-read the target thread (and collision counterpart) and drop notifications for `resolved` threads; events for resolved threads no longer revive them.
- **Version & docs:** bumped `package.json` and `gui/plugin.toml` to `0.10.0`; suite now **115 tests** (`src/v010.test.ts` + `src/file-length.test.ts`), documented in `CHANGELOG.md`, `docs/architecture.md`, and `AGENTS.md`.

## [0.9.0] - 2026-12-24

### Added
- **Incremental `rpc.projects.updated` patches:** emitted project updates now include the updated `thread` (sanitized to strict JSON) alongside `projectID` / `threadID` / `reason`, so the Rune GUI applies thread patches in place and recomputes local summaries instead of refetching the full project snapshot on every change.
- **Pending forms (`pendingForms`) end to end:** `getThreadTimeline` enriches pending session forms with `fieldKey`, `question`, and `options` from the first field (inline form fields when present, otherwise a `ctx.session.form.get` lookup with safe fallback), and the Hilos list and thread detail render actionable form cards whose answers are submitted through `replyForm` (with busy deduplication and timeline cache cleanup).
- **Per-project icon & color:** projects persist optional `icon` and `color`; `createProject`, `updateProject`, and `listSummaries` return them, and pickers in New Project / Project Settings drive the sidebar, project header, and home cards.
- **Hilos filter & sort toolbar:** filter threads by `Todos / Esperando / Trabajando / Con PR / Colisiones` and sort by `Recientes / Prioridad / Más antiguos`, with active-filter chips and a clear-filter empty state.
- **Home screen projects grid:** a `home.main` slot renders pinned (or all) projects as cards with icon/color, working/waiting counts, goal, and quick creation.
- **Project usage chart:** Project Settings adds a horizontal `ui.chart` bar chart of tokens per thread with a `fast` / `standard` / `heavy` tier summary.
- **Hover-revealed actions (`revealOnHover`):** quick row actions (copy assistant response, stop working thread, quick resolve/reopen) are hidden until hover to keep the Hilos list and timeline uncluttered.
- **Batched Coordinator reports:** `ThreadNotificationBatcher` coalesces thread notifications per project within a configurable `notificationBatchWindowMs` window (2500ms in production, explicitly disabled for deterministic tests with an injected clock), flushes immediately at `maxBatchSize`, redacts secrets in batched messages, and lets `waiting_on_you` and urgent error reports bypass batching immediately.

### Changed
- **Coalesced NTFS-friendly store writes:** `ProjectStore.mutateThreadSoft` updates the O(1) in-memory cache and indices immediately while deferring the disk write; `flush()` forces pending writes, timers coalesce bursts, and durable mutations serialize and flush any pending soft edits first so no update is lost. Plugin cleanup disposes the notification batcher and awaits `store.flush()` so trailing soft edits are persisted on shutdown.
- **Strict JSON everywhere:** appearance fields, timeline `pendingForms`, `replyForm` responses, and incremental `thread` patches stay strict-JSON clean (validated with `assertStrictJsonValue` in tests).
- **Forms & docs:** added pure `src/forms.ts` helpers (`normalizeOptionalText`, `extractFormOptions`, `buildPendingFormInfo`), `src/v09.test.ts` (8 tests; **108 tests** total), bumped `package.json` to `0.9.0` to match `gui/plugin.toml`, and documented v0.9.0 in `README.md`, `CHANGELOG.md`, and `docs/architecture.md`.

## [0.8.0] - 2026-12-24

### Added
- **Deterministic formal verification (`pnpm run verify:formal`):**
  - Pure thread lifecycle FSM (`src/fsm.ts`) isolating state transitions and side effects.
  - Exhaustive BFS Model Checker (`src/model-checker.test.ts`, 24 tests, thousands of reachable states verified against safety and liveness invariants).
  - Mutation testing CI gate (`scripts/mutation-test.mjs`, `pnpm run verify:formal` enforcing `>= 90%`, currently **94.24%**) plus targeted gap coverage in `src/mutation-gaps.test.ts`.
  - Property-based testing (`src/property.test.ts`, 450 randomized operations + 2,000-thread scaling benchmark).
  - Deterministic simulation testing (`src/simulation.test.ts`).
  - AST-based GUI contract gate (`src/gui-contract.test.ts`) checking Rune/Psychoscript constraints and host API usage.
  - Total suite: **100 tests** passing with `pnpm run check` and `node scripts/mutation-test.mjs --min-score 90` running in CI (`ubuntu-latest`, Node 24).
- **Strict JSON RPC hardening & startup reconciliation:** `src/rpc-sanitize.ts` recursively strips `undefined` own properties and validates strict JSON outputs so Effect Schema RPC handlers never fail with HTTP 500 `Expected JSON value`, alongside an O(1) NTFS-backed cache in `ProjectStore` and startup reconciliation of stale in-flight threads after restarts.
- **Resilient `server-rpc` revocation handling in Rune:** `gui/rpc-bridge.ts` detects revoked `server-rpc` capability after GUI hash reloads, retries transient reload failures, and surfaces a clear **Abrir Ajustes** CTA.
- **Claude Desktop Projects visual parity:** colored sidebar icons with blue activity dot, single-line collapsed `Artefactos >` header, `Sin actividad · N` grouping, purple badges for merged PRs, collapsed `Resuelto · N >` section pinned at the bottom, and complete exclusion of `resolved` threads from Coordinator `<context>`.

### Changed
- **Full server & GUI modularization:**
  - Split `src/index.ts` concerns into `src/tools.ts`, `src/rpc-handlers.ts`, `src/server-helpers.ts`, `src/server-timeline.ts`, and `src/server-usage.ts` (covered by `src/server-modules.test.ts`).
  - Split `gui/` by replacing `gui/thread-view.ts` with `gui/thread-list.ts` and `gui/thread-detail.ts`, and extracting `gui/rpc-bridge.ts` and `gui/dialogs.ts` out of `gui/init.ts`.
- **Standard model tier updated to Gemini Helium:** project templates (`gui/templates.ts`), Settings placeholder (`gui/settings.ts`), and simulation tests now default the `standard` tier to `google-ai-plan/gemini-helium`.
- **Docs & version alignment:** bumped `package.json` to `0.8.0` to match `gui/plugin.toml` (`0.8.0`) and updated `README.md`, `CHANGELOG.md`, `docs/architecture.md`, and `AGENTS.md`.

## [0.7.0] - 2026-12-23

### Added
- **`verifyCommand` gate:** projects can configure an optional `verifyCommand`; threads/Coordinators run it as a verification gate before reporting `ready_for_review`, so "done" means the project's own checks passed.
- **CI auto-fix:** when the PR Watcher sees failing checks on a linked PR, it nudges the owning thread with the failing check context so the worker can push a fix automatically (bounded by anti-loop guards).
- **Automatic fan-in on `dependsOn`:** when a dependent thread starts after its prerequisites finish, it automatically receives their outcomes/summaries in its initial context instead of the Coordinator having to relay them by hand.
- **Automatic tier escalation:** a thread that fails or needs follow-up retries can escalate `fast → standard → heavy` so a stronger model picks up where the cheaper one got stuck.
- **Guided collision resolution:** shared-directory collisions now come with suggested resolutions (wait / serialize with `dependsOn`, isolate into a worktree, or reassign files) instead of only a warning.
- **Compact mode & new shortcuts:** a denser thread panel mode plus `Mod+Alt+W` (toggle the Hilos panel), `Mod+Alt+F` (fork the current thread), `Mod+Alt+C` (toggle compact mode), and `Mod+Alt+D` (open the Cambios/diff view).
- **Windows + Ubuntu / Node 22 + 24 CI matrix:** `.github/workflows/ci.yml` now runs `pnpm run check` across `ubuntu-latest` and `windows-latest` on Node 22 and Node 24 with `fail-fast: false`, plus `pnpm pack --dry-run` to validate the published package contents. Node 22 gets `NODE_OPTIONS=--experimental-strip-types` when needed, and `package.json` `test` passes the flag explicitly so it works on both Node 22 and Node 24+.

### Security
- **Artifact path containment:** `project_save_artifact` / `readArtifactContent` resolve and confine deliverable paths inside the project directory, rejecting `..` traversal, absolute-path escapes, and symlink escapes.
- **Tool role enforcement:** Coordinator-only and worker-only tools now verify the calling session's role, so a worker cannot invoke Coordinator controls (and vice versa).
- **Anti-loop guards:** automatic wake-ups, CI auto-fix nudges, and retry/escalation cycles are bounded and deduplicated per turn to prevent runaway agent loops.
- **Secret redaction in `HANDOFF.md`:** `exportProjectHandoff` redacts tokens, API keys, and credential-like values before writing the handoff, keeping exports safe to share.

### Changed
- **O(1) `ProjectStore` cache:** state reads are served from an in-memory cache invalidated on every mutation (`#mutate`), avoiding repeated full-state reads/scans on hot paths.
- **Granular Rune signals:** the Desktop GUI updates only the signals/views affected by an event or RPC response instead of invalidating the whole project snapshot on every change.
- **Docs v0.7:** README (including a short "Migrating from Claude Projects" section), CHANGELOG, and `docs/architecture.md` updated for the security hardening, performance work, orchestration upgrades, and new shortcuts.

## [0.6.0] - 2026-12-23

### Added
- **Global Mission Control (`/loom-inbox`):** a unified inbox across every project listing threads that need attention, powered by `getWorkspaceOverview` and the `project_workspace_overview` tool, available in both the Desktop GUI and the TUI.
- **Concurrency queue & thread dependencies:** per-project `maxConcurrentThreads` limits how many threads run at once (extra threads queue and start as slots free), and `dependsOn` lets a thread wait for its prerequisite threads before starting.
- **Shared-directory collision guard:** when threads work in the shared directory (`isolate: false`), overlapping file edits are detected and guarded against so parallel agents do not clobber each other.
- **Snooze & reminders:** `snoozeThread` / `project_snooze_thread` defer a thread and reschedule attention with a reminder.
- **Rate-limit detection:** the event loop detects HTTP `429` responses, backs off, and retries instead of failing the thread.
- **Embedded artifact viewer:** `readArtifactContent` reads saved thread deliverables inline in the GUI.
- **Handoff export (`HANDOFF.md`):** `exportProjectHandoff` and the TUI command **Loom: Exportar handoff** (`/loom-handoff`) generate a portable `HANDOFF.md` summary of the project state, active threads, and pending decisions.
- **TUI v0.6 commands:** **Loom: Mission Control (`/loom-inbox`)** and **Loom: Exportar handoff (`/loom-handoff`)** added to the OpenCode Loom command palette.
- **v0.6 docs:** README, CHANGELOG, and `docs/architecture.md` updated for Mission Control, concurrency/dependencies, collision guards, snooze/rate limits, artifact viewer, and handoff export.

## [0.5.0] - 2026-12-23

### Added
- **PR Watcher with CI and merge state:** linked PRs now track their CI checks and merge readiness alongside the thread status and PR link.
- **Live streaming in the right panel:** the embedded Rune thread view streams assistant output live in the right-hand detail panel while a worker is running.
- **Project templates:** start new projects from reusable templates (name, goal, instructions, and context defaults) instead of filling every field from scratch.
- **Convertir/Mover a proyecto session menu:** the Desktop session menu can now adopt an existing session as a Project Coordinator or move it into a project as a worker thread.
- **TUI companion (`./tui`):** new `src/tui.ts` plugin built on `@opencode/plugin/tui` and `ProjectsRpc`, exported as `./tui`. Registers **Loom: Proyectos e hilos activos**, **Loom: Limpiar hilos inactivos**, **Loom: Nuevo proyecto rápido**, and **Loom: Refrescar estado de PRs** in the command palette (plus `/loom-projects`, `/loom-cleanup`, `/loom-new` slash commands).
- **v0.5 docs:** README section for the TUI companion and updated feature overview.

## [0.4.0] - 2026-12-23

### Added
- **Model tiers & usage tracking:** configurable `fast` / `standard` / `heavy` model tiers per project, `tier` routing in `project_spawn_thread`, and live per-thread/coordinator token & USD breakdown (`getProjectUsage`).
- **Inline Coordinator thread pills & decision forms:** clickable thread chips under Coordinator messages (`session.message.footer`) and `project_ask_decision` (`ctx.session.form`).
- **Desktop notifications & taskbar badge:** native notifications via `Notifications` + `App.VisibilityChanged` and waiting-count badge via `App.SetBadge`.
- **Embedded `Chat | Cambios` view:** native `ui.diffView` inside the right-hand thread detail panel, plus manual `+ Nuevo hilo` dialog and `/btw` + `/fork` slash commands.
- **Interactive `Contexto` & `Programadas`:** add/remove/open local files, folders, and URLs in `Contexto`, plus project automations via `ctx.experimental.automation` (`project_schedule_task`, `listAutomations`, `createAutomation`, `deleteAutomation`).
- **Cross-project messaging:** `project_message_project` tool with per-project opt-in toggle (`allowCrossProjectMessaging`).
- **Modular Rune GUI:** split `gui/init.ts` into `types.ts`, `helpers.ts`, `sidebar.ts`, `footer.ts`, `thread-view.ts`, `context-view.ts`, `settings.ts`, and `init.ts`.
- **v0.4 integration tests:** 7 new test suites in `src/v04.test.ts` (27/27 passing).

## [0.3.0] - 2026-12-22

### Added
- Multi-workspace directory ownership filtering and Windows `EPERM` retries in `ProjectStore`.
- Automatic worker session recovery in `sendToThread` and graceful `sessionMissing` handling in `getThreadTimeline`.
- Live thread panel updates via `Server.OnEvent("session.")`, clean filtered conversation messages, `todos` checklist card, per-project `selectedThreadByProject` persistence, floating `#PR` pill, per-thread model picker (`setThreadModel`), and sidebar `...` menus.
- 10 new server integration tests in `src/index.test.ts` (20/20 passing).

## [0.2.0] - 2026-12-22

### Added
- Atomic `mutateThread`, `mutateProject`, and `deleteThreads` in `ProjectStore` with `ENOENT`-only empty fallback.
- Event loop per-event isolation + exponential backoff reconnection, turn-scoped `↩` deduplication, automatic PR URL detection in `execute.after`, `project_cleanup_threads` tool, and 7-day idle auto-resolve.
- 3-zone embedded thread view (fixed slim header, scrollable timeline, fixed bottom composer), inline permission approval (`replyPermission`), and Project Settings modal.
- Expanded `src/store.test.ts` and `src/prompts.test.ts` (10/10 passing).

## [0.1.0] - 2026-12-22

### Added
- Initial OpenCode V2 server plugin, typed RPC contract, and native OpenCode Desktop (Rune) GUI plugin with Projects sidebar, Coordinator agent, parallel worker threads, shared memory, and Overview panel.
