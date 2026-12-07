import cors from 'cors';
import express from 'express';
import {
  loadMcpConfig,
  loadSettings,
  saveMcpConfig,
  saveSettings,
  type AppSettings,
  type McpConfig
} from './config.js';
import {
  checkLlmStatus,
  resolveToolConfirmation,
  runChatTurn,
  type ChatTurnInput
} from './llm.js';
import { McpManager } from './mcp.js';
import {
  ensureDataDir,
  listMemoryFiles,
  readMemoryFile,
  writeMemoryFile
} from './memory.js';
import { getActiveTools } from './tools.js';

const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number(process.env.PORT || 3456);

const app = express();
app.use(
  cors({
    origin: true,
    methods: ['GET', 'POST', 'PUT', 'OPTIONS'],
    allowedHeaders: ['Content-Type']
  })
);
app.use(express.json({ limit: '512kb' }));

const mcpManager = new McpManager();

app.get('/api/health', async (_req, res) => {
  const mcpConfig = await loadMcpConfig();
  const activeTools = getActiveTools(mcpManager, mcpConfig);
  res.json({
    ok: true,
    activeToolCount: activeTools.length,
    builtinToolCount: activeTools.filter((t) => t.source === 'builtin').length,
    mcpToolCount: activeTools.filter((t) => t.source === 'mcp').length
  });
});

app.get('/api/llm/status', async (_req, res) => {
  const settings = await loadSettings();
  const status = await checkLlmStatus(settings);
  res.json(status);
});

app.get('/api/settings', async (_req, res) => {
  const settings = await loadSettings();
  res.json(settings);
});

app.put('/api/settings', async (req, res) => {
  try {
    const body = (req.body ?? {}) as Partial<AppSettings>;
    const saved = await saveSettings(body);
    res.json(saved);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.get('/api/memory', async (_req, res) => {
  try {
    const files = await listMemoryFiles();
    res.json({ files });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.get('/api/memory/file', async (req, res) => {
  try {
    const filePath = typeof req.query.path === 'string' ? req.query.path : '';
    const content = await readMemoryFile(filePath);
    res.json({ path: filePath, content });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.put('/api/memory/file', async (req, res) => {
  try {
    const { path: filePath, content } = (req.body ?? {}) as { path?: string; content?: string };
    if (typeof filePath !== 'string' || typeof content !== 'string') {
      res.status(400).json({ error: 'Both "path" and "content" strings are required.' });
      return;
    }
    await writeMemoryFile(filePath, content);
    res.json({ ok: true, path: filePath });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.get('/api/mcp', async (_req, res) => {
  const config = await loadMcpConfig();
  const statuses = mcpManager.getStatuses(config);
  const activeTools = getActiveTools(mcpManager, config);
  res.json({
    config,
    statuses,
    activeToolCount: activeTools.length,
    builtinToolCount: activeTools.filter((t) => t.source === 'builtin').length,
    mcpToolCount: activeTools.filter((t) => t.source === 'mcp').length
  });
});

app.put('/api/mcp', async (req, res) => {
  try {
    const body = (req.body ?? {}) as Partial<McpConfig>;
    const saved = await saveMcpConfig(body);
    await mcpManager.sync(saved);
    const statuses = mcpManager.getStatuses(saved);
    const activeTools = getActiveTools(mcpManager, saved);
    res.json({
      config: saved,
      statuses,
      activeToolCount: activeTools.length,
      builtinToolCount: activeTools.filter((t) => t.source === 'builtin').length,
      mcpToolCount: activeTools.filter((t) => t.source === 'mcp').length
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/mcp/refresh', async (_req, res) => {
  const config = await loadMcpConfig();
  await mcpManager.sync(config);
  const statuses = mcpManager.getStatuses(config);
  const activeTools = getActiveTools(mcpManager, config);
  res.json({
    config,
    statuses,
    activeToolCount: activeTools.length,
    builtinToolCount: activeTools.filter((t) => t.source === 'builtin').length,
    mcpToolCount: activeTools.filter((t) => t.source === 'mcp').length
  });
});

app.post('/api/chat', async (req, res) => {
  const input = (req.body ?? {}) as ChatTurnInput;

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  const abortController = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) {
      abortController.abort();
    }
  });

  try {
    const [settings, mcpConfig] = await Promise.all([loadSettings(), loadMcpConfig()]);
    await runChatTurn(input, settings, mcpManager, mcpConfig, res, abortController.signal);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (!res.writableEnded) {
      res.write(`event: error\ndata: ${JSON.stringify({ message })}\n\n`);
      res.write(`event: done\ndata: ${JSON.stringify({ runId: 'error' })}\n\n`);
    }
  } finally {
    if (!res.writableEnded) {
      res.end();
    }
  }
});

app.post('/api/chat/confirm', (req, res) => {
  const { runId, toolCallId, approved } = (req.body ?? {}) as {
    runId?: string;
    toolCallId?: string;
    approved?: boolean;
  };
  if (typeof runId !== 'string' || typeof toolCallId !== 'string' || typeof approved !== 'boolean') {
    res.status(400).json({ error: 'runId, toolCallId, and approved (boolean) are required.' });
    return;
  }

  const found = resolveToolConfirmation(runId, toolCallId, approved);
  if (!found) {
    res.status(404).json({ error: 'No matching pending tool confirmation.' });
    return;
  }

  res.json({ ok: true });
});

async function start(): Promise<void> {
  await ensureDataDir();
  const [, mcpConfig] = await Promise.all([loadSettings(), loadMcpConfig()]);

  const server = app.listen(PORT, HOST, () => {
    console.log(`Marimo server listening on http://${HOST}:${PORT}`);
  });

  // Sync enabled MCP servers in background so HTTP readiness is immediate.
  mcpManager.sync(mcpConfig).catch((err) => {
    console.error('Initial MCP sync failed:', err);
  });

  const shutdown = async () => {
    await mcpManager.disconnectAll();
    server.close(() => process.exit(0));
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

start().catch((err) => {
  console.error('Failed to start Marimo server:', err);
  process.exit(1);
});
