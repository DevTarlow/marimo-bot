# Marimo Bot (MiniCPM Edition) v0.1

> **Note:** This project is under active development and changing rapidly. Building in public.

A calm, 100% local-first desktop companion tuned for **OpenBMB `MiniCPM5-15B-A2.5B`** and local OpenAI-compatible servers (`LM Studio`, `Ollama`, `llama.cpp`).

- **Zero cloud:** No cloud API keys, no telemetry, no token-cost meters.
- **Plain Markdown memory:** `data/SOUL.md`, `data/MEMORY.md`, `data/REMINDERS.md`, and `data/notes/YYYY-MM-DD.md`.
- **Minimal MCP client:** Supports `tools/list` and `tools/call` over `stdio` and Streamable HTTP, with per-tool checkboxes and `Allow` / `Deny` confirmation cards.
- **Tauri-ready:** Static Vite SPA (`web/dist/`) + pure JS/TS Node sidecar (`server/`).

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

## Install as a Standalone Desktop Window (PWA)

1. Open `http://127.0.0.1:5173` in Chrome, Edge, or Brave.
2. Click the **Install Marimo Bot** icon in the address bar (or browser menu -> **Cast, save, and share** -> **Install page as app**).
3. Resize the installed window into a ~420px corner companion on your desktop.

---

## MCP Configuration

You can add MCP servers in **Settings -> MCP Servers & Tool Filter**, or copy `data/mcp.example.json` to `data/mcp.json` and restart or click **Refresh**.

- New MCP servers default to `requireConfirm: true`, pausing tool execution in chat until you click **Allow** or **Deny**.
- Use the per-tool checkboxes in Settings to keep total active tools under ~10 so small local models pick tools accurately.

---

## Scripts & Tauri v2 Readiness

```bash
npm run typecheck   # Typecheck server/ and web/
npm run build       # Build server/dist/ and static web/dist/
npm run start       # Run compiled server (node server/dist/index.js)
```

- `web/` builds strictly to static files in `web/dist/` and routes all backend requests through `web/src/lib/api.ts` (`VITE_API_URL`, default `http://127.0.0.1:3456`).
- `server/` uses zero native C++ addons and honors `MARIMO_DATA_DIR` for custom app-data paths when bundled as a Tauri v2 sidecar.
