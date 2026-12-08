import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  Brain,
  ChevronDown,
  ListChecks,
  NotebookPen,
  Settings,
  Sprout
} from 'lucide-react';
import { ChatWindow, type ToolCallCardItem, type UiMessage } from './components/ChatWindow';
import { MarimoOrb, type MarimoOrbState } from './components/MarimoOrb';
import { MemoryDrawer, todayNotePath } from './components/MemoryDrawer';
import { SettingsModal } from './components/SettingsModal';
import {
  abortChatRun,
  completeReminderDirect,
  confirmToolCall,
  getDueReminders,
  getGreeting,
  getHealth,
  getLlmStatus,
  getSettings,
  snoozeReminderDirect,
  streamChat,
  updateSettings,
  wrapUpChat,
  type AppSettings,
  type AttachedTextFile,
  type LlmStatus,
  type ScheduledReminder
} from './lib/api';
import {
  focusDesktopWindow,
  getNotificationPermission,
  playReminderChime,
  requestNotificationPermission,
  showDueNotifications,
  syncTrayDueCount,
  unlockAudio
} from './lib/alerts';

const CHAT_STORAGE_KEY = 'marimo.chat.history.v1';
const LAST_ACTIVE_STORAGE_KEY = 'marimo.lastActiveAt.v1';
const IDLE_GAP_MS = 15 * 60 * 1000;
const DUE_POLL_INTERVAL_MS = 30 * 1000;
const DEFAULT_CONTEXT_LIMIT = 16384;
const DEFAULT_PROMPT_OVERHEAD_TOKENS = 450;

const FALLBACK_SETTINGS: AppSettings = {
  endpoint: 'http://127.0.0.1:8080/v1',
  model: 'MiniCPM5-15B-A2.5B',
  enableThinking: false,
  useCustomSampling: false,
  samplingOverrides: {},
  theme: 'light',
  reminderAlertsEnabled: true,
  muteReminderSound: false,
  notificationSound: 'chime',
  notificationVolume: 70
};

function formatReminderAlertMessage(items: ScheduledReminder[]): string {
  if (items.length === 1) {
    return `Reminder due: ${items[0].task} (${items[0].dueLabel}).`;
  }
  const lines = items.map((item) => `- ${item.task} (${item.dueLabel})`);
  return `Reminders due now:\n${lines.join('\n')}`;
}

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
  const [memoryMenuOpen, setMemoryMenuOpen] = useState(false);
  const [memoryInitialPath, setMemoryInitialPath] = useState('MEMORY.md');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [orbSettled, setOrbSettled] = useState(false);
  const [dueReminders, setDueReminders] = useState<ScheduledReminder[]>([]);
  const [greeting, setGreeting] = useState<string | null>(null);
  const [notificationPermission, setNotificationPermission] = useState<
    NotificationPermission | 'unsupported'
  >(getNotificationPermission);

  const abortRef = useRef<AbortController | null>(null);
  const currentRunIdRef = useRef<string | null>(null);
  const settledTimerRef = useRef<number | null>(null);
  const promptedAlertsRef = useRef(false);
  const pollingDueRef = useRef(false);
  const notifiedInSessionRef = useRef<Set<string>>(new Set());
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const settingsLoadedRef = useRef(false);
  const memoryMenuRef = useRef<HTMLDivElement | null>(null);

  const triggerSettledOrb = useCallback(() => {
    setOrbSettled(true);
    if (settledTimerRef.current !== null) {
      window.clearTimeout(settledTimerRef.current);
    }
    settledTimerRef.current = window.setTimeout(() => {
      setOrbSettled(false);
      settledTimerRef.current = null;
    }, 1400);
  }, []);

  const ensureAlertPermissionsFromGesture = useCallback(async (askNotification: boolean) => {
    await unlockAudio();
    if (askNotification && getNotificationPermission() === 'default') {
      const nextPerm = await requestNotificationPermission();
      setNotificationPermission(nextPerm);
    } else {
      setNotificationPermission(getNotificationPermission());
    }
  }, []);

  const pollDueReminders = useCallback(async () => {
    if (!settingsRef.current.reminderAlertsEnabled) {
      setDueReminders([]);
      syncTrayDueCount(0);
      return;
    }
    if (pollingDueRef.current) return;
    pollingDueRef.current = true;
    try {
      const resp = await getDueReminders();
      if (!settingsRef.current.reminderAlertsEnabled) {
        setDueReminders([]);
        syncTrayDueCount(0);
        return;
      }
      setDueReminders(resp.due);
      syncTrayDueCount(resp.due.length);
      const freshItems = resp.newlyDue.filter((item) => !notifiedInSessionRef.current.has(item.id));
      const activeIds = new Set(resp.due.map((d) => d.id));
      for (const id of notifiedInSessionRef.current) {
        if (!activeIds.has(id)) {
          notifiedInSessionRef.current.delete(id);
        }
      }
      if (freshItems.length > 0) {
        for (const item of freshItems) {
          notifiedInSessionRef.current.add(item.id);
        }
        const currentSettings = settingsRef.current;
        if (!currentSettings.muteReminderSound) {
          void playReminderChime(
            currentSettings.notificationSound,
            currentSettings.notificationVolume
          );
        }
        showDueNotifications(freshItems, () => {
          focusDesktopWindow();
        });
        const alertMsg: UiMessage = {
          id: makeId(),
          role: 'assistant',
          content: formatReminderAlertMessage(freshItems)
        };
        setMessages((prev) => [...prev, alertMsg]);
      }
    } catch {
      // ignore if backend is unavailable
    } finally {
      pollingDueRef.current = false;
    }
  }, []);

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
        settingsLoadedRef.current = true;
        settingsRef.current = loaded;
        setSettings(loaded);
        if (loaded.reminderAlertsEnabled) {
          void pollDueReminders();
        }
        return getLlmStatus();
      })
      .then((status) => setLlmStatus(status))
      .catch(() => {
        refreshConnection();
      });
    refreshHealth();

    const now = Date.now();
    let shouldCheckGreeting = messages.length === 0;
    try {
      const prevRaw = localStorage.getItem(LAST_ACTIVE_STORAGE_KEY);
      if (prevRaw) {
        const prevTs = Number(prevRaw);
        if (Number.isFinite(prevTs) && now - prevTs >= IDLE_GAP_MS) {
          shouldCheckGreeting = true;
        }
      } else {
        shouldCheckGreeting = true;
      }
      localStorage.setItem(LAST_ACTIVE_STORAGE_KEY, String(now));
    } catch {
      // ignore storage errors
    }

    if (shouldCheckGreeting) {
      getGreeting()
        .then((resp) => {
          if (resp.greeting) {
            setGreeting(resp.greeting);
          }
        })
        .catch(() => {
          // ignore if backend unavailable
        });
    }
  }, []);

  useEffect(() => {
    const handleFocus = () => {
      void refreshConnection();
      if (settingsRef.current.reminderAlertsEnabled) {
        void pollDueReminders();
      }
      try {
        localStorage.setItem(LAST_ACTIVE_STORAGE_KEY, String(Date.now()));
      } catch {
        // ignore storage errors
      }
    };

    const handleVisibility = () => {
      if (document.visibilityState === 'hidden') {
        try {
          localStorage.setItem(LAST_ACTIVE_STORAGE_KEY, String(Date.now()));
        } catch {
          // ignore
        }
      }
    };

    window.addEventListener('focus', handleFocus);
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      window.removeEventListener('focus', handleFocus);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [refreshConnection, pollDueReminders]);

  useEffect(() => {
    if (!settings.reminderAlertsEnabled) {
      setDueReminders([]);
      syncTrayDueCount(0);
      return;
    }

    if (settingsLoadedRef.current) {
      void pollDueReminders();
    }

    const intervalId = window.setInterval(() => {
      void pollDueReminders();
    }, DUE_POLL_INTERVAL_MS);

    return () => {
      window.clearInterval(intervalId);
    };
  }, [settings.reminderAlertsEnabled, pollDueReminders]);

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
    if (!memoryMenuOpen) return;

    const handlePointerDown = (e: PointerEvent) => {
      if (memoryMenuRef.current && !memoryMenuRef.current.contains(e.target as Node)) {
        setMemoryMenuOpen(false);
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMemoryMenuOpen(false);
      }
    };

    window.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [memoryMenuOpen]);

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
    const shouldAskNotifications = !promptedAlertsRef.current;
    promptedAlertsRef.current = true;
    void ensureAlertPermissionsFromGesture(shouldAskNotifications);
    setGreeting(null);

    try {
      localStorage.setItem(LAST_ACTIVE_STORAGE_KEY, String(Date.now()));
    } catch {
      // ignore
    }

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
              const writtenFile = event.data.writtenFile;
              if (event.data.status === 'completed') {
                setMemoryRefreshKey((k) => k + 1);
                refreshHealth();
                if (writtenFile) {
                  triggerSettledOrb();
                  if (writtenFile === 'REMINDERS.md') {
                    void pollDueReminders();
                  }
                }
              }
              patchAssistant((m) => {
                const existing = m.toolCalls ?? [];
                const idx = existing.findIndex((t) => t.toolCallId === event.data.toolCallId);
                const nextSavedFiles =
                  event.data.status === 'completed' && writtenFile
                    ? m.savedFiles?.includes(writtenFile)
                      ? m.savedFiles
                      : [...(m.savedFiles ?? []), writtenFile]
                    : m.savedFiles;

                if (idx >= 0) {
                  const updated = [...existing];
                  updated[idx] = {
                    ...updated[idx],
                    status: event.data.status,
                    result: event.data.result
                  };
                  return { ...m, toolCalls: updated, savedFiles: nextSavedFiles };
                }
                return {
                  ...m,
                  savedFiles: nextSavedFiles,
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
      triggerSettledOrb();
      setChatNotice(`Saved wrap-up to ${saved.file}`);
      setTimeout(() => setChatNotice(null), 4500);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setChatNotice(`Wrap-up failed: ${msg}`);
    } finally {
      setIsWrappingUp(false);
    }
  };

  const handleOpenMemoryAt = (filePath: string) => {
    setMemoryMenuOpen(false);
    setMemoryInitialPath(filePath);
    setMemoryOpen(true);
  };

  const handleCompleteDueReminder = async (reminder: ScheduledReminder) => {
    void ensureAlertPermissionsFromGesture(false);
    await completeReminderDirect(reminder.rawLine);
    setMemoryRefreshKey((k) => k + 1);
    triggerSettledOrb();
    await pollDueReminders();
  };

  const handleSnoozeDueReminder = async (reminder: ScheduledReminder) => {
    void ensureAlertPermissionsFromGesture(false);
    await snoozeReminderDirect(reminder.rawLine, 15);
    setMemoryRefreshKey((k) => k + 1);
    triggerSettledOrb();
    await pollDueReminders();
  };

  const handleEnableAlerts = async () => {
    await ensureAlertPermissionsFromGesture(true);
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
      : orbSettled
        ? 'settled'
        : llmStatus !== null && !llmStatus.connected
          ? 'sleepy'
          : 'idle';

  const statusDotClass =
    llmStatus === null ? '' : llmStatus.connected ? 'connected' : 'disconnected';

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <MarimoOrb state={orbState} hasDue={dueReminders.length > 0} size={38} />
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

          <div className="memory-menu-wrap" ref={memoryMenuRef}>
            <button
              type="button"
              className={`pill-btn ${memoryOpen || memoryMenuOpen ? 'active' : ''}`}
              onClick={() => setMemoryMenuOpen((v) => !v)}
              aria-haspopup="menu"
              aria-expanded={memoryMenuOpen}
              title="Open Soul, Memory, Reminders, or Notes"
            >
              <BookOpen size={13} />
              Memory
              {dueReminders.length > 0 && <span className="menu-due-dot" aria-hidden="true" />}
              <ChevronDown size={12} />
            </button>

            {memoryMenuOpen && (
              <div className="memory-menu" role="menu" aria-label="Memory sections">
                <button
                  type="button"
                  role="menuitem"
                  className="memory-menu-item"
                  onClick={() => handleOpenMemoryAt('SOUL.md')}
                >
                  <Sprout size={14} />
                  <span>Soul</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="memory-menu-item"
                  onClick={() => handleOpenMemoryAt('MEMORY.md')}
                >
                  <BookOpen size={14} />
                  <span>Memory</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="memory-menu-item"
                  onClick={() => handleOpenMemoryAt('REMINDERS.md')}
                >
                  <ListChecks size={14} />
                  <span>Reminders</span>
                  {dueReminders.length > 0 && (
                    <span className="memory-menu-badge">{dueReminders.length}</span>
                  )}
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="memory-menu-item"
                  onClick={() => handleOpenMemoryAt(todayNotePath())}
                >
                  <NotebookPen size={14} />
                  <span>Today&apos;s notes</span>
                </button>
              </div>
            )}
          </div>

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
        greeting={greeting}
        dueReminders={dueReminders}
        notificationPermission={notificationPermission}
        estimatedContextTokens={estimatedContextTokens}
        contextLimitTokens={DEFAULT_CONTEXT_LIMIT}
        llmStatus={llmStatus}
        checkingConnection={checkingConnection}
        attachedFile={attachedFile}
        onAttachFile={setAttachedFile}
        onSendMessage={handleSendMessage}
        onResendMessage={handleSendMessage}
        onStopStreaming={handleStopStreaming}
        onNewChat={handleNewChat}
        onWrapUpChat={handleWrapUpChat}
        onConfirmTool={handleConfirmTool}
        onApplyPreset={handleApplyPreset}
        onRetryConnection={refreshConnection}
        onOpenMemory={handleOpenMemoryAt}
        onCompleteDueReminder={handleCompleteDueReminder}
        onSnoozeDueReminder={handleSnoozeDueReminder}
        onEnableAlerts={handleEnableAlerts}
        onDismissGreeting={() => setGreeting(null)}
      />

      <MemoryDrawer
        open={memoryOpen}
        initialPath={memoryInitialPath}
        refreshKey={memoryRefreshKey}
        onClose={() => {
          setMemoryOpen(false);
          refreshHealth();
          void pollDueReminders();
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
