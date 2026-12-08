import crypto from 'node:crypto';
import type { Response } from 'express';
import { normalizeEndpoint, type AppSettings, type McpConfig } from './config.js';
import type { McpManager } from './mcp.js';
import { buildSystemPrompt, appendDailyNote } from './memory.js';
import {
  AMBIGUOUS_REMINDER_PREFIX,
  formatMcpRoutingSection,
  getActiveTools,
  toOpenAiTools,
  type UnifiedTool
} from './tools.js';

export function isLlmUnreachableError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  if (err.name === 'AbortError') return false;
  if (err.message === 'fetch failed') return true;
  const cause = (err as Error & { cause?: { code?: string } }).cause;
  if (cause && typeof cause.code === 'string') {
    return [
      'ECONNREFUSED',
      'ECONNRESET',
      'ENOTFOUND',
      'EHOSTUNREACH',
      'ENETUNREACH',
      'ETIMEDOUT',
      'UND_ERR_CONNECT_TIMEOUT',
      'UND_ERR_SOCKET'
    ].includes(cause.code);
  }
  return false;
}

export function formatLlmUnreachableMessage(endpoint: string): string {
  return `Could not reach the local LLM server at ${endpoint}. Make sure it is running and check your endpoint in Settings.`;
}

export const MAX_ATTACHMENT_BYTES = 102_400; // 100 KB

export interface ClientChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface AttachedFilePayload {
  name: string;
  content: string;
}

export interface ChatTurnInput {
  messages: ClientChatMessage[];
  attachment?: AttachedFilePayload | null;
  enableThinking?: boolean;
}

export interface LlmStatus {
  connected: boolean;
  endpoint: string;
  model: string;
  models: string[];
  error?: string;
}

interface PendingDecision {
  serverId?: string;
  originalToolName: string;
  resolve: (approved: boolean) => void;
  reject: (err: Error) => void;
}

interface ActiveRun {
  abortController: AbortController;
  toolMap: Map<string, UnifiedTool>;
}

const pendingConfirmations = new Map<string, PendingDecision>();
const activeRuns = new Map<string, ActiveRun>();

function confirmKey(runId: string, toolCallId: string): string {
  return `${runId}:${toolCallId}`;
}

export function getPendingToolTarget(
  runId: string,
  toolCallId: string
): { serverId?: string; originalToolName: string } | null {
  const entry = pendingConfirmations.get(confirmKey(runId, toolCallId));
  if (!entry) return null;
  return { serverId: entry.serverId, originalToolName: entry.originalToolName };
}

export function resolveToolConfirmation(
  runId: string,
  toolCallId: string,
  approved: boolean
): { found: boolean; serverId?: string; originalToolName?: string } {
  const key = confirmKey(runId, toolCallId);
  const entry = pendingConfirmations.get(key);
  if (!entry) return { found: false };
  pendingConfirmations.delete(key);
  entry.resolve(approved);
  return {
    found: true,
    serverId: entry.serverId,
    originalToolName: entry.originalToolName
  };
}

export function allowToolForRun(runId: string, serverId: string, originalToolName: string): void {
  const active = activeRuns.get(runId);
  if (!active) return;
  for (const tool of active.toolMap.values()) {
    if (tool.serverId === serverId && (tool.originalName ?? tool.displayName) === originalToolName) {
      tool.requireConfirm = false;
    }
  }
}

export function abortChatRun(runId: string): boolean {
  const active = activeRuns.get(runId);
  if (!active) return false;
  active.abortController.abort();
  cancelRunConfirmations(runId);
  return true;
}

function cancelRunConfirmations(runId: string): void {
  const prefix = `${runId}:`;
  for (const [key, entry] of pendingConfirmations.entries()) {
    if (key.startsWith(prefix)) {
      pendingConfirmations.delete(key);
      entry.reject(new Error('Chat stream closed'));
    }
  }
}

export async function checkLlmStatus(settings: AppSettings): Promise<LlmStatus> {
  const endpoint = normalizeEndpoint(settings.endpoint);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2500);

  try {
    const resp = await fetch(`${endpoint}/models`, {
      method: 'GET',
      signal: controller.signal
    });

    if (!resp.ok) {
      return {
        connected: false,
        endpoint,
        model: settings.model,
        models: [],
        error: `Endpoint returned HTTP ${resp.status}`
      };
    }

    const body = (await resp.json().catch(() => ({}))) as {
      data?: Array<{ id?: string }>;
    };
    const models = Array.isArray(body.data)
      ? body.data.map((m) => m.id).filter((id): id is string => Boolean(id))
      : [];

    return {
      connected: true,
      endpoint,
      model: settings.model,
      models
    };
  } catch (err) {
    const message = isLlmUnreachableError(err)
      ? formatLlmUnreachableMessage(endpoint)
      : err instanceof Error
        ? err.name === 'AbortError'
          ? 'Connection timed out'
          : err.message
        : String(err);
    return {
      connected: false,
      endpoint,
      model: settings.model,
      models: [],
      error: message
    };
  } finally {
    clearTimeout(timer);
  }
}

export function resolveSamplingParams(
  settings: AppSettings,
  enableThinking: boolean
): Record<string, number> {
  // OpenBMB recommended MiniCPM5-15B-A2.5B sampling presets
  const basePreset: Record<string, number> = enableThinking
    ? {
        temperature: 1.0,
        top_p: 0.95,
        min_p: 0.0
      }
    : {
        temperature: 0.7,
        top_p: 0.8,
        top_k: 20,
        min_p: 0.0,
        presence_penalty: 1.5
      };

  const hasOverrides =
    settings.useCustomSampling || Object.keys(settings.samplingOverrides).length > 0;
  if (!hasOverrides) {
    return basePreset;
  }

  return {
    ...basePreset,
    ...settings.samplingOverrides
  };
}

/**
 * Splits streamed assistant text around `<think>...</think>` tags even when
 * tag boundaries are split across multiple SSE chunks.
 */
class ThinkStreamParser {
  private inThink = false;
  private buffer = '';

  push(chunk: string): Array<{ type: 'thinking' | 'token'; text: string }> {
    this.buffer += chunk;
    const events: Array<{ type: 'thinking' | 'token'; text: string }> = [];

    while (this.buffer.length > 0) {
      if (!this.inThink) {
        const openIdx = this.buffer.indexOf('<think>');
        if (openIdx !== -1) {
          if (openIdx > 0) {
            events.push({ type: 'token', text: this.buffer.slice(0, openIdx) });
          }
          this.buffer = this.buffer.slice(openIdx + '<think>'.length);
          this.inThink = true;
          continue;
        }

        const safeLen = this.safePrefixLength('<think>');
        if (safeLen > 0) {
          events.push({ type: 'token', text: this.buffer.slice(0, safeLen) });
          this.buffer = this.buffer.slice(safeLen);
        }
        break;
      } else {
        const closeIdx = this.buffer.indexOf('</think>');
        if (closeIdx !== -1) {
          if (closeIdx > 0) {
            events.push({ type: 'thinking', text: this.buffer.slice(0, closeIdx) });
          }
          this.buffer = this.buffer.slice(closeIdx + '</think>'.length);
          this.inThink = false;
          continue;
        }

        const safeLen = this.safePrefixLength('</think>');
        if (safeLen > 0) {
          events.push({ type: 'thinking', text: this.buffer.slice(0, safeLen) });
          this.buffer = this.buffer.slice(safeLen);
        }
        break;
      }
    }

    return events;
  }

  flush(): Array<{ type: 'thinking' | 'token'; text: string }> {
    if (!this.buffer) return [];
    const text = this.buffer;
    this.buffer = '';
    return [{ type: this.inThink ? 'thinking' : 'token', text }];
  }

  private safePrefixLength(tag: string): number {
    const maxCheck = Math.min(this.buffer.length, tag.length - 1);
    for (let len = maxCheck; len > 0; len -= 1) {
      if (this.buffer.endsWith(tag.slice(0, len))) {
        return this.buffer.length - len;
      }
    }
    return this.buffer.length;
  }
}

interface AccumulatedToolCall {
  id: string;
  name: string;
  argumentsText: string;
}

type OpenAiConversationMessage =
  | { role: 'system' | 'user' | 'assistant'; content: string; tool_calls?: Array<{ id: string; type: 'function'; function: { name: string; arguments: string } }> }
  | { role: 'tool'; tool_call_id: string; content: string };

function writeSse(res: Response, event: string, data: unknown): void {
  if (res.writableEnded) return;
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function safeParseArguments(raw: string): Record<string, unknown> {
  if (!raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : { value: parsed };
  } catch {
    return { raw };
  }
}

export async function runChatTurn(
  input: ChatTurnInput,
  settings: AppSettings,
  mcpManager: McpManager,
  mcpConfig: McpConfig,
  res: Response,
  abortController: AbortController
): Promise<void> {
  const runId = crypto.randomUUID();
  const signal = abortController.signal;
  const enableThinking =
    typeof input.enableThinking === 'boolean' ? input.enableThinking : settings.enableThinking;

  const activeTools = getActiveTools(mcpManager, mcpConfig);
  const mcpSection = formatMcpRoutingSection(activeTools, mcpManager.getStatuses(mcpConfig));
  const systemPrompt = await buildSystemPrompt({ mcpSection });
  const toolMap = new Map<string, UnifiedTool>(activeTools.map((t) => [t.name, t]));
  const openAiTools = toOpenAiTools(activeTools);
  activeRuns.set(runId, { abortController, toolMap });

  const sanitizedMessages: OpenAiConversationMessage[] = [
    { role: 'system', content: systemPrompt }
  ];

  const history = Array.isArray(input.messages) ? input.messages : [];
  for (let i = 0; i < history.length; i += 1) {
    const msg = history[i];
    if (!msg || (msg.role !== 'user' && msg.role !== 'assistant')) continue;
    let content = typeof msg.content === 'string' ? msg.content : '';

    // Attach single dropped plain-text file context to the final user turn.
    if (i === history.length - 1 && msg.role === 'user' && input.attachment) {
      const fileContent = String(input.attachment.content ?? '');
      const byteLength = Buffer.byteLength(fileContent, 'utf8');
      if (byteLength > MAX_ATTACHMENT_BYTES) {
        writeSse(res, 'error', {
          message: `Attached file "${input.attachment.name}" exceeds the 100 KB limit.`
        });
        writeSse(res, 'done', { runId });
        return;
      }
      const safeName = pathSafeName(input.attachment.name);
      content = `${content}\n\n[Attached text file: ${safeName}]\n\`\`\`\n${fileContent}\n\`\`\``.trim();
    }

    sanitizedMessages.push({ role: msg.role, content });
  }

  writeSse(res, 'run_started', { runId, enableThinking });

  const endpoint = normalizeEndpoint(settings.endpoint);
  const sampling = resolveSamplingParams(settings, enableThinking);

  const MAX_TOOL_ROUNDS = 8;
  let blockFurtherCompleteReminder = false;

  try {
    for (let round = 0; round < MAX_TOOL_ROUNDS; round += 1) {
      if (signal.aborted) return;

      const payload: Record<string, unknown> = {
        model: settings.model,
        messages: sanitizedMessages,
        stream: true,
        chat_template_kwargs: {
          enable_thinking: enableThinking
        },
        ...sampling
      };

      if (openAiTools.length > 0) {
        payload.tools = openAiTools;
      }

      const upstream = await fetch(`${endpoint}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal
      });

      if (!upstream.ok || !upstream.body) {
        const errText = await upstream.text().catch(() => '');
        throw new Error(
          `LLM server returned HTTP ${upstream.status}${errText ? `: ${errText.slice(0, 300)}` : ''}`
        );
      }

      const reader = upstream.body.getReader();
      const decoder = new TextDecoder();
      const thinkParser = new ThinkStreamParser();

      let sseBuffer = '';
      let assistantText = '';
      const toolCallsByIndex = new Map<number, AccumulatedToolCall>();

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        sseBuffer += decoder.decode(value, { stream: true });

        const lines = sseBuffer.split(/\r?\n/);
        sseBuffer = lines.pop() ?? '';

        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line.startsWith('data:')) continue;
          const dataStr = line.slice('data:'.length).trim();
          if (!dataStr || dataStr === '[DONE]') continue;

          let parsed: {
            choices?: Array<{
              delta?: {
                content?: string | null;
                reasoning_content?: string | null;
                reasoning?: string | null;
                tool_calls?: Array<{
                  index?: number;
                  id?: string;
                  function?: { name?: string; arguments?: string };
                }>;
              };
            }>;
          };
          try {
            parsed = JSON.parse(dataStr);
          } catch {
            continue;
          }

          const delta = parsed.choices?.[0]?.delta;
          if (!delta) continue;

          const reasoningDelta = delta.reasoning_content ?? delta.reasoning;
          if (typeof reasoningDelta === 'string' && reasoningDelta.length > 0) {
            writeSse(res, 'thinking', { text: reasoningDelta });
          }

          if (typeof delta.content === 'string' && delta.content.length > 0) {
            for (const part of thinkParser.push(delta.content)) {
              if (part.type === 'token') {
                assistantText += part.text;
              }
              writeSse(res, part.type, { text: part.text });
            }
          }

          if (Array.isArray(delta.tool_calls)) {
            for (const tc of delta.tool_calls) {
              const idx = typeof tc.index === 'number' ? tc.index : 0;
              const existing = toolCallsByIndex.get(idx) ?? {
                id: tc.id ?? `call_${round}_${idx}_${crypto.randomUUID().slice(0, 8)}`,
                name: '',
                argumentsText: ''
              };
              if (tc.id) existing.id = tc.id;
              if (tc.function?.name) existing.name += tc.function.name;
              if (tc.function?.arguments) existing.argumentsText += tc.function.arguments;
              toolCallsByIndex.set(idx, existing);
            }
          }
        }
      }

      for (const part of thinkParser.flush()) {
        if (part.type === 'token') {
          assistantText += part.text;
        }
        writeSse(res, part.type, { text: part.text });
      }

      const requestedCalls = Array.from(toolCallsByIndex.entries())
        .sort(([a], [b]) => a - b)
        .map(([, call]) => call)
        .filter((call) => call.name.trim().length > 0);

      if (requestedCalls.length === 0) {
        writeSse(res, 'done', { runId });
        return;
      }

      sanitizedMessages.push({
        role: 'assistant',
        content: assistantText,
        tool_calls: requestedCalls.map((call) => ({
          id: call.id,
          type: 'function',
          function: {
            name: call.name,
            arguments: call.argumentsText || '{}'
          }
        }))
      });

      for (const call of requestedCalls) {
        if (signal.aborted) return;

        const tool = toolMap.get(call.name);
        const parsedArgs = safeParseArguments(call.argumentsText);

        if (!tool) {
          const errMsg = `Tool "${call.name}" is not available or is disabled.`;
          writeSse(res, 'tool_result', {
            toolCallId: call.id,
            toolName: call.name,
            status: 'error',
            result: errMsg
          });
          sanitizedMessages.push({
            role: 'tool',
            tool_call_id: call.id,
            content: errMsg
          });
          continue;
        }

        if (tool.requireConfirm) {
          const originalToolName = tool.originalName ?? tool.displayName;
          writeSse(res, 'tool_confirm_required', {
            runId,
            toolCallId: call.id,
            toolName: tool.displayName,
            originalToolName,
            serverId: tool.serverId,
            serverName: tool.serverName,
            arguments: parsedArgs
          });

          const approved = await waitForConfirmation(
            runId,
            call.id,
            tool.serverId,
            originalToolName,
            signal
          );
          if (!approved) {
            const deniedMsg = 'Tool execution denied by user.';
            writeSse(res, 'tool_result', {
              toolCallId: call.id,
              toolName: tool.displayName,
              serverName: tool.serverName,
              status: 'denied',
              result: deniedMsg
            });
            sanitizedMessages.push({
              role: 'tool',
              tool_call_id: call.id,
              content: deniedMsg
            });
            continue;
          }
        }

        if (tool.source === 'builtin' && tool.name === 'complete_reminder' && blockFurtherCompleteReminder) {
          const blockedMsg =
            'Blocked: a previous complete_reminder call in this turn was ambiguous. Do not retry or complete multiple reminders automatically; ask the user which specific reminder they want to update.';
          writeSse(res, 'tool_result', {
            toolCallId: call.id,
            toolName: tool.displayName,
            serverName: tool.serverName,
            status: 'error',
            result: blockedMsg
          });
          sanitizedMessages.push({
            role: 'tool',
            tool_call_id: call.id,
            content: blockedMsg
          });
          continue;
        }

        writeSse(res, 'tool_start', {
          toolCallId: call.id,
          toolName: tool.displayName,
          serverName: tool.serverName,
          source: tool.source,
          arguments: parsedArgs
        });

        try {
          const resultText = await tool.execute(parsedArgs);
          if (signal.aborted) return;
          if (
            tool.source === 'builtin' &&
            tool.name === 'complete_reminder' &&
            resultText.startsWith(AMBIGUOUS_REMINDER_PREFIX)
          ) {
            blockFurtherCompleteReminder = true;
          }
          const writtenFile = tool.getWrittenFile?.(resultText);
          writeSse(res, 'tool_result', {
            toolCallId: call.id,
            toolName: tool.displayName,
            serverName: tool.serverName,
            status: 'completed',
            result: resultText,
            ...(writtenFile ? { writtenFile } : {})
          });
          sanitizedMessages.push({
            role: 'tool',
            tool_call_id: call.id,
            content: resultText
          });
        } catch (err) {
          if (signal.aborted) return;
          const errText = err instanceof Error ? err.message : String(err);
          writeSse(res, 'tool_result', {
            toolCallId: call.id,
            toolName: tool.displayName,
            serverName: tool.serverName,
            status: 'error',
            result: `Tool error: ${errText}`
          });
          sanitizedMessages.push({
            role: 'tool',
            tool_call_id: call.id,
            content: `Tool error: ${errText}`
          });
        }
      }
    }

    writeSse(res, 'done', { runId, maxRoundsReached: true });
  } catch (err) {
    if (signal.aborted) return;
    const unreachable = isLlmUnreachableError(err);
    const message = unreachable
      ? formatLlmUnreachableMessage(endpoint)
      : err instanceof Error
        ? err.message
        : String(err);
    writeSse(res, 'error', {
      message,
      ...(unreachable ? { code: 'llm_unreachable', endpoint } : {})
    });
    writeSse(res, 'done', { runId });
  } finally {
    activeRuns.delete(runId);
    cancelRunConfirmations(runId);
  }
}

function waitForConfirmation(
  runId: string,
  toolCallId: string,
  serverId: string | undefined,
  originalToolName: string,
  signal: AbortSignal
): Promise<boolean> {
  return new Promise<boolean>((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error('Aborted'));
      return;
    }

    const key = confirmKey(runId, toolCallId);
    const onAbort = () => {
      pendingConfirmations.delete(key);
      reject(new Error('Aborted'));
    };

    signal.addEventListener('abort', onAbort, { once: true });
    pendingConfirmations.set(key, {
      serverId,
      originalToolName,
      resolve: (approved: boolean) => {
        signal.removeEventListener('abort', onAbort);
        resolve(approved);
      },
      reject: (err: Error) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      }
    });
  });
}

export async function wrapUpConversation(
  messages: ClientChatMessage[],
  settings: AppSettings
): Promise<{ file: string; entry: string; summary: string }> {
  const validMessages = (Array.isArray(messages) ? messages : []).filter(
    (m) =>
      m &&
      (m.role === 'user' || m.role === 'assistant') &&
      typeof m.content === 'string' &&
      m.content.trim().length > 0
  );

  if (validMessages.length === 0) {
    throw new Error('Nothing in the current conversation to summarize.');
  }

  const transcript = validMessages
    .slice(-24)
    .map((m) => `${m.role === 'user' ? 'User' : 'Marimo'}: ${m.content.trim()}`)
    .join('\n\n')
    .slice(-20_000);

  const endpoint = normalizeEndpoint(settings.endpoint);
  const sampling = resolveSamplingParams(settings, false);

  let resp: globalThis.Response;
  try {
    resp = await fetch(`${endpoint}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: settings.model,
        stream: false,
        chat_template_kwargs: { enable_thinking: false },
        ...sampling,
        messages: [
          {
            role: 'system',
            content:
              'Summarize the conversation into 2 to 5 concise plain Markdown bullet points (- ...) capturing key decisions, takeaways, or follow-ups. Output only the bullet points with no intro or outro.'
          },
          {
            role: 'user',
            content: transcript
          }
        ]
      })
    });
  } catch (err) {
    if (isLlmUnreachableError(err)) {
      throw new Error(formatLlmUnreachableMessage(endpoint));
    }
    throw err;
  }

  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    throw new Error(
      `LLM server returned HTTP ${resp.status}${errText ? `: ${errText.slice(0, 200)}` : ''}`
    );
  }

  const body = (await resp.json()) as {
    choices?: Array<{ message?: { content?: string | null } }>;
  };
  const raw = body.choices?.[0]?.message?.content ?? '';
  const summary = raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  if (!summary) {
    throw new Error('Model returned an empty summary.');
  }

  const indented = summary
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter(Boolean)
    .map((line) => `  ${line}`)
    .join('\n');

  const saved = await appendDailyNote(`Session wrap-up:\n${indented}`);
  return { file: saved.file, entry: saved.entry, summary };
}

function pathSafeName(name: string): string {
  return (name || 'attachment.txt').replace(/[\r\n`]/g, '').trim() || 'attachment.txt';
}
