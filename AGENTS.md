# AGENTS.md, Marimo Bot

Marimo Bot (MiniCPM Edition) v0.3 is a local-first desktop companion: a React 19 + Vite 8 SPA in `web/` talking to an Express 5 + TypeScript server in `server/` over `/api`, with SSE streaming for chat. The entry point is `server/src/index.ts` (`npm run dev` starts it and Vite together). It expects an OpenAI-compatible model server, defaults to `MiniCPM5-15B-A2.5B` at `http://127.0.0.1:8080/v1`, and keeps all state as plain Markdown and JSON in `data/`. There is no cloud dependency and no auth layer; everything is meant to run on loopback.

## Hard rules

1. Never commit `data/` runtime files (only `data/mcp.example.json` is tracked), `.env*`, credentials, or real MCP config that contains absolute paths or tokens. The `.gitignore` covers these; do not force-add.
2. Do not edit or commit generated output: `node_modules/`, `server/dist/`, `web/dist/`, `src-tauri/target/`, or `src-tauri/gen/`.
3. Deleting `data/` is destructive. It removes notes, pinned memory, reminders, settings, and MCP setup; only starter Markdown and default JSON regenerate. Do not do it without asking.

## Commands

```bash
npm install
npm run dev
npm run typecheck
npm test
npm run build
npm run start
npm run tauri:dev
npm run tauri:build
```

There is no lint script yet. `npm run start` runs the compiled API only (`node server/dist/index.js`) and does not serve the web build. Desktop checks also run `(cd src-tauri && cargo check)` and `npx tauri build --debug`.

## Development flow

1. Plan the change and state it when the approach is not obvious.
2. Implement it.
3. Run the checks above.
4. Commit when the task is done and the checks pass. One task, one commit.
5. Do not push. Tarlow says "push" when he wants the branch on GitHub.

Commit subject: `feat(scope):`, `fix(scope):`, `docs:`, `refactor:`, `test:`,
`chore:`, or `ui:`, phrased as a sentence about the change. Body: what changed,
why it is that way, and what was verified.

## Documentation

README.md and AGENTS.md move with the code. When a change makes either one wrong
or incomplete, update it in the same commit. Weave the new fact into the existing
sections and voice; leave untouched prose alone.

- README.md follows commands, behavior, configuration, data files, and limits.
- AGENTS.md follows workflow, rules, layout, and checks.

## Layout

- `server/src/index.ts`: Express app, API routes, SSE chat endpoint.
- `server/src/llm.ts`: chat turn loop, sampling presets, tool calls, confirmations.
- `server/src/tools.ts`: built-in memory, skill, and reminder tools, MCP tool exposure.
- `server/src/skills.ts`: `data/skills/*/SKILL.md` frontmatter scanner and on-demand loader.
- `server/src/reminders.ts`: `@YYYY-MM-DD HH:MM` due reminder checks, state deduplication, snooze, and grounded greeting.
- `server/src/mcp.ts`: MCP client manager for stdio and Streamable HTTP.
- `server/src/memory.ts`: Markdown memory files, daily notes, system prompt.
- `server/src/config.ts`: settings and MCP config types, defaults, sanitizers.
- `web/src/App.tsx`: SPA shell, state, SSE event handling, due-reminder polling.
- `web/src/components/`: chat, settings, memory drawer, file drop, orb.
- `web/src/lib/api.ts`: typed API client and SSE parser.
- `web/src/lib/alerts.ts`: browser notification and Web Audio chime helpers.
- `src-tauri/src/lib.rs`: Tauri v2 tray icon/due-badge polling, close-to-tray, global shortcut registration (`desktop.json`), and window creation with `window.__MARIMO_API_URL__`.
- `src-tauri/src/server.rs`: Managed `server/` lifecycle (port resolution, external server reuse, `/api/health` readiness wait, clean termination).
- `src-tauri/src/main.rs`: Linux WebKitGTK DMA-BUF workaround and desktop entrypoint.
- `src-tauri/tauri.conf.json`: Tauri v2 window, Vite dev/dist wiring, and CSP settings.
- `src-tauri/Cargo.toml`: Rust dependencies for the Tauri v2 desktop shell.
- `skills.example/`: tracked starter `SKILL.md` templates.
- `data/`: local runtime state (gitignored except `mcp.example.json`).
- `web/public/`: PWA manifest and icons.
- `package.json`: workspace scripts for `server` and `web`.
