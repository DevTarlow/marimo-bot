import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, Brain, Settings } from 'lucide-react';
import { ChatWindow, type ToolCallCardItem, type UiMessage } from './components/ChatWindow';
import { MarimoOrb, type MarimoOrbState } from './components/MarimoOrb';
import { MemoryDrawer } from './components/MemoryDrawer';
import { SettingsModal } from './components/SettingsModal';
import {
  abortChatRun,
  confirmToolCall,
  getHealth,
  getLlmStatus,
  getSettings,
  streamChat,
  updateSettings,
  wrapUpChat,
  type AppSettings,
  type AttachedTextFile,
  type LlmStatus
} from './lib/api';

const CHAT_STORAGE_KEY = 'marimo.chat.history.v1';
const DEFAULT_CONTEXT_LIMIT = 16384;
const DEFAULT_PROMPT_OVERHEAD_TOKENS = 450;

const FALLBACK_SETTINGS: AppSettings = {
  endpoint: 'http://127.0.0.1:8080/v1',
  model: 'MiniCPM5-15B-A2.5B',
  enableThinking: false,
  useCustomSampling: false,
  samplingOverrides: {},
  theme: 'light'
};

function makeId(): string {
  return Math.random().toString(36).slice(2) + Date.now().toString(36);
}

function isRawFetchError(message: string): boolean {
  const lower = message.trim().toLowerCase();
  return (
    lower === 'fetch failed' ||
    lower === 'failed to fetch' ||
    lower.includes('networkerror when attempting to fetch') ||
    lower.includes('load failed')
  );
}

function formatUnreachableMessage(endpoint: string): string {
  return `Could not reach the local LLM server at ${endpoint}. Make sure it is running and check your endpoint in Settings.`;
}

function loadSavedMessages(): UiMessage[] {
  try {
    const raw = localStorage.getItem(CHAT_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (m): m is UiMessage =>
          Boolean(m && typeof m === 'object' && (m.role === 'user' || m.role === 'assistant'))
      )
      .map((m) => ({
        ...m,
        content: typeof m.content === 'string' ? m.content : '',
        toolCalls: Array.isArray(m.toolCalls)
          ? m.toolCalls.map((tc) =>
              tc.status === 'pending_confirm' || tc.status === 'running'
                ? { ...tc, status: 'error' as const, result: 'Interrupted before completion.' }
                : tc
            )
          : undefined
      }))
      .filter(
        (m) =>
          m.role === 'user' ||
          m.content.length > 0 ||
          (m.thinking && m.thinking.trim().length > 0) ||
          (m.toolCalls && m.toolCalls.length > 0)
      );
  } catch {
    return [];
  }
}

export const App: React.FC = () => {
  const [settings, setSettings] = useState<AppSettings>(FALLBACK_SETTINGS);
  const [llmStatus, setLlmStatus] = useState<LlmStatus | null>(null);
  const [checkingConnection, setCheckingConnection] = useState(false);

  const [messages, setMessages] = useState<UiMessage[]>(loadSavedMessages);
  const [attachedFile, setAttachedFile] = useState<AttachedTextFile | null>(null);
  const [isStreaming, setIsStreaming] = useState(false);
  const [isReadingOrTool, setIsReadingOrTool] = useState(false);
  const [isWrappingUp, setIsWrappingUp] = useState(false);
  const [chatNotice, setChatNotice] = useState<string | null>(null);
  const [promptOverheadTokens, setPromptOverheadTokens] = useState(DEFAULT_PROMPT_OVERHEAD_TOKENS);
  const [memoryRefreshKey, setMemoryRefreshKey] = useState(0);

  const [memoryOpen, setMemoryOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const currentRunIdRef = useRef<string | null>(null);

  const refreshHealth = useCallback(async () => {
    try {
      const health = await getHealth();
      if (typeof health.promptOverheadTokens === 'number' && health.promptOverheadTokens > 0) {
        setPromptOverheadTokens(health.promptOverheadTokens);
      }
    } catch {
      // ignore if server unavailable
    }
  }, []);

  const refreshConnection = useCallback(async () => {
    setCheckingConnection(true);
    try {
      const status = await getLlmStatus();
      setLlmStatus(status);
    } catch (err) {
      setLlmStatus({
        connected: false,
        endpoint: settings.endpoint,
        model: settings.model,
        models: [],
        error: err instanceof Error ? err.message : 'Backend unavailable'
      });
    } finally {
      setCheckingConnection(false);
    }
  }, [settings.endpoint, settings.model]);

  useEffect(() => {
    getSettings()
      .then((loaded) => {
        setSettings(loaded);
        return getLlmStatus();
      })
      .then((status) => setLlmStatus(status))
      .catch(() => {
        refreshConnection();
      });
    refreshHealth();
  }, []);

  useEffect(() => {
    const handleFocus = () => {
      void refreshConnection();
    };
    window.addEventListener('focus', handleFocus);
    return () => window.removeEventListener('focus', handleFocus);
  }, [refreshConnection]);

  useEffect(() => {
    try {
      if (messages.length === 0) {
        localStorage.removeItem(CHAT_STORAGE_KEY);
      } else {
        localStorage.setItem(CHAT_STORAGE_KEY, JSON.stringify(messages));
      }
    } catch {
      // ignore quota/storage errors
    }
  }, [messages]);

  useEffect(() => {
    document.documentElement.setAttribute(
      'data-theme',
      settings.theme === 'dark-moss' ? 'dark-moss' : 'light'
    );
  }, [settings.theme]);

  const handleToggleThinking = async () => {
    const nextVal = !settings.enableThinking;
    setSettings((prev) => ({ ...prev, enableThinking: nextVal }));
    try {
      const saved = await updateSettings({ enableThinking: nextVal });
      setSettings(saved);
    } catch {
      // keep optimistic UI state if offline
    }
  };

  const handleApplyPreset = async (endpoint: string) => {
    setCheckingConnection(true);
    try {
      const saved = await updateSettings({ endpoint });
      setSettings(saved);
      const status = await getLlmStatus();
      setLlmStatus(status);
    } finally {
      setCheckingConnection(false);
    }
  };

  const handleSendMessage = async (text: string) => {
    const userMsg: UiMessage = {
      id: makeId(),
      role: 'user',
      content: text,
      attachmentName: attachedFile?.name
    };
    const assistantId = makeId();
    const assistantPlaceholder: UiMessage = {
      id: assistantId,
      role: 'assistant',
      content: '',
      thinking: '',
      toolCalls: []
    };

    const nextHistory = [...messages, userMsg];
    const attachmentToSend = attachedFile;

    setMessages([...nextHistory, assistantPlaceholder]);
    setAttachedFile(null);
    setChatNotice(null);
    setIsStreaming(true);
    setIsReadingOrTool(Boolean(attachmentToSend));

    const controller = new AbortController();
    abortRef.current = controller;
    currentRunIdRef.current = null;

    const patchAssistant = (updater: (msg: UiMessage) => UiMessage) => {
      setMessages((prev) => prev.map((m) => (m.id === assistantId ? updater(m) : m)));
    };

    try {
      await streamChat(
        {
          messages: nextHistory.map((m) => ({ role: m.role, content: m.content })),
          attachment: attachmentToSend,
          enableThinking: settings.enableThinking
        },
        (event) => {
          switch (event.type) {
            case 'run_started':
              currentRunIdRef.current = event.data.runId;
              break;

            case 'thinking':
              setIsReadingOrTool(false);
              patchAssistant((m) => ({
                ...m,
                thinking: (m.thinking ?? '') + event.data.text
              }));
              break;

            case 'token':
              setIsReadingOrTool(false);
              patchAssistant((m) => ({
                ...m,
                content: m.content + event.data.text
              }));
              break;

            case 'tool_confirm_required': {
              setIsReadingOrTool(true);
              const item: ToolCallCardItem = {
                toolCallId: event.data.toolCallId,
                runId: event.data.runId,
                toolName: event.data.toolName,
                serverName: event.data.serverName,
                source: 'mcp',
                arguments: event.data.arguments,
                status: 'pending_confirm'
              };
              patchAssistant((m) => ({
                ...m,
                toolCalls: [...(m.toolCalls ?? []), item]
              }));
              break;
            }

            case 'tool_start': {
              setIsReadingOrTool(true);
              patchAssistant((m) => {
                const existing = m.toolCalls ?? [];
                const idx = existing.findIndex((t) => t.toolCallId === event.data.toolCallId);
                if (idx >= 0) {
                  const updated = [...existing];
                  updated[idx] = { ...updated[idx], status: 'running' };
                  return { ...m, toolCalls: updated };
                }
                return {
                  ...m,
                  toolCalls: [
                    ...existing,
                    {
                      toolCallId: event.data.toolCallId,
                      toolName: event.data.toolName,
                      serverName: event.data.serverName,
                      source: event.data.source,
                      arguments: event.data.arguments,
                      status: 'running'
                    }
                  ]
                };
              });
              break;
            }

            case 'tool_result': {
              setIsReadingOrTool(false);
              if (event.data.status === 'completed') {
                setMemoryRefreshKey((k) => k + 1);
                refreshHealth();
              }
              patchAssistant((m) => {
                const existing = m.toolCalls ?? [];
                const idx = existing.findIndex((t) => t.toolCallId === event.data.toolCallId);
                if (idx >= 0) {
                  const updated = [...existing];
                  updated[idx] = {
                    ...updated[idx],
                    status: event.data.status,
                    result: event.data.result
                  };
                  return { ...m, toolCalls: updated };
                }
                return {
                  ...m,
                  toolCalls: [
                    ...existing,
                    {
                      toolCallId: event.data.toolCallId,
                      toolName: event.data.toolName,
                      serverName: event.data.serverName,
                      arguments: {},
                      status: event.data.status,
                      result: event.data.result
                    }
                  ]
                };
              });
              break;
            }

            case 'error': {
              setIsReadingOrTool(false);
              const rawMsg = event.data.message || 'Unknown error';
              const unreachable = event.data.code === 'llm_unreachable' || isRawFetchError(rawMsg);
              const targetEndpoint = event.data.endpoint ?? settings.endpoint;
              const displayMsg = isRawFetchError(rawMsg)
                ? formatUnreachableMessage(targetEndpoint)
                : rawMsg;

              if (unreachable) {
                setLlmStatus((prev) => ({
                  connected: false,
                  endpoint: targetEndpoint,
                  model: prev?.model ?? settings.model,
                  models: [],
                  error: displayMsg
                }));
              }

              patchAssistant((m) => ({
                ...m,
                content: unreachable
                  ? m.content
                    ? `${m.content}\n\n${displayMsg}`
                    : displayMsg
                  : m.content
                    ? `${m.content}\n\n[Error: ${displayMsg}]`
                    : `Error: ${displayMsg}`
              }));
              break;
            }

            case 'done':
              setIsReadingOrTool(false);
              break;
          }
        },
        controller.signal
      );
    } catch (err) {
      if (!controller.signal.aborted) {
        const rawMsg = err instanceof Error ? err.message : String(err);
        const unreachable = isRawFetchError(rawMsg);
        const displayMsg = unreachable ? formatUnreachableMessage(settings.endpoint) : rawMsg;
        if (unreachable) {
          setLlmStatus((prev) => ({
            connected: false,
            endpoint: settings.endpoint,
            model: prev?.model ?? settings.model,
            models: [],
            error: displayMsg
          }));
        }
        patchAssistant((m) => ({
          ...m,
          content: unreachable
            ? m.content
              ? `${m.content}\n\n${displayMsg}`
              : displayMsg
            : m.content
              ? `${m.content}\n\n[Error: ${displayMsg}]`
              : `Error: ${displayMsg}`
        }));
        refreshConnection();
      }
    } finally {
      if (controller.signal.aborted) {
        setMessages((prev) =>
          prev
            .map((m) => {
              if (m.id !== assistantId) return m;
              const updatedTools = m.toolCalls?.map((tc) =>
                tc.status === 'pending_confirm' || tc.status === 'running'
                  ? { ...tc, status: 'error' as const, result: 'Stopped by user.' }
                  : tc
              );
              return { ...m, toolCalls: updatedTools };
            })
            .filter(
              (m) =>
                m.id !== assistantId ||
                m.content.length > 0 ||
                (m.thinking && m.thinking.trim().length > 0) ||
                (m.toolCalls && m.toolCalls.length > 0)
            )
        );
      }
      abortRef.current = null;
      currentRunIdRef.current = null;
      setIsStreaming(false);
      setIsReadingOrTool(false);
    }
  };

  const handleStopStreaming = () => {
    const runId = currentRunIdRef.current;
    abortRef.current?.abort();
    if (runId) {
      void abortChatRun(runId);
    }
  };

  const handleNewChat = () => {
    if (isStreaming) return;
    setMessages([]);
    setAttachedFile(null);
    setChatNotice(null);
  };

  const handleWrapUpChat = async () => {
    if (isStreaming || isWrappingUp || messages.length === 0) return;
    setIsWrappingUp(true);
    setChatNotice(null);
    try {
      const saved = await wrapUpChat(messages.map((m) => ({ role: m.role, content: m.content })));
      setMessages([]);
      setAttachedFile(null);
      setMemoryRefreshKey((k) => k + 1);
      refreshHealth();
      setChatNotice(`Saved wrap-up to ${saved.file}`);
      setTimeout(() => setChatNotice(null), 4500);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setChatNotice(`Wrap-up failed: ${msg}`);
    } finally {
      setIsWrappingUp(false);
    }
  };

  const handleConfirmTool = async (
    runId: string,
    toolCallId: string,
    approved: boolean,
    alwaysAllow = false
  ) => {
    try {
      await confirmToolCall(runId, toolCallId, approved, alwaysAllow);
    } catch {
      // stream may have closed
    }
  };

  const estimatedContextTokens = useMemo(() => {
    const chatChars = messages.reduce((sum, m) => sum + m.content.length + 24, 0);
    const attachmentChars = attachedFile ? attachedFile.content.length : 0;
    return promptOverheadTokens + Math.ceil((chatChars + attachmentChars) / 4);
  }, [messages, attachedFile, promptOverheadTokens]);

  const orbState: MarimoOrbState = isReadingOrTool || attachedFile
    ? 'reading'
    : isStreaming
      ? 'thinking'
      : 'idle';

  const statusDotClass =
    llmStatus === null ? '' : llmStatus.connected ? 'connected' : 'disconnected';

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <MarimoOrb state={orbState} size={38} />
          <div className="brand-meta">
            <div className="brand-title-row">
              <span className="brand-title">Marimo</span>
              <span
                className={`status-dot ${statusDotClass}`}
                title={
                  llmStatus?.connected
                    ? `Connected: ${llmStatus.endpoint}`
                    : `Disconnected: ${llmStatus?.error ?? 'checking...'}`
                }
              />
            </div>
            <span className="brand-sub">{settings.model}</span>
          </div>
        </div>

        <div className="topbar-actions">
          <button
            type="button"
            className={`pill-btn ${settings.enableThinking ? 'active' : ''}`}
            onClick={handleToggleThinking}
            title="Toggle MiniCPM5 thinking mode"
          >
            <Brain size={13} />
            Thinking
          </button>

          <button
            type="button"
            className="pill-btn"
            onClick={() => setMemoryOpen(true)}
            title="Open Markdown memory drawer"
          >
            <BookOpen size={13} />
            Memory
          </button>

          <button
            type="button"
            className="icon-btn"
            onClick={() => setSettingsOpen(true)}
            title="Settings"
            aria-label="Open settings"
          >
            <Settings size={15} />
          </button>
        </div>
      </header>

      <ChatWindow
        messages={messages}
        isStreaming={isStreaming}
        isWrappingUp={isWrappingUp}
        chatNotice={chatNotice}
        estimatedContextTokens={estimatedContextTokens}
        contextLimitTokens={DEFAULT_CONTEXT_LIMIT}
        llmStatus={llmStatus}
        checkingConnection={checkingConnection}
        attachedFile={attachedFile}
        onAttachFile={setAttachedFile}
        onSendMessage={handleSendMessage}
        onStopStreaming={handleStopStreaming}
        onNewChat={handleNewChat}
        onWrapUpChat={handleWrapUpChat}
        onConfirmTool={handleConfirmTool}
        onApplyPreset={handleApplyPreset}
        onRetryConnection={refreshConnection}
      />

      <MemoryDrawer
        open={memoryOpen}
        initialPath="MEMORY.md"
        refreshKey={memoryRefreshKey}
        onClose={() => {
          setMemoryOpen(false);
          refreshHealth();
        }}
      />

      <SettingsModal
        open={settingsOpen}
        settings={settings}
        onClose={() => {
          setSettingsOpen(false);
          refreshHealth();
        }}
        onSettingsUpdated={setSettings}
        onStatusUpdated={setLlmStatus}
      />
    </div>
  );
};
