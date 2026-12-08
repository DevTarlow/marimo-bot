declare global {
  interface Window {
    __MARIMO_API_URL__?: string;
    __TAURI_INTERNALS__?: {
      invoke?: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
    };
  }
}

export function getApiBaseUrl(): string {
  const injected =
    typeof window !== 'undefined' && typeof window.__MARIMO_API_URL__ === 'string'
      ? window.__MARIMO_API_URL__.trim()
      : '';
  const raw = injected || import.meta.env.VITE_API_URL || 'http://127.0.0.1:3456';
  return raw.replace(/\/+$/, '');
}

export interface SamplingOverrides {
  temperature?: number;
  top_p?: number;
  top_k?: number;
  min_p?: number;
  presence_penalty?: number;
}

export type NotificationSound = 'chime' | 'bell' | 'soft-ping' | 'none';

export interface AppSettings {
  endpoint: string;
  model: string;
  enableThinking: boolean;
  useCustomSampling: boolean;
  samplingOverrides: SamplingOverrides;
  theme: 'light' | 'dark-moss';
  reminderAlertsEnabled: boolean;
  muteReminderSound: boolean;
  notificationSound: NotificationSound;
  notificationVolume: number;
}

export interface LlmStatus {
  connected: boolean;
  endpoint: string;
  model: string;
  models: string[];
  error?: string;
}

export interface HealthInfo {
  ok: boolean;
  activeToolCount: number;
  builtinToolCount: number;
  mcpToolCount: number;
  promptOverheadTokens?: number;
}

export interface MemoryFileEntry {
  path: string;
  label: string;
  kind: 'core' | 'note';
}

export interface McpServerConfig {
  id: string;
  name: string;
  enabled: boolean;
  requireConfirm: boolean;
  transport: 'stdio' | 'http';
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  enabledTools: Record<string, boolean>;
  toolConfirmOverrides?: Record<string, boolean>;
}

export interface DiscoveredMcpTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  enabled: boolean;
  requireConfirm: boolean;
}

export interface McpServerStatus {
  id: string;
  name: string;
  enabled: boolean;
  requireConfirm: boolean;
  transport: 'stdio' | 'http';
  connected: boolean;
  instructions?: string;
  error?: string;
  tools: DiscoveredMcpTool[];
}

export interface McpStateResponse {
  config: { servers: McpServerConfig[] };
  statuses: McpServerStatus[];
  activeToolCount: number;
  builtinToolCount: number;
  mcpToolCount: number;
}

export interface ChatTurnMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface AttachedTextFile {
  name: string;
  content: string;
}

export type ChatStreamEvent =
  | { type: 'run_started'; data: { runId: string; enableThinking: boolean } }
  | { type: 'thinking'; data: { text: string } }
  | { type: 'token'; data: { text: string } }
  | {
      type: 'tool_confirm_required';
      data: {
        runId: string;
        toolCallId: string;
        toolName: string;
        originalToolName?: string;
        serverId?: string;
        serverName?: string;
        arguments: Record<string, unknown>;
      };
    }
  | {
      type: 'tool_start';
      data: {
        toolCallId: string;
        toolName: string;
        serverName?: string;
        source: 'builtin' | 'mcp';
        arguments: Record<string, unknown>;
      };
    }
  | {
      type: 'tool_result';
      data: {
        toolCallId: string;
        toolName: string;
        serverName?: string;
        status: 'completed' | 'denied' | 'error';
        result: string;
        writtenFile?: string;
      };
    }
  | { type: 'error'; data: { message: string; code?: string; endpoint?: string } }
  | { type: 'done'; data: { runId: string; maxRoundsReached?: boolean } };

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const resp = await fetch(`${getApiBaseUrl()}${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {})
    }
  });

  if (!resp.ok) {
    const errBody = (await resp.json().catch(() => ({}))) as { error?: string };
    throw new Error(errBody.error || `Request failed (${resp.status})`);
  }

  return resp.json() as Promise<T>;
}

export function getHealth(): Promise<HealthInfo> {
  return requestJson<HealthInfo>('/api/health');
}

export function getLlmStatus(): Promise<LlmStatus> {
  return requestJson<LlmStatus>('/api/llm/status');
}

export function getSettings(): Promise<AppSettings> {
  return requestJson<AppSettings>('/api/settings');
}

export function updateSettings(patch: Partial<AppSettings>): Promise<AppSettings> {
  return requestJson<AppSettings>('/api/settings', {
    method: 'PUT',
    body: JSON.stringify(patch)
  });
}

export function getMemoryList(): Promise<{ files: MemoryFileEntry[] }> {
  return requestJson<{ files: MemoryFileEntry[] }>('/api/memory');
}

export function getMemoryFile(
  filePath: string
): Promise<{ path: string; content: string; isDefault?: boolean }> {
  const params = new URLSearchParams({ path: filePath });
  return requestJson<{ path: string; content: string; isDefault?: boolean }>(
    `/api/memory/file?${params.toString()}`
  );
}

export function saveMemoryFile(
  filePath: string,
  content: string
): Promise<{ ok: boolean; path: string; isDefault?: boolean }> {
  return requestJson<{ ok: boolean; path: string; isDefault?: boolean }>('/api/memory/file', {
    method: 'PUT',
    body: JSON.stringify({ path: filePath, content })
  });
}

export function restoreDefaultSoul(): Promise<{ ok: boolean; file: string; content: string }> {
  return requestJson<{ ok: boolean; file: string; content: string }>(
    '/api/soul/restore-default',
    {
      method: 'POST'
    }
  );
}

export interface ScheduledReminder {
  id: string;
  rawLine: string;
  task: string;
  dueLabel: string;
  dueTimestamp: number;
}

export interface DueRemindersResponse {
  due: ScheduledReminder[];
  newlyDue: ScheduledReminder[];
}

export interface GroundedGreetingResponse {
  greeting: string | null;
  dueCount: number;
  yesterdayFile?: string;
}

export function clearCompletedReminders(): Promise<{
  ok: boolean;
  file: string;
  removedCount: number;
  content: string;
}> {
  return requestJson<{ ok: boolean; file: string; removedCount: number; content: string }>(
    '/api/reminders/clear-completed',
    {
      method: 'POST'
    }
  );
}

export function getDueReminders(): Promise<DueRemindersResponse> {
  return requestJson<DueRemindersResponse>('/api/reminders/due');
}

export function completeReminderDirect(query: string): Promise<{ ok: boolean; status: string }> {
  return requestJson<{ ok: boolean; status: string }>('/api/reminders/complete', {
    method: 'POST',
    body: JSON.stringify({ query })
  });
}

export function snoozeReminderDirect(
  query: string,
  minutes = 15
): Promise<{ ok: boolean; status: string; dueLabel?: string }> {
  return requestJson<{ ok: boolean; status: string; dueLabel?: string }>('/api/reminders/snooze', {
    method: 'POST',
    body: JSON.stringify({ query, minutes })
  });
}

export function getGreeting(): Promise<GroundedGreetingResponse> {
  return requestJson<GroundedGreetingResponse>('/api/greeting');
}

export function getMcpState(): Promise<McpStateResponse> {
  return requestJson<McpStateResponse>('/api/mcp');
}

export function saveMcpConfig(config: { servers: McpServerConfig[] }): Promise<McpStateResponse> {
  return requestJson<McpStateResponse>('/api/mcp', {
    method: 'PUT',
    body: JSON.stringify(config)
  });
}

export function refreshMcp(): Promise<McpStateResponse> {
  return requestJson<McpStateResponse>('/api/mcp/refresh', {
    method: 'POST'
  });
}

export function confirmToolCall(
  runId: string,
  toolCallId: string,
  approved: boolean,
  alwaysAllow = false
): Promise<{ ok: boolean }> {
  return requestJson<{ ok: boolean }>('/api/chat/confirm', {
    method: 'POST',
    body: JSON.stringify({ runId, toolCallId, approved, alwaysAllow })
  });
}

export async function abortChatRun(runId: string): Promise<void> {
  try {
    await fetch(`${getApiBaseUrl()}/api/chat/abort`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ runId }),
      keepalive: true
    });
  } catch {
    // ignore network error during abort
  }
}

export function wrapUpChat(
  messages: ChatTurnMessage[]
): Promise<{ ok: boolean; file: string; entry: string; summary: string }> {
  return requestJson<{ ok: boolean; file: string; entry: string; summary: string }>(
    '/api/chat/wrap-up',
    {
      method: 'POST',
      body: JSON.stringify({ messages })
    }
  );
}

export async function streamChat(
  params: {
    messages: ChatTurnMessage[];
    attachment?: AttachedTextFile | null;
    enableThinking: boolean;
  },
  onEvent: (event: ChatStreamEvent) => void,
  signal?: AbortSignal
): Promise<void> {
  const resp = await fetch(`${getApiBaseUrl()}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
    signal
  });

  if (!resp.ok || !resp.body) {
    const errText = await resp.text().catch(() => '');
    throw new Error(errText || `Chat stream failed (${resp.status})`);
  }

  const reader = resp.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  const dispatchBlock = (rawBlock: string) => {
    const lines = rawBlock.split(/\r?\n/);
    let eventType = 'message';
    const dataLines: string[] = [];

    for (const line of lines) {
      if (line.startsWith('event:')) {
        eventType = line.slice('event:'.length).trim();
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice('data:'.length).trim());
      }
    }

    if (dataLines.length === 0) return;
    try {
      const parsed = JSON.parse(dataLines.join('\n'));
      onEvent({ type: eventType, data: parsed } as ChatStreamEvent);
    } catch {
      // ignore malformed SSE JSON chunk
    }
  };

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const blocks = buffer.split(/\r?\n\r?\n/);
    buffer = blocks.pop() ?? '';
    for (const block of blocks) {
      if (block.trim()) {
        dispatchBlock(block);
      }
    }
  }

  if (buffer.trim()) {
    dispatchBlock(buffer);
  }
}
