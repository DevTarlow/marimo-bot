import cors from 'cors';
import express from 'express';
import {
  loadMcpConfig,
  loadSettings,
  saveMcpConfig,
  saveSettings,
  setMcpToolConfirmOverride,
  type AppSettings,
  type McpConfig
} from './config.js';
import {
  abortChatRun,
  allowToolForRun,
  checkLlmStatus,
  getPendingToolTarget,
  resolveToolConfirmation,
  runChatTurn,
  wrapUpConversation,
  type ChatTurnInput,
  type ClientChatMessage
} from './llm.js';
import { McpManager } from './mcp.js';
import {
  buildSystemPrompt,
  clearCompletedReminders,
  ensureDataDir,
  isDefaultSoulContent,
  listMemoryFiles,
  readMemoryFile,
  restoreDefaultSoul,
  setReminderCompleted,
  writeMemoryFile
} from './memory.js';
import {
  buildGroundedGreeting,
  checkDueReminders,
  listDueReminders,
  snoozeReminder
} from './reminders.js';
import { formatMcpRoutingSection, getActiveTools, toOpenAiTools } from './tools.js';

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
  const mcpSection = formatMcpRoutingSection(activeTools, mcpManager.getStatuses(mcpConfig));
  const systemPrompt = await buildSystemPrompt({ mcpSection });
  const toolsChars =
    activeTools.length > 0 ? JSON.stringify(toOpenAiTools(activeTools)).length : 0;
  res.json({
    ok: true,
    service: 'marimo-bot',
    activeToolCount: activeTools.length,
    builtinToolCount: activeTools.filter((t) => t.source === 'builtin').length,
    mcpToolCount: activeTools.filter((t) => t.source === 'mcp').length,
    promptOverheadTokens: Math.ceil((systemPrompt.length + toolsChars) / 4)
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
    res.json({
      path: filePath,
      content,
      ...(filePath.trim() === 'SOUL.md' ? { isDefault: isDefaultSoulContent(content) } : {})
    });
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
    res.json({
      ok: true,
      path: filePath,
      ...(filePath.trim() === 'SOUL.md' ? { isDefault: isDefaultSoulContent(content) } : {})
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/soul/restore-default', async (_req, res) => {
  try {
    const result = await restoreDefaultSoul();
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/reminders/clear-completed', async (_req, res) => {
  try {
    const result = await clearCompletedReminders();
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.get('/api/reminders/due', async (req, res) => {
  try {
    const peek = req.query.peek === '1' || req.query.peek === 'true';
    if (peek) {
      const { due } = await listDueReminders();
      res.json({ due, newlyDue: [] });
      return;
    }
    const result = await checkDueReminders();
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/reminders/complete', async (req, res) => {
  try {
    const { query } = (req.body ?? {}) as { query?: string };
    if (typeof query !== 'string' || !query.trim()) {
      res.status(400).json({ error: '"query" string is required.' });
      return;
    }
    const result = await setReminderCompleted(query.trim(), true);
    res.json({ ok: result.status === 'updated' || result.status === 'unchanged', ...result });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/reminders/snooze', async (req, res) => {
  try {
    const { query, minutes } = (req.body ?? {}) as { query?: string; minutes?: number };
    if (typeof query !== 'string' || !query.trim()) {
      res.status(400).json({ error: '"query" string is required.' });
      return;
    }
    const snoozeMinutes =
      typeof minutes === 'number' && Number.isFinite(minutes) && minutes > 0 ? minutes : 15;
    const result = await snoozeReminder(query.trim(), snoozeMinutes);
    res.json({ ok: result.status === 'snoozed', ...result });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.get('/api/greeting', async (_req, res) => {
  try {
    const result = await buildGroundedGreeting();
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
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
  await mcpManager.sync(config, true);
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
  const abortIfOpen = () => {
    if (!res.writableEnded) {
      abortController.abort();
    }
  };
  req.on('aborted', abortIfOpen);
  res.on('close', abortIfOpen);

  try {
    const [settings, mcpConfig] = await Promise.all([loadSettings(), loadMcpConfig()]);
    await runChatTurn(input, settings, mcpManager, mcpConfig, res, abortController);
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

app.post('/api/chat/abort', (req, res) => {
  const { runId } = (req.body ?? {}) as { runId?: string };
  if (typeof runId !== 'string' || !runId.trim()) {
    res.status(400).json({ error: 'runId is required.' });
    return;
  }
  const aborted = abortChatRun(runId);
  res.json({ ok: true, aborted });
});

app.post('/api/chat/confirm', async (req, res) => {
  const { runId, toolCallId, approved, alwaysAllow } = (req.body ?? {}) as {
    runId?: string;
    toolCallId?: string;
    approved?: boolean;
    alwaysAllow?: boolean;
  };
  if (typeof runId !== 'string' || typeof toolCallId !== 'string' || typeof approved !== 'boolean') {
    res.status(400).json({ error: 'runId, toolCallId, and approved (boolean) are required.' });
    return;
  }

  const target = getPendingToolTarget(runId, toolCallId);
  if (!target) {
    res.status(404).json({ error: 'No matching pending tool confirmation.' });
    return;
  }

  if (approved && alwaysAllow && target.serverId) {
    try {
      const updatedConfig = await setMcpToolConfirmOverride(
        target.serverId,
        target.originalToolName,
        false
      );
      mcpManager.updateConfig(updatedConfig);
      allowToolForRun(runId, target.serverId, target.originalToolName);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
      return;
    }
  }

  const { found } = resolveToolConfirmation(runId, toolCallId, approved);
  if (!found) {
    res.status(404).json({ error: 'No matching pending tool confirmation.' });
    return;
  }

  res.json({ ok: true });
});

app.post('/api/chat/wrap-up', async (req, res) => {
  try {
    const { messages } = (req.body ?? {}) as { messages?: ClientChatMessage[] };
    const settings = await loadSettings();
    const saved = await wrapUpConversation(messages ?? [], settings);
    res.json({ ok: true, ...saved });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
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
