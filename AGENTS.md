# AGENTS.md

Repository guide and engineering rules for `opencode-loom`.

## Layout

- `src/index.ts` — OpenCode V2 server plugin (`@opencode/plugin`): wires agents, hooks, event loop, runtimes, notifier, tools, RPC, timers, and multi-workspace ownership.
- `src/plugin-helpers.ts` — shared model-ref resolution/formatting, locations, automation mapping, rate-limit/text helpers, active-thread counting, and worktree creation.
- `src/thread-runtime.ts` — `ThreadRuntimeState` + `createThreadRuntime` (spawn, deliver, cleanup, snooze/unsnooze, collisions, queue draining, session recovery, error marking).
- `src/project-runtime.ts` — `createProjectRuntime` (project creation, workspace overview, project automations, PR refresh with CI auto-fix).
- `src/notify.ts` — `createCoordinatorNotifier` (cooldown, resolved/collision filtering, urgent immediate notices, notification batching).
- `src/events.ts` — `createEventHandler` (typed host event handler, verifyCommand gate/retries, auto-resolve, escalation).
- `src/tools.ts` — Registered Coordinator and worker tools (`project_*`).
- `src/rpc-handlers.ts` — Thin `registerProjectsRpc` strict-JSON registration wrapper; handlers live in `src/rpc-handlers-projects.ts`, `src/rpc-handlers-threads.ts`, and shared `src/rpc-handlers-deps.ts`.
- `src/rpc.ts` — Shared typed RPC contract (`ProjectsRpc`) and live `updated` event schema.
- `src/rpc-sanitize.ts` — Recursive strict-JSON sanitizer (`stripUndefinedJson`, `assertStrictJsonValue`) preventing Effect Schema `Expected JSON value` errors.
- `src/fsm.ts` — Pure thread lifecycle FSM (transitions + side effects).
- `src/forms.ts` — Pure pending-form enrichment and appearance text normalization.
- `src/store.ts` — Atomic JSON state persistence (`~/.config/opencode/opencode-projects-state.json`) with O(1) NTFS-backed cache, Windows `EPERM` retry, and `ENOENT`-only empty fallback.
- `src/server-{helpers,timeline,usage}.ts` — Extracted helpers, `gh pr` command gate/PR URL extraction, timeline/checklist extraction, and token/USD usage aggregation + notification batcher.
- `src/queue.ts`, `src/security.ts`, `src/pr-watcher.ts`, `src/handoff.ts` — Concurrency queue/dependencies/fan-in/collisions, path & role security + secret redaction, PR watcher, and `HANDOFF.md` export.
- `src/prompts.ts` — System prompts and `<context>` builders for `project-coordinator` and `project-worker`.
- `src/types.ts` — Domain types (`ProjectRecord`, `ThreadRecord`, `ModelTier`, `TokenCostSummary`, `ThreadTodoItem`, etc.).
- `src/tui.ts` — OpenCode TUI companion (`./tui`).
- `src/*.test.ts` — Native `node:test` suites (**115 tests**): unit/integration (`store`, `prompts`, `index`, `v04`–`v10`, `server-modules`), exhaustive BFS model checker (`model-checker.test.ts`, 24 tests), property-based (`property.test.ts`, 450 ops + 2,000-thread benchmark), simulation (`simulation.test.ts`), mutation gap tests (`mutation-gaps.test.ts`), AST GUI contract gate (`gui-contract.test.ts`), and the permanent 1000-line module gate (`file-length.test.ts`).
- `scripts/mutation-test.mjs` — Mutation testing runner enforcing `--min-score 90` (currently **94.24%**).
- `gui/plugin.toml` — OpenCode Desktop (Rune) GUI plugin manifest (`version = "0.10.0"`, `contract = "1.23"`).
- `gui/init.ts` — Rune GUI entrypoint wiring services, persistent prefs, reactive signals, taskbar badge, and delegating to `init-commands.ts`, `init-events.ts`, and `init-slots.ts`.
- `gui/init-{commands,events,slots}.ts` — Window commands/shortcuts/slash commands, host event subscriptions (incremental patches, streaming deltas), and UI slot registration.
- `gui/rpc-bridge.ts` — RPC transport, live state maps, transient reload retries, and `server-rpc` revocation recovery (**Abrir Ajustes** CTA).
- `gui/rpc-actions-{threads,settings}.ts` — RPC action groups for thread lifecycle/timeline/permissions/forms/artifacts and project creation/update/automations/usage/overview.
- `gui/dialogs.ts` — Project dialogs and session/sidebar action menus.
- `gui/{thread-list,thread-detail,thread-cards,thread-changes,thread-list-toolbar}.ts` — Split `Hilos` list (Claude Desktop parity: `Artefactos >`, `Sin actividad · N`, merged PR badges, collapsed `Resuelto · N >`), 3-zone embedded thread detail, collision/permission/form/checklist cards, diff view, and filter/sort toolbar.
- `gui/{types,constants,parsers,format,sidebar,footer,context-view,settings,templates,mission-control,artifact-viewer}.ts` — Shared GUI types, constants/icon-color choices, safe parsers, formatters, and focused Rune UI modules (`standard` tier defaults to `google-ai-plan/gemini-helium`; `gui/helpers.ts` was split into `constants.ts` / `format.ts` / `parsers.ts` in v0.10).

## Verification Gate

Always run before committing:

```sh
pnpm run check
```

(`pnpm run typecheck && pnpm run typecheck:gui && pnpm test` — **115 tests**).

When changing orchestration, FSM, store, queue, security, or RPC logic, also run the formal verification gate:

```sh
pnpm run verify:formal
```

(`pnpm run check && node scripts/mutation-test.mjs --min-score 90`, covering the BFS model checker and maintaining a **94%+** mutation score — currently **94.24%**).

## Workflow & Git Rules

You always work on `main`, locally, and merge to `main`, no branches if not specified. If the user says push to prod you do it no questions asked. Always commit everything your work or not, never leave `main` dirty, of course making sure it passes all our checks.

## Thread Lifecycle Rules

- Keep only active states visible in the Coordinator context and right-hand thread list (`working`, `waiting_on_you` / `idle` needing attention, `ready_for_review`, `queued`, `snoozed`).
- Once an inactive thread finishes its work and has been reviewed/integrated, mark it `resolved`.
- `resolved` threads never send feedback notifications to the Coordinator and are omitted from Coordinator `<context>` and the main thread list so history never bloats into an infinite thread.

## Rules

1. **No unsafe casts or non-null assertions:** never use `as <Type>` casts or postfix `!` assertions; narrow values at runtime with type guards.
2. **Psychoscript compatibility in `gui/`:** OpenCode Desktop's Psychoscript runtime does not expose `Reflect.*`, `#private` fields, `Symbol()`, or `Proxy`. Keep `gui/` ES2021-clean and verify against `node_modules/@opencode/plugin/gui-experimental/opencode.d.ts`.
3. **Multi-workspace safety:** OpenCode loads one server plugin instance per open workspace directory. Guard background event listeners and timers by normalized directory ownership so events are never processed multiple times.
4. **Atomic store writes:** always mutate projects/threads through `store.mutateProject` / `store.mutateThread` / `store.deleteThreads` — never do unsynchronized read-modify-write outside `#mutate`.
5. **Public repository hygiene:** never commit tokens, keys, or personal machine paths (`C:\Users\<name>\...`).
6. **Self-hosting discipline:** when editing the live `opencode-loom` plugin itself, batch edits to the hot server entrypoints (`src/index.ts`, `src/tools.ts`, `src/rpc-handlers.ts`, and their extracted runtime/RPC modules) to avoid many incremental saves that trigger repeated server hot-reloads, and remember any `gui/*.ts` change updates the SHA-256 hash requiring one Reload/Approve in OpenCode Desktop Plugins settings.
7. **Strict JSON RPC & default tier:** RPC handlers must return strict JSON with no `undefined` own properties (use `stripUndefinedJson` from `src/rpc-sanitize.ts`). Default `standard` tier model references to `google-ai-plan/gemini-helium`.
8. **1000-line module limit:** no non-test `src/*.ts` or `gui/*.ts` file may exceed 1000 lines. Enforced by `src/file-length.test.ts` with no exception list; split into focused modules before crossing the limit.
