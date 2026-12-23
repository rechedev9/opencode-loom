# Changelog

All notable changes to `opencode-loom` are documented in this file.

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
