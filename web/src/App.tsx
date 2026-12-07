import React, { useCallback, useEffect, useRef, useState } from 'react';
import { BookOpen, Brain, Settings } from 'lucide-react';
import { ChatWindow, type ToolCallCardItem, type UiMessage } from './components/ChatWindow';
import { MarimoOrb, type MarimoOrbState } from './components/MarimoOrb';
import { MemoryDrawer } from './components/MemoryDrawer';
import { SettingsModal } from './components/SettingsModal';
import {
  confirmToolCall,
  getLlmStatus,
  getSettings,
  streamChat,
  updateSettings,
  type AppSettings,
  type AttachedTextFile,
  type LlmStatus
} from './lib/api';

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

export const App: React.FC = () => {
  const [settings, setSettings] = useState<AppSettings>(FALLBACK_SETTINGS);
  const [llmStatus, setLlmStatus] = useState<LlmStatus | null>(null);
  const [checkingConnection, setCheckingConnection] = useState(false);

  const [messages, setMessages] = useState<UiMessage[]>([]);
  const [attachedFile, setAttachedFile] = useState<AttachedTextFile | null>(null);
  const [isStreaming, setIsStreaming] = useState(false);
  const [isReadingOrTool, setIsReadingOrTool] = useState(false);

  const [memoryOpen, setMemoryOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);

  const abortRef = useRef<AbortController | null>(null);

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
  }, []);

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
    setIsStreaming(true);
    setIsReadingOrTool(Boolean(attachmentToSend));

    const controller = new AbortController();
    abortRef.current = controller;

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

            case 'error':
              setIsReadingOrTool(false);
              patchAssistant((m) => ({
                ...m,
                content: m.content
                  ? `${m.content}\n\n[Error: ${event.data.message}]`
                  : `Error: ${event.data.message}`
              }));
              break;

            case 'done':
              setIsReadingOrTool(false);
              break;
          }
        },
        controller.signal
      );
    } catch (err) {
      if (!controller.signal.aborted) {
        const msg = err instanceof Error ? err.message : String(err);
        patchAssistant((m) => ({
          ...m,
          content: m.content ? `${m.content}\n\n[Error: ${msg}]` : `Error: ${msg}`
        }));
        refreshConnection();
      }
    } finally {
      abortRef.current = null;
      setIsStreaming(false);
      setIsReadingOrTool(false);
    }
  };

  const handleConfirmTool = async (runId: string, toolCallId: string, approved: boolean) => {
    try {
      await confirmToolCall(runId, toolCallId, approved);
    } catch {
      // stream may have closed
    }
  };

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
        llmStatus={llmStatus}
        checkingConnection={checkingConnection}
        attachedFile={attachedFile}
        onAttachFile={setAttachedFile}
        onSendMessage={handleSendMessage}
        onStopStreaming={() => abortRef.current?.abort()}
        onClearChat={() => setMessages([])}
        onConfirmTool={handleConfirmTool}
        onApplyPreset={handleApplyPreset}
        onRetryConnection={refreshConnection}
      />

      <MemoryDrawer open={memoryOpen} onClose={() => setMemoryOpen(false)} />

      <SettingsModal
        open={settingsOpen}
        settings={settings}
        onClose={() => setSettingsOpen(false)}
        onSettingsUpdated={setSettings}
        onStatusUpdated={setLlmStatus}
      />
    </div>
  );
};
