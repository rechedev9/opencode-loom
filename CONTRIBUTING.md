# Contributing

Contributions are welcome!

## Workflow

1. Fork the repository and create a branch from `main`.
2. Install dependencies with `pnpm install`.
3. Follow the rules in [AGENTS.md](AGENTS.md) (no `as` casts, no `!` assertions, no `Reflect.*` in `gui/`).
4. Run the full check gate before opening a PR:

```sh
pnpm run check
```

5. Open a pull request describing what changed and how you verified it in OpenCode Desktop.
