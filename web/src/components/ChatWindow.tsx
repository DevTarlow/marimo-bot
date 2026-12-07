import React, { useEffect, useRef, useState } from 'react';
import { Check, Copy, FileText, RefreshCw, Send, Square, Trash2, Wrench } from 'lucide-react';
import type { AttachedTextFile, LlmStatus } from '../lib/api';
import { AttachTextFileButton, AttachmentPill, readValidatedTextFile } from './FileDropZone';
import { MarimoOrb } from './MarimoOrb';

export interface ToolCallCardItem {
  toolCallId: string;
  runId?: string;
  toolName: string;
  serverName?: string;
  source?: 'builtin' | 'mcp';
  arguments: Record<string, unknown>;
  status: 'pending_confirm' | 'running' | 'completed' | 'denied' | 'error';
  result?: string;
}

export interface UiMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  thinking?: string;
  attachmentName?: string;
  toolCalls?: ToolCallCardItem[];
}

interface ChatWindowProps {
  messages: UiMessage[];
  isStreaming: boolean;
  llmStatus: LlmStatus | null;
  checkingConnection: boolean;
  attachedFile: AttachedTextFile | null;
  onAttachFile: (file: AttachedTextFile | null) => void;
  onSendMessage: (text: string) => void;
  onStopStreaming: () => void;
  onClearChat: () => void;
  onConfirmTool: (runId: string, toolCallId: string, approved: boolean) => void;
  onApplyPreset: (endpoint: string) => Promise<void>;
  onRetryConnection: () => void;
}

const LLAMA_SERVER_COMMAND =
  'llama-server -hf openbmb/MiniCPM5-15B-A2.5B-GGUF:Q4_K_M -c 16384 -fa on -ctk q8_0 -ctv q8_0 --jinja --min-p 0 --host 127.0.0.1 --port 8080';

export const ChatWindow: React.FC<ChatWindowProps> = ({
  messages,
  isStreaming,
  llmStatus,
  checkingConnection,
  attachedFile,
  onAttachFile,
  onSendMessage,
  onStopStreaming,
  onClearChat,
  onConfirmTool,
  onApplyPreset,
  onRetryConnection
}) => {
  const [draft, setDraft] = useState('');
  const [dragActive, setDragActive] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  const [copiedCmd, setCopiedCmd] = useState(false);

  const feedRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    const el = feedRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [messages, isStreaming]);

  const handleTextareaChange = (val: string) => {
    setDraft(val);
    const ta = textareaRef.current;
    if (ta) {
      ta.style.height = 'auto';
      ta.style.height = `${Math.min(ta.scrollHeight, 140)}px`;
    }
  };

  const submit = () => {
    const trimmed = draft.trim();
    if ((!trimmed && !attachedFile) || isStreaming) return;
    setFileError(null);
    onSendMessage(trimmed || `Please inspect ${attachedFile?.name}`);
    setDraft('');
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      submit();
    }
  };

  const handleDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);
    setFileError(null);

    const file = e.dataTransfer.files?.[0];
    if (!file) return;

    try {
      const validated = await readValidatedTextFile(file);
      onAttachFile(validated);
    } catch (err) {
      setFileError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleCopyCommand = async () => {
    try {
      await navigator.clipboard.writeText(LLAMA_SERVER_COMMAND);
      setCopiedCmd(true);
      setTimeout(() => setCopiedCmd(false), 1800);
    } catch {
      // ignore clipboard permissions error
    }
  };

  const isDisconnected = llmStatus !== null && !llmStatus.connected;

  return (
    <div
      className={`chat-root ${dragActive ? 'drag-active' : ''}`}
      onDragEnter={(e) => {
        e.preventDefault();
        setDragActive(true);
      }}
      onDragOver={(e) => {
        e.preventDefault();
        setDragActive(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) {
          setDragActive(false);
        }
      }}
      onDrop={handleDrop}
    >
      <div className="chat-feed" ref={feedRef}>
        {isDisconnected && (
          <div className="setup-card">
            <div className="setup-header">
              <div>
                <h3>Connect a local model</h3>
                <p>
                  No local LLM server responded at <code>{llmStatus.endpoint}</code>. Pick your
                  runner below:
                </p>
              </div>
              <button
                type="button"
                className="btn"
                onClick={onRetryConnection}
                disabled={checkingConnection}
              >
                <RefreshCw size={13} />
                {checkingConnection ? 'Checking...' : 'Retry'}
              </button>
            </div>

            <div className="setup-options">
              <div className="preset-row recommended">
                <div className="preset-info">
                  <div className="preset-title">
                    1. LM Studio <span className="badge">Recommended</span>
                  </div>
                  <div className="preset-desc">
                    Zero terminal: load <code>MiniCPM5-15B-A2.5B</code>, turn on the local server,
                    and connect.
                  </div>
                </div>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => onApplyPreset('http://127.0.0.1:1234/v1')}
                >
                  Use :1234
                </button>
              </div>

              <div className="preset-row">
                <div className="preset-info">
                  <div className="preset-title">2. Ollama</div>
                  <div className="preset-desc">
                    Simple CLI fallback running OpenAI-compatible chat on port 11434.
                  </div>
                </div>
                <button
                  type="button"
                  className="btn"
                  onClick={() => onApplyPreset('http://127.0.0.1:11434/v1')}
                >
                  Use :11434
                </button>
              </div>

              <details className="preset-accordion">
                <summary>3. Power User (llama.cpp)</summary>
                <div className="preset-accordion-body">
                  <div className="preset-row">
                    <div className="preset-info">
                      <div className="preset-title">llama.cpp server</div>
                      <div className="preset-desc">Default local port 8080</div>
                    </div>
                    <button
                      type="button"
                      className="btn"
                      onClick={() => onApplyPreset('http://127.0.0.1:8080/v1')}
                    >
                      Use :8080
                    </button>
                  </div>

                  <div className="code-box">
                    {LLAMA_SERVER_COMMAND}
                    <button
                      type="button"
                      className="copy-mini-btn"
                      onClick={handleCopyCommand}
                      title="Copy llama-server command"
                      aria-label="Copy llama-server command"
                    >
                      {copiedCmd ? <Check size={12} /> : <Copy size={12} />}
                    </button>
                  </div>
                  <p className="muted-note">
                    <code>--jinja</code> enables tool calling, <code>--min-p 0</code> prevents
                    repetition loops, and <code>16384</code> context leaves comfortable OS headroom
                    on 12 GB GPUs.
                  </p>
                </div>
              </details>
            </div>
          </div>
        )}

        {messages.length === 0 && !isDisconnected && (
          <div className="empty-state">
            <MarimoOrb state="idle" size={58} />
            <h2>Marimo is ready</h2>
            <p>
              Ask a question, jot a quick note, add a reminder, or drop a plain text file here.
            </p>
          </div>
        )}

        {messages.map((msg) => (
          <div key={msg.id} className={`msg-row ${msg.role}`}>
            {msg.attachmentName && (
              <div className="msg-attachment-tag">
                <FileText size={11} />
                {msg.attachmentName}
              </div>
            )}

            {msg.thinking && msg.thinking.trim().length > 0 && (
              <details className="thinking-drawer">
                <summary>Thought process</summary>
                <div className="thinking-content">{msg.thinking}</div>
              </details>
            )}

            {msg.toolCalls &&
              msg.toolCalls.map((tc) => (
                <div
                  key={tc.toolCallId}
                  className={`tool-card ${tc.status === 'pending_confirm' ? 'pending' : ''}`}
                >
                  <div className="tool-card-head">
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      <Wrench size={13} />
                      {tc.toolName}
                    </span>
                    <span className="tool-source">
                      {tc.serverName ? `${tc.serverName} · ` : ''}
                      {tc.status === 'pending_confirm'
                        ? 'Needs confirmation'
                        : tc.status === 'running'
                          ? 'Running...'
                          : tc.status === 'denied'
                            ? 'Denied'
                            : tc.status === 'error'
                              ? 'Error'
                              : 'Done'}
                    </span>
                  </div>

                  <pre className="tool-args">{JSON.stringify(tc.arguments, null, 2)}</pre>

                  {tc.status === 'pending_confirm' && tc.runId && (
                    <div className="tool-confirm-actions">
                      <button
                        type="button"
                        className="btn btn-primary"
                        onClick={() => onConfirmTool(tc.runId!, tc.toolCallId, true)}
                      >
                        Allow
                      </button>
                      <button
                        type="button"
                        className="btn btn-danger"
                        onClick={() => onConfirmTool(tc.runId!, tc.toolCallId, false)}
                      >
                        Deny
                      </button>
                    </div>
                  )}

                  {tc.result !== undefined && (
                    <details className="tool-output">
                      <summary>View output</summary>
                      <pre>{tc.result}</pre>
                    </details>
                  )}
                </div>
              ))}

            {(msg.content.length > 0 || (msg.role === 'assistant' && isStreaming && !msg.toolCalls?.length)) && (
              <div className="msg-bubble">{msg.content || '...'}</div>
            )}
          </div>
        ))}
      </div>

      <div className="composer-wrap">
        {fileError && <div className="inline-error">{fileError}</div>}

        {attachedFile && (
          <AttachmentPill file={attachedFile} onRemove={() => onAttachFile(null)} />
        )}

        <div className="composer-box">
          <AttachTextFileButton
            disabled={isStreaming}
            onSelectFile={(f) => {
              setFileError(null);
              onAttachFile(f);
            }}
            onError={(errMsg) => setFileError(errMsg)}
          />

          <textarea
            ref={textareaRef}
            className="composer-textarea"
            rows={1}
            value={draft}
            onChange={(e) => handleTextareaChange(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="Message Marimo... (Enter to send, Shift+Enter for newline)"
          />

          {messages.length > 0 && !isStreaming && (
            <button
              type="button"
              className="icon-btn"
              onClick={onClearChat}
              title="Clear chat"
              aria-label="Clear chat"
            >
              <Trash2 size={14} />
            </button>
          )}

          {isStreaming ? (
            <button
              type="button"
              className="btn btn-danger"
              onClick={onStopStreaming}
              aria-label="Stop response"
            >
              <Square size={12} />
              Stop
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-primary"
              onClick={submit}
              disabled={!draft.trim() && !attachedFile}
              aria-label="Send message"
            >
              <Send size={13} />
              Send
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
