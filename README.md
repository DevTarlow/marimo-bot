<p align="center">
  <img src="./marimo-logo.png" alt="Marimo Bot logo" width="160" />
</p>

# Marimo Bot (MiniCPM Edition) v0.3

> **Note:** This project is under active development and changing rapidly. Building in public.

A calm, 100% local-first desktop companion tuned for **OpenBMB `MiniCPM5-15B-A2.5B`** and local OpenAI-compatible servers (`LM Studio`, `Ollama`, `llama.cpp`).

- **Zero cloud:** No cloud API keys, no telemetry, no token-cost meters.
- **Plain Markdown memory:** `data/SOUL.md`, `data/MEMORY.md`, `data/REMINDERS.md`, and `data/notes/YYYY-MM-DD.md`.
- **Minimal MCP client:** Supports `tools/list` and `tools/call` over `stdio` and Streamable HTTP, with per-tool checkboxes and `Allow` / `Always allow` / `Deny` confirmation cards.
- **Sidecar-friendly layout:** Static Vite SPA (`web/dist/`) plus a pure JS/TS Node server (`server/`) that honors `MARIMO_DATA_DIR` for a Tauri v2 sidecar.

## Requirements

- Node.js `^20.19.0` or `>=22.12.0` (the range Vite 8 supports).
- A local OpenAI-compatible model server. The default endpoint is `http://127.0.0.1:8080/v1`; the llama.cpp command below is sized for a 12 GB GPU.

No cloud account or API key is required.

---

## Quick Start

### 1. Install and Run

```bash
npm install
npm run dev
```

- Frontend: `http://127.0.0.1:5173`
- Backend API: `http://127.0.0.1:3456`

On first run, `server/` automatically creates `data/` with starter `SOUL.md`, `MEMORY.md`, `REMINDERS.md`, `settings.json`, `mcp.json`, and `notes/`.

### 2. Connect a Local Model

1. **LM Studio (Recommended):** Load `MiniCPM5-15B-A2.5B`, start the local server, and click **Use :1234** (`http://127.0.0.1:1234/v1`) in the setup card or Settings.
2. **Ollama:** Start Ollama and click **Use :11434** (`http://127.0.0.1:11434/v1`).
3. **Power User (`llama.cpp`):**
   ```bash
   llama-server -hf openbmb/MiniCPM5-15B-A2.5B-GGUF:Q4_K_M -c 16384 -fa on -ctk q8_0 -ctv q8_0 --jinja --min-p 0 --host 127.0.0.1 --port 8080
   ```
   - `--jinja` enables tool calling.
   - `--min-p 0` prevents repetition loops on MiniCPM5.
   - `-c 16384` gives comfortable OS headroom on 12 GB GPUs.

### Thinking Mode Presets

Toggle the **Thinking** pill in the top bar anytime. By default, Marimo sends OpenBMB's recommended `MiniCPM5-15B-A2.5B` sampling parameters per request (unless overridden in `Settings` or `data/settings.json`):

- **Thinking OFF (default):** `enable_thinking: false`, `temperature: 0.7`, `top_p: 0.80`, `top_k: 20`, `min_p: 0.0`, `presence_penalty: 1.5`
- **Thinking ON:** `enable_thinking: true`, `temperature: 1.0`, `top_p: 0.95`, `min_p: 0.0`

---

## Configuration

| Variable or file | Default | Meaning |
|---|---|---|
| `HOST` | `127.0.0.1` | Address the server binds to. |
| `PORT` | `3456` | Server port. |
| `MARIMO_DATA_DIR` | `data/` at the repo root | Directory for memory, notes, and config. A relative value resolves from the process working directory. |
| `VITE_API_URL` | `http://127.0.0.1:3456` | Base URL the web app calls. Read when Vite starts or builds. |
| `data/settings.json` | generated defaults | Endpoint, model ID, default thinking mode, sampling overrides, theme, reminder alerts toggle, sound mute, sound & volume. |
| `data/mcp.json` | `{"servers":[]}` | MCP servers, enabled tools, and confirmation overrides. |
| `data/desktop.json` | `{"shortcut":"CommandOrControl+Shift+M"}` | Tauri desktop shell config (global summon shortcut). |

## Data and state

Everything the bot knows lives in `data/`:

- `SOUL.md`: system persona and behavior rules.
- `MEMORY.md`: pinned facts.
- `REMINDERS.md`: Markdown checklist (optional `@YYYY-MM-DD HH:MM` local timestamps trigger in-app banners, a chat reminder message, browser notifications, and a configurable Web Audio alert without waking the model).
- `reminder-state.json`: tracks already-notified reminder occurrences.
- `notes/YYYY-MM-DD.md`: daily notes, one file per day.
- `skills/*/SKILL.md`: personal on-demand skills with YAML frontmatter (`name`, `description`). Only a 1-line catalog stays in context; `load_skill` loads full instructions when needed. See `skills.example/` for starter templates.
- `settings.json`, `mcp.json`, and `desktop.json`: app, MCP, and Tauri desktop shortcut config.

`data/*` is gitignored except `data/mcp.example.json`. Chat history is stored in the browser under the `marimo.chat.history.v1` localStorage key; use **New chat** or **Wrap up & save note** above the composer to reset or summarize a thread into today's daily note. Delete a note or memory file to forget that item. Deleting all of `data/` resets the app: starter Markdown and default JSON regenerate, but notes, pinned facts, and MCP setup are gone.

---

## Install as a Standalone Desktop Window (PWA)

1. Open `http://127.0.0.1:5173` in Chrome, Edge, or Brave.
2. Click the **Install Marimo Bot** icon in the address bar (or browser menu -> **Cast, save, and share** -> **Install page as app**).
3. Resize the installed window into a ~420px corner companion on your desktop.

---

## MCP Configuration

You can add MCP servers in **Settings -> MCP Servers & Tool Filter**, or copy `data/mcp.example.json` to `data/mcp.json` and restart or click **Refresh**.

- New MCP servers default to `requireConfirm: true`, pausing tool execution in chat until you click **Allow**, **Always allow** (saved per tool in `data/mcp.json`), or **Deny**. You can also toggle **Ask** / **Auto-allow** per tool in Settings.
- Use the per-tool checkboxes in Settings to keep total active tools under ~10 so small local models pick tools accurately.
- Connected MCP servers' `instructions` and active tools are surfaced in the system prompt ahead of Marimo's local Markdown tools so external apps and dashboards take priority when targeted.

### Optional: Local Web Fetch via MCP

Marimo has no built-in URL fetcher or web crawler. If you want opt-in page fetching with `requireConfirm: true` per request, add a local fetch MCP server (for example `mcp-server-fetch` via `uvx`) in **Settings -> MCP Servers & Tool Filter** or `data/mcp.json`:

```json
{
  "id": "fetch",
  "name": "Local Web Fetch",
  "enabled": true,
  "requireConfirm": true,
  "transport": "stdio",
  "command": "uvx",
  "args": ["mcp-server-fetch"],
  "enabledTools": { "fetch": true },
  "toolConfirmOverrides": {}
}
```

---

## Desktop Shell (Tauri v2)

`src-tauri/` wraps the static `web/` SPA in a narrow `420×720` companion window (`Marimo Bot`) with a system tray (`Show / Hide` and `Quit`; left-click toggles, unminimizes, and focuses), a due-reminder tray badge and tooltip (`Marimo Bot` vs `Marimo Bot — N due`, polled lightly via `/api/reminders/due?peek=1`), and a global summon shortcut (`CommandOrControl+Shift+M` by default, stored in `data/desktop.json`). Closing the window hides it to the tray; `Quit` in the tray unregisters the shortcut, stops the managed `server/` child if Tauri spawned it, and exits cleanly.

On launch (dev and built binary), `src-tauri/` checks whether a healthy `marimo-bot` server is already listening on `127.0.0.1:3456` (or `MARIMO_PORT`/`PORT`) and reuses it if present; otherwise it spawns `node` with `MARIMO_DATA_DIR` pointing at `data/`, waits for `/api/health`, and injects the resolved URL (`window.__MARIMO_API_URL__`) into the webview. Node.js is still required on `PATH` (or via `MARIMO_NODE_BIN`).

### Prerequisites (Linux)

- Rust toolchain (`rustc` and `cargo`, e.g. via `rustup`).
- System dev packages (Ubuntu/Debian):
  ```bash
  sudo apt install build-essential pkg-config libssl-dev libwebkit2gtk-4.1-dev \
    libayatana-appindicator3-dev librsvg2-dev libxdo-dev patchelf
  ```

### Dev and Build Commands

```bash
# Launch the Tauri desktop shell (automatically starts Vite and server/ if not already running)
npm run tauri:dev
```

```bash
# Build server/dist/, web/dist/, and the Tauri desktop binary (debug / release, no installers bundled)
npx tauri build --debug
npm run tauri:build
```

---

## Scripts and packaging

```bash
npm run typecheck   # Typecheck server/ and web/
npm test            # Run server and web unit tests
npm run build       # Build server/dist/ and static web/dist/
npm run start       # Run the compiled API (node server/dist/index.js)
npm run tauri:dev   # Start Vite and launch the Tauri v2 desktop window
npm run tauri:build # Build web/dist/ and the Tauri v2 desktop binary
```

`npm run start` does not serve the web build. Preview the built SPA with `npm --workspace=web run preview`, or serve `web/dist/` from any static host.

- `web/` builds strictly to static files in `web/dist/` and routes all backend requests through `web/src/lib/api.ts` (`VITE_API_URL`, default `http://127.0.0.1:3456`).
- `server/` uses zero native C++ addons and honors `MARIMO_DATA_DIR` for custom app-data paths when bundled as a Tauri v2 sidecar later.

## Checks

```bash
npm run typecheck
npm test
npm run build
(cd src-tauri && cargo check)
npx tauri build --debug
```

There is no lint script in `package.json` yet.

## Known limits

- One attachment per message, 100 KB max, plain text only (`.txt`, `.md`, `.markdown`, `.json`, `.csv`, `.tsv`, `.log`, `.yaml`, `.yml`). Binary files are rejected.
- A chat turn stops after 8 tool rounds.
- The context meter estimates tokens against 16384 and does not trim history. Long chats can exceed the model's context window.
- MCP connection attempts time out after 10 seconds. New MCP servers default to asking for confirmation before each tool runs.
- The API has no authentication and accepts any CORS origin. Keep `HOST` on `127.0.0.1`.
- The web app has a PWA manifest but no service worker, so the shell is not cached offline.
- Vite falls back to another port when 5173 is busy (`strictPort: false`).
