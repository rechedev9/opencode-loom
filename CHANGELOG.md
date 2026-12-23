# Changelog

All notable changes to `opencode-loom` are documented in this file.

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
