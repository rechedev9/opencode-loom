# opencode-projects

Native **Projects (Coordinator + Parallel Worktree Threads)** plugin for **OpenCode V2** and **OpenCode Desktop**.

One persistent **Project Coordinator** conversation per project dispatches work into isolated parallel **Worker Threads** (each with its own session and optional git worktree), shares **Project Instructions**, **Project Memory**, **Context**, and **Artifacts**, and renders a native **Hilos | Contexto** Overview panel directly inside OpenCode Desktop—without forking OpenCode.

## Architecture

- **Server plugin (`src/index.ts`)**:
  - Registers `project-coordinator` and `project-worker` agents (`ctx.agent.transform`).
  - Registers `projects.*` tools (`spawn_thread`, `send_to_thread`, `read_thread`, `report_status`, `resolve_thread`, `memory_write`, `save_artifact`).
  - Isolates code-editing threads in git worktrees (`ctx.worktree.create`).
  - Injects live Project Instructions, `MEMORY.md`, and active thread state via `ctx.session.instructions.entry.put`.
  - Wakes up the Coordinator automatically via `ctx.session.synthetic` (`↩`) when threads finish, fail, open a PR, or wait for approval/input.
  - Exposes typed RPC (`src/rpc.ts`) + live events (`rpc.projects.updated`).
- **Desktop GUI plugin (`gui/plugin.toml`, `gui/init.ts`)**:
  - Adds a **Proyectos** section to the OpenCode Desktop sidebar (`sidebar.section`).
  - Hides worker thread sessions from the flat session list (`Sessions.SetOwner(..., { hideFromList: true })`) so they stay organized inside the project.
  - Adds the right-hand **Hilos | Contexto** Overview panel (`ctx.AddPanel`) grouping threads by `Esperando tu respuesta`, `Listos para revisar`, `Trabajando`, `Integrando`, `Inactivos`, and `Resueltos`.
  - Provides **Nuevo proyecto** modal dialog and command palette shortcuts (`/new-project`, `Ctrl/Cmd+Shift+P`).

## Development

```bash
pnpm install
pnpm run typecheck
pnpm run typecheck:gui
```

## Loading in OpenCode V2

Add the local plugin path to `~/.config/opencode/opencode.jsonc`:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    "C:/Users/reche/Documents/Projects/opencode-projects"
  ]
}
```
