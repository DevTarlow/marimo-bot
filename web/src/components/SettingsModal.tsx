import React, { useEffect, useState } from 'react';
import { Plus, RefreshCw, Trash2, Volume2, X } from 'lucide-react';
import {
  getLlmStatus,
  getMcpState,
  refreshMcp,
  saveMcpConfig,
  updateSettings,
  type AppSettings,
  type LlmStatus,
  type McpServerConfig,
  type McpStateResponse,
  type NotificationSound
} from '../lib/api';
import { previewReminderSound } from '../lib/alerts';

interface SettingsModalProps {
  open: boolean;
  settings: AppSettings;
  onClose: () => void;
  onSettingsUpdated: (next: AppSettings) => void;
  onStatusUpdated: (status: LlmStatus) => void;
}

function parseKeyValueLines(raw: string): Record<string, string> | undefined {
  const result: Record<string, string> = {};
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx > 0) {
      result[trimmed.slice(0, eqIdx).trim()] = trimmed.slice(eqIdx + 1).trim();
    }
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  open,
  settings,
  onClose,
  onSettingsUpdated,
  onStatusUpdated
}) => {
  const [endpoint, setEndpoint] = useState(settings.endpoint);
  const [model, setModel] = useState(settings.model);
  const [enableThinking, setEnableThinking] = useState(settings.enableThinking);
  const [theme, setTheme] = useState<'light' | 'dark-moss'>(settings.theme);
  const [reminderAlertsEnabled, setReminderAlertsEnabled] = useState(settings.reminderAlertsEnabled);
  const [muteReminderSound, setMuteReminderSound] = useState(settings.muteReminderSound);
  const [notificationSound, setNotificationSound] = useState<NotificationSound>(
    settings.notificationSound
  );
  const [notificationVolume, setNotificationVolume] = useState<number>(settings.notificationVolume);
  const [useCustomSampling, setUseCustomSampling] = useState(settings.useCustomSampling);
  const [temperatureStr, setTemperatureStr] = useState(
    settings.samplingOverrides.temperature !== undefined
      ? String(settings.samplingOverrides.temperature)
      : ''
  );
  const [topPStr, setTopPStr] = useState(
    settings.samplingOverrides.top_p !== undefined ? String(settings.samplingOverrides.top_p) : ''
  );
  const [topKStr, setTopKStr] = useState(
    settings.samplingOverrides.top_k !== undefined ? String(settings.samplingOverrides.top_k) : ''
  );
  const [minPStr, setMinPStr] = useState(
    settings.samplingOverrides.min_p !== undefined ? String(settings.samplingOverrides.min_p) : ''
  );
  const [presencePenaltyStr, setPresencePenaltyStr] = useState(
    settings.samplingOverrides.presence_penalty !== undefined
      ? String(settings.samplingOverrides.presence_penalty)
      : ''
  );

  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<string | null>(null);
  const [savingSettings, setSavingSettings] = useState(false);

  const [mcpState, setMcpState] = useState<McpStateResponse | null>(null);
  const [mcpBusy, setMcpBusy] = useState(false);
  const [mcpError, setMcpError] = useState<string | null>(null);

  const [showAddServer, setShowAddServer] = useState(false);
  const [newName, setNewName] = useState('');
  const [newTransport, setNewTransport] = useState<'stdio' | 'http'>('stdio');
  const [newCommand, setNewCommand] = useState('');
  const [newArgs, setNewArgs] = useState('');
  const [newEnv, setNewEnv] = useState('');
  const [newUrl, setNewUrl] = useState('');
  const [newHeaders, setNewHeaders] = useState('');
  const [newRequireConfirm, setNewRequireConfirm] = useState(true);

  useEffect(() => {
    if (!open) return;
    setEndpoint(settings.endpoint);
    setModel(settings.model);
    setEnableThinking(settings.enableThinking);
    setTheme(settings.theme);
    setReminderAlertsEnabled(settings.reminderAlertsEnabled);
    setMuteReminderSound(settings.muteReminderSound);
    setNotificationSound(settings.notificationSound);
    setNotificationVolume(settings.notificationVolume);
    setUseCustomSampling(settings.useCustomSampling);
    setTemperatureStr(
      settings.samplingOverrides.temperature !== undefined
        ? String(settings.samplingOverrides.temperature)
        : ''
    );
    setTopPStr(
      settings.samplingOverrides.top_p !== undefined ? String(settings.samplingOverrides.top_p) : ''
    );
    setTopKStr(
      settings.samplingOverrides.top_k !== undefined ? String(settings.samplingOverrides.top_k) : ''
    );
    setMinPStr(
      settings.samplingOverrides.min_p !== undefined ? String(settings.samplingOverrides.min_p) : ''
    );
    setPresencePenaltyStr(
      settings.samplingOverrides.presence_penalty !== undefined
        ? String(settings.samplingOverrides.presence_penalty)
        : ''
    );
    setTestResult(null);
    setMcpError(null);

    getMcpState()
      .then(setMcpState)
      .catch((err) => setMcpError(err instanceof Error ? err.message : String(err)));
  }, [open, settings]);

  if (!open) return null;

  const parseOptNumber = (val: string): number | undefined => {
    const trimmed = val.trim();
    if (!trimmed) return undefined;
    const num = Number(trimmed);
    return Number.isFinite(num) ? num : undefined;
  };

  const buildSettingsPayload = (): Partial<AppSettings> => {
    const samplingOverrides: AppSettings['samplingOverrides'] = {};
    if (useCustomSampling) {
      const t = parseOptNumber(temperatureStr);
      const tp = parseOptNumber(topPStr);
      const tk = parseOptNumber(topKStr);
      const mp = parseOptNumber(minPStr);
      const pp = parseOptNumber(presencePenaltyStr);
      if (t !== undefined) samplingOverrides.temperature = t;
      if (tp !== undefined) samplingOverrides.top_p = tp;
      if (tk !== undefined) samplingOverrides.top_k = tk;
      if (mp !== undefined) samplingOverrides.min_p = mp;
      if (pp !== undefined) samplingOverrides.presence_penalty = pp;
    }

    return {
      endpoint,
      model,
      enableThinking,
      theme,
      useCustomSampling,
      samplingOverrides
    };
  };

  const handleThemeChange = async (nextTheme: 'light' | 'dark-moss') => {
    setTheme(nextTheme);
    try {
      const updated = await updateSettings({ theme: nextTheme });
      onSettingsUpdated(updated);
    } catch {
      // keep optimistic selection if save fails
    }
  };

  const handleNotificationUpdate = async (
    patch: Partial<
      Pick<
        AppSettings,
        'reminderAlertsEnabled' | 'muteReminderSound' | 'notificationSound' | 'notificationVolume'
      >
    >
  ) => {
    if (patch.reminderAlertsEnabled !== undefined) {
      setReminderAlertsEnabled(patch.reminderAlertsEnabled);
    }
    if (patch.muteReminderSound !== undefined) {
      setMuteReminderSound(patch.muteReminderSound);
    }
    if (patch.notificationSound !== undefined) {
      setNotificationSound(patch.notificationSound);
    }
    if (patch.notificationVolume !== undefined) {
      setNotificationVolume(patch.notificationVolume);
    }
    try {
      const updated = await updateSettings(patch);
      onSettingsUpdated(updated);
    } catch {
      // keep optimistic selection if save fails
    }
  };

  const handleSaveAndTest = async (testOnly = false) => {
    setSavingSettings(!testOnly);
    setTesting(true);
    setTestResult(null);
    try {
      const updated = await updateSettings(buildSettingsPayload());
      onSettingsUpdated(updated);
      const status = await getLlmStatus();
      onStatusUpdated(status);
      if (status.connected) {
        const modelInfo = status.models.length > 0 ? ` (${status.models.join(', ')})` : '';
        setTestResult(`Connected to ${status.endpoint}${modelInfo}`);
      } else {
        setTestResult(`Not reachable: ${status.error || 'Connection refused'}`);
      }
    } catch (err) {
      setTestResult(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingSettings(false);
      setTesting(false);
    }
  };

  const updateMcpServers = async (nextServers: McpServerConfig[]) => {
    setMcpBusy(true);
    setMcpError(null);
    try {
      const updated = await saveMcpConfig({ servers: nextServers });
      setMcpState(updated);
    } catch (err) {
      setMcpError(err instanceof Error ? err.message : String(err));
    } finally {
      setMcpBusy(false);
    }
  };

  const handleRefreshMcp = async () => {
    setMcpBusy(true);
    setMcpError(null);
    try {
      const updated = await refreshMcp();
      setMcpState(updated);
    } catch (err) {
      setMcpError(err instanceof Error ? err.message : String(err));
    } finally {
      setMcpBusy(false);
    }
  };

  const handleToggleServer = (serverId: string, enabled: boolean) => {
    if (!mcpState) return;
    const next = mcpState.config.servers.map((s) => (s.id === serverId ? { ...s, enabled } : s));
    updateMcpServers(next);
  };

  const handleToggleRequireConfirm = (serverId: string, requireConfirm: boolean) => {
    if (!mcpState) return;
    const next = mcpState.config.servers.map((s) =>
      s.id === serverId ? { ...s, requireConfirm } : s
    );
    updateMcpServers(next);
  };

  const handleToggleTool = (serverId: string, toolName: string, checked: boolean) => {
    if (!mcpState) return;
    const next = mcpState.config.servers.map((s) => {
      if (s.id !== serverId) return s;
      return {
        ...s,
        enabledTools: {
          ...s.enabledTools,
          [toolName]: checked
        }
      };
    });
    updateMcpServers(next);
  };

  const handleToggleToolConfirm = (serverId: string, toolName: string, requireConfirm: boolean) => {
    if (!mcpState) return;
    const next = mcpState.config.servers.map((s) => {
      if (s.id !== serverId) return s;
      return {
        ...s,
        toolConfirmOverrides: {
          ...(s.toolConfirmOverrides ?? {}),
          [toolName]: requireConfirm
        }
      };
    });
    updateMcpServers(next);
  };

  const handleRemoveServer = (serverId: string) => {
    if (!mcpState) return;
    const next = mcpState.config.servers.filter((s) => s.id !== serverId);
    updateMcpServers(next);
  };

  const handleAddServer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!mcpState) return;
    const cleanName = newName.trim();
    if (!cleanName) return;

    const idBase = cleanName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'mcp';
    let uniqueId = idBase;
    let suffix = 2;
    while (mcpState.config.servers.some((s) => s.id === uniqueId)) {
      uniqueId = `${idBase}-${suffix++}`;
    }

    const server: McpServerConfig =
      newTransport === 'stdio'
        ? {
            id: uniqueId,
            name: cleanName,
            enabled: true,
            requireConfirm: newRequireConfirm,
            transport: 'stdio',
            command: newCommand.trim(),
            args: newArgs
              .trim()
              .split(/\s+/)
              .filter(Boolean),
            env: parseKeyValueLines(newEnv),
            enabledTools: {},
            toolConfirmOverrides: {}
          }
        : {
            id: uniqueId,
            name: cleanName,
            enabled: true,
            requireConfirm: newRequireConfirm,
            transport: 'http',
            url: newUrl.trim(),
            headers: parseKeyValueLines(newHeaders),
            enabledTools: {},
            toolConfirmOverrides: {}
          };

    await updateMcpServers([...mcpState.config.servers, server]);
    setNewName('');
    setNewCommand('');
    setNewArgs('');
    setNewEnv('');
    setNewUrl('');
    setNewHeaders('');
    setNewRequireConfirm(true);
    setShowAddServer(false);
  };

  return (
    <div className="overlay centered" onClick={onClose}>
      <div className="modal-panel" onClick={(e) => e.stopPropagation()}>
        <div className="panel-header">
          <h3>Settings</h3>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close settings">
            <X size={16} />
          </button>
        </div>

        <div className="panel-body">
          {/* Local Model Connection */}
          <div className="section-card">
            <div className="section-title-row">
              <h4>Local LLM Endpoint</h4>
              <div style={{ display: 'flex', gap: 6 }}>
                <button
                  type="button"
                  className="pill-btn"
                  onClick={() => setEndpoint('http://127.0.0.1:1234/v1')}
                >
                  LM Studio
                </button>
                <button
                  type="button"
                  className="pill-btn"
                  onClick={() => setEndpoint('http://127.0.0.1:11434/v1')}
                >
                  Ollama
                </button>
                <button
                  type="button"
                  className="pill-btn"
                  onClick={() => setEndpoint('http://127.0.0.1:8080/v1')}
                >
                  llama.cpp
                </button>
              </div>
            </div>

            <div className="grid-2">
              <div className="field-group">
                <label>OpenAI-compatible Base URL</label>
                <input
                  className="text-input"
                  value={endpoint}
                  onChange={(e) => setEndpoint(e.target.value)}
                  placeholder="http://127.0.0.1:1234/v1"
                />
              </div>
              <div className="field-group">
                <label>Model ID</label>
                <input
                  className="text-input"
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                  placeholder="MiniCPM5-15B-A2.5B"
                />
              </div>
            </div>

            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={enableThinking}
                onChange={(e) => setEnableThinking(e.target.checked)}
              />
              <span>Enable thinking mode by default</span>
            </label>

            <details>
              <summary className="muted-note" style={{ cursor: 'pointer' }}>
                Sampling presets (auto-tuned for MiniCPM5-15B-A2.5B)
              </summary>
              <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 8 }}>
                <p className="muted-note">
                  By default, Thinking OFF uses temp 0.7 / top_p 0.80 / top_k 20 / min_p 0.0 /
                  presence_penalty 1.5; Thinking ON uses temp 1.0 / top_p 0.95 / min_p 0.0.
                </p>
                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={useCustomSampling}
                    onChange={(e) => setUseCustomSampling(e.target.checked)}
                  />
                  <span>Override MiniCPM5 sampling parameters</span>
                </label>

                {useCustomSampling && (
                  <div className="grid-2">
                    <div className="field-group">
                      <label>temperature</label>
                      <input
                        className="text-input"
                        value={temperatureStr}
                        onChange={(e) => setTemperatureStr(e.target.value)}
                        placeholder="0.7"
                      />
                    </div>
                    <div className="field-group">
                      <label>top_p</label>
                      <input
                        className="text-input"
                        value={topPStr}
                        onChange={(e) => setTopPStr(e.target.value)}
                        placeholder="0.80"
                      />
                    </div>
                    <div className="field-group">
                      <label>top_k</label>
                      <input
                        className="text-input"
                        value={topKStr}
                        onChange={(e) => setTopKStr(e.target.value)}
                        placeholder="20"
                      />
                    </div>
                    <div className="field-group">
                      <label>min_p</label>
                      <input
                        className="text-input"
                        value={minPStr}
                        onChange={(e) => setMinPStr(e.target.value)}
                        placeholder="0.0"
                      />
                    </div>
                    <div className="field-group">
                      <label>presence_penalty</label>
                      <input
                        className="text-input"
                        value={presencePenaltyStr}
                        onChange={(e) => setPresencePenaltyStr(e.target.value)}
                        placeholder="1.5"
                      />
                    </div>
                  </div>
                )}
              </div>
            </details>

            {testResult && <p className="muted-note">{testResult}</p>}

            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              <button
                type="button"
                className="btn"
                onClick={() => handleSaveAndTest(true)}
                disabled={testing}
              >
                Test Connection
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => handleSaveAndTest(false)}
                disabled={savingSettings}
              >
                {savingSettings ? 'Saving...' : 'Save Settings'}
              </button>
            </div>
          </div>

          {/* Appearance */}
          <div className="section-card">
            <div className="section-title-row">
              <h4>Appearance</h4>
            </div>

            <div className="field-group">
              <label>Theme</label>
              <div className="theme-options">
                <button
                  type="button"
                  className={`theme-choice-btn ${theme === 'light' ? 'active' : ''}`}
                  onClick={() => handleThemeChange('light')}
                >
                  <span className="theme-swatch light" />
                  <span>Warm Off-White</span>
                </button>
                <button
                  type="button"
                  className={`theme-choice-btn ${theme === 'dark-moss' ? 'active' : ''}`}
                  onClick={() => handleThemeChange('dark-moss')}
                >
                  <span className="theme-swatch dark-moss" />
                  <span>Dark Moss</span>
                </button>
              </div>
            </div>
          </div>

          {/* Reminder Alerts */}
          <div className="section-card">
            <div className="section-title-row">
              <h4>Reminder Alerts</h4>
              <button
                type="button"
                className="btn"
                disabled={
                  !reminderAlertsEnabled ||
                  muteReminderSound ||
                  notificationSound === 'none' ||
                  notificationVolume <= 0
                }
                onClick={() => void previewReminderSound(notificationSound, notificationVolume)}
              >
                <Volume2 size={13} />
                Preview
              </button>
            </div>

            <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }}>
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={reminderAlertsEnabled}
                  onChange={(e) =>
                    void handleNotificationUpdate({ reminderAlertsEnabled: e.target.checked })
                  }
                />
                <span>Enable reminder alerts</span>
              </label>

              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={muteReminderSound}
                  disabled={!reminderAlertsEnabled}
                  onChange={(e) =>
                    void handleNotificationUpdate({ muteReminderSound: e.target.checked })
                  }
                />
                <span>Mute sound</span>
              </label>
            </div>

            <div className="grid-2">
              <div className="field-group">
                <label htmlFor="reminder-sound-select">Notification sound</label>
                <select
                  id="reminder-sound-select"
                  className="text-input"
                  disabled={!reminderAlertsEnabled || muteReminderSound}
                  value={notificationSound}
                  onChange={(e) =>
                    void handleNotificationUpdate({
                      notificationSound: e.target.value as NotificationSound
                    })
                  }
                >
                  <option value="chime">Gentle chime</option>
                  <option value="bell">Warm bell</option>
                  <option value="soft-ping">Soft ping</option>
                  <option value="none">None (silent)</option>
                </select>
              </div>

              <div className="field-group">
                <label htmlFor="reminder-volume-range">
                  Volume (
                  {!reminderAlertsEnabled
                    ? 'Off'
                    : muteReminderSound || notificationSound === 'none'
                      ? 'Muted'
                      : `${notificationVolume}%`}
                  )
                </label>
                <input
                  id="reminder-volume-range"
                  type="range"
                  min={0}
                  max={100}
                  step={5}
                  disabled={!reminderAlertsEnabled || muteReminderSound || notificationSound === 'none'}
                  value={notificationVolume}
                  onChange={(e) => {
                    const nextVol = Number(e.target.value);
                    setNotificationVolume(nextVol);
                  }}
                  onMouseUp={(e) =>
                    void handleNotificationUpdate({
                      notificationVolume: Number((e.target as HTMLInputElement).value)
                    })
                  }
                  onTouchEnd={(e) =>
                    void handleNotificationUpdate({
                      notificationVolume: Number((e.target as HTMLInputElement).value)
                    })
                  }
                  onKeyUp={(e) =>
                    void handleNotificationUpdate({
                      notificationVolume: Number((e.target as HTMLInputElement).value)
                    })
                  }
                  style={{ width: '100%', accentColor: 'var(--moss)', marginTop: 6 }}
                />
              </div>
            </div>
          </div>

          {/* MCP Servers & Tool Toggles */}
          <div className="section-card">
            <div className="section-title-row">
              <div>
                <h4>MCP Servers &amp; Tool Filter</h4>
                <p className="muted-note">
                  {mcpState
                    ? `${mcpState.activeToolCount} tools active (${mcpState.builtinToolCount} built-in + ${mcpState.mcpToolCount} MCP)`
                    : 'Loading tools...'}
                </p>
              </div>
              <div style={{ display: 'flex', gap: 6 }}>
                <button
                  type="button"
                  className="btn"
                  onClick={handleRefreshMcp}
                  disabled={mcpBusy}
                  title="Reconnect MCP servers"
                >
                  <RefreshCw size={13} />
                  Refresh
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => setShowAddServer((v) => !v)}
                >
                  <Plus size={13} />
                  Add Server
                </button>
              </div>
            </div>

            <p className="muted-note">
              Keeping total active tools under ~10 helps small local models pick accurately.
            </p>

            {mcpError && <div className="inline-error">{mcpError}</div>}

            {showAddServer && (
              <form
                onSubmit={handleAddServer}
                style={{
                  border: '1px solid var(--border)',
                  borderRadius: 10,
                  padding: 10,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                  background: 'var(--bg)'
                }}
              >
                <div className="grid-2">
                  <div className="field-group">
                    <label>Server Name</label>
                    <input
                      className="text-input"
                      required
                      value={newName}
                      onChange={(e) => setNewName(e.target.value)}
                      placeholder="Filesystem"
                    />
                  </div>
                  <div className="field-group">
                    <label>Transport</label>
                    <select
                      className="text-input"
                      value={newTransport}
                      onChange={(e) =>
                        setNewTransport(e.target.value === 'http' ? 'http' : 'stdio')
                      }
                    >
                      <option value="stdio">Local stdio</option>
                      <option value="http">Streamable HTTP</option>
                    </select>
                  </div>
                </div>

                {newTransport === 'stdio' ? (
                  <>
                    <div className="grid-2">
                      <div className="field-group">
                        <label>Command</label>
                        <input
                          className="text-input"
                          required
                          value={newCommand}
                          onChange={(e) => setNewCommand(e.target.value)}
                          placeholder="npx"
                        />
                      </div>
                      <div className="field-group">
                        <label>Args (space-separated)</label>
                        <input
                          className="text-input"
                          value={newArgs}
                          onChange={(e) => setNewArgs(e.target.value)}
                          placeholder="-y @modelcontextprotocol/server-filesystem /path"
                        />
                      </div>
                    </div>
                    <div className="field-group">
                      <label>Env (optional KEY=VALUE per line)</label>
                      <textarea
                        className="text-input"
                        rows={2}
                        value={newEnv}
                        onChange={(e) => setNewEnv(e.target.value)}
                        placeholder="API_KEY=..."
                      />
                    </div>
                  </>
                ) : (
                  <>
                    <div className="field-group">
                      <label>Streamable HTTP URL</label>
                      <input
                        className="text-input"
                        required
                        value={newUrl}
                        onChange={(e) => setNewUrl(e.target.value)}
                        placeholder="http://127.0.0.1:4000/mcp"
                      />
                    </div>
                    <div className="field-group">
                      <label>Headers (optional Header=Value per line)</label>
                      <textarea
                        className="text-input"
                        rows={2}
                        value={newHeaders}
                        onChange={(e) => setNewHeaders(e.target.value)}
                        placeholder="Authorization=Bearer ..."
                      />
                    </div>
                  </>
                )}

                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={newRequireConfirm}
                    onChange={(e) => setNewRequireConfirm(e.target.checked)}
                  />
                  <span>Require confirmation before running tools (recommended)</span>
                </label>

                <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => setShowAddServer(false)}
                  >
                    Cancel
                  </button>
                  <button type="submit" className="btn btn-primary" disabled={mcpBusy}>
                    Save &amp; Connect
                  </button>
                </div>
              </form>
            )}

            {mcpState && mcpState.statuses.length === 0 && !showAddServer && (
              <p className="muted-note">
                No MCP servers configured yet. Built-in companion tools (notes, reminders, search)
                are always available.
              </p>
            )}

            {mcpState?.statuses.map((srv) => (
              <div
                key={srv.id}
                style={{
                  border: '1px solid var(--border)',
                  borderRadius: 10,
                  padding: 10,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                  background: 'var(--bg)'
                }}
              >
                <div className="section-title-row">
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span
                      className={`status-dot ${
                        !srv.enabled ? '' : srv.connected ? 'connected' : 'disconnected'
                      }`}
                    />
                    <strong>{srv.name}</strong>
                    <span className="muted-note">({srv.transport})</span>
                  </div>
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={() => handleRemoveServer(srv.id)}
                    title="Remove server"
                    aria-label={`Remove ${srv.name}`}
                  >
                    <Trash2 size={13} />
                  </button>
                </div>

                <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap' }}>
                  <label className="checkbox-row">
                    <input
                      type="checkbox"
                      checked={srv.enabled}
                      disabled={mcpBusy}
                      onChange={(e) => handleToggleServer(srv.id, e.target.checked)}
                    />
                    <span>Server enabled</span>
                  </label>
                  <label className="checkbox-row">
                    <input
                      type="checkbox"
                      checked={srv.requireConfirm}
                      disabled={mcpBusy}
                      onChange={(e) => handleToggleRequireConfirm(srv.id, e.target.checked)}
                    />
                    <span>Require confirm</span>
                  </label>
                </div>

                {srv.error && <div className="inline-error">{srv.error}</div>}

                {srv.enabled && srv.connected && srv.tools.length > 0 && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6, paddingTop: 4 }}>
                    <span className="muted-note">
                      Enabled tools ({srv.tools.filter((t) => t.enabled).length}/{srv.tools.length}):
                    </span>
                    {srv.tools.map((tool) => (
                      <div key={tool.name} className="mcp-tool-row">
                        <label className="checkbox-row" style={{ flex: 1, minWidth: 0 }}>
                          <input
                            type="checkbox"
                            checked={tool.enabled}
                            disabled={mcpBusy}
                            onChange={(e) => handleToggleTool(srv.id, tool.name, e.target.checked)}
                          />
                          <span style={{ minWidth: 0 }}>
                            <code>{tool.name}</code>
                            {tool.description ? ` — ${tool.description}` : ''}
                          </span>
                        </label>
                        {tool.enabled && (
                          <button
                            type="button"
                            className={`mini-action-btn ${tool.requireConfirm ? '' : 'auto-allowed'}`}
                            disabled={mcpBusy}
                            onClick={() =>
                              handleToggleToolConfirm(srv.id, tool.name, !tool.requireConfirm)
                            }
                            title={
                              tool.requireConfirm
                                ? 'Prompts before running. Click to always allow.'
                                : 'Always allowed. Click to require confirmation.'
                            }
                          >
                            {tool.requireConfirm ? 'Ask' : 'Auto-allow'}
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                {srv.enabled && srv.connected && srv.tools.length === 0 && (
                  <p className="muted-note">Connected, but server reported 0 tools.</p>
                )}
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};
