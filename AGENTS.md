# AGENTS.md

Repository guide and engineering rules for `opencode-loom`.

## Layout

- `src/index.ts` — OpenCode V2 server plugin (`@opencode/plugin`): agents, tools, commands, hooks, event loop, and RPC handlers.
- `src/rpc.ts` — Shared typed RPC contract (`ProjectsRpc`) and live `updated` event schema.
- `src/store.ts` — Atomic JSON state persistence (`~/.config/opencode/opencode-projects-state.json`) with Windows `EPERM` retry and `ENOENT`-only empty fallback.
- `src/prompts.ts` — System prompts and `<context>` builders for `project-coordinator` and `project-worker`.
- `src/types.ts` — Domain types (`ProjectRecord`, `ThreadRecord`, `ModelTier`, `TokenCostSummary`, `ThreadTodoItem`, etc.).
- `src/*.test.ts` — Native `node:test` unit and integration suites.
- `gui/plugin.toml` — OpenCode Desktop (Rune) GUI plugin manifest (`contract = "1.23"`).
- `gui/init.ts` — Rune GUI entrypoint wiring services, slots, dialogs, and panels.
- `gui/{types,helpers,sidebar,footer,thread-view,context-view,settings}.ts` — Focused Rune UI modules.

## Verification Gate

Always run before committing:

```sh
pnpm run check
```

(`pnpm run typecheck && pnpm run typecheck:gui && pnpm test`).

## Rules

1. **No unsafe casts or non-null assertions:** never use `as <Type>` casts or postfix `!` assertions; narrow values at runtime with type guards.
2. **Psychoscript compatibility in `gui/`:** OpenCode Desktop's Psychoscript runtime does not expose `Reflect.*`, `#private` fields, `Symbol()`, or `Proxy`. Keep `gui/` ES2021-clean and verify against `node_modules/@opencode/plugin/gui-experimental/opencode.d.ts`.
3. **Multi-workspace safety:** OpenCode loads one server plugin instance per open workspace directory. Guard background event listeners and timers by normalized directory ownership so events are never processed multiple times.
4. **Atomic store writes:** always mutate projects/threads through `store.mutateProject` / `store.mutateThread` / `store.deleteThreads` — never do unsynchronized read-modify-write outside `#mutate`.
5. **Public repository hygiene:** never commit tokens, keys, or personal machine paths (`C:\Users\<name>\...`).
