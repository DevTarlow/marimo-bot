import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const DATA_DIR = process.env.MARIMO_DATA_DIR
  ? path.resolve(process.env.MARIMO_DATA_DIR)
  : path.resolve(__dirname, '../../data');

export const NOTES_DIR = path.join(DATA_DIR, 'notes');
export const SKILLS_DIR = path.join(DATA_DIR, 'skills');
export const SETTINGS_PATH = path.join(DATA_DIR, 'settings.json');
export const MCP_CONFIG_PATH = path.join(DATA_DIR, 'mcp.json');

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
  toolConfirmOverrides: Record<string, boolean>;
}

export interface McpConfig {
  servers: McpServerConfig[];
}

export const DEFAULT_SETTINGS: AppSettings = {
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

export const DEFAULT_MCP_CONFIG: McpConfig = {
  servers: []
};

export function normalizeEndpoint(url: string): string {
  const trimmed = url.trim().replace(/\/+$/, '');
  return trimmed || DEFAULT_SETTINGS.endpoint;
}

function sanitizeNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  return undefined;
}

function sanitizeNotificationSound(value: unknown): NotificationSound {
  if (value === 'chime' || value === 'bell' || value === 'soft-ping' || value === 'none') {
    return value;
  }
  return DEFAULT_SETTINGS.notificationSound;
}

function sanitizeNotificationVolume(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.round(Math.min(100, Math.max(0, value)));
  }
  return DEFAULT_SETTINGS.notificationVolume;
}

export function sanitizeSettings(raw: Partial<AppSettings> & Record<string, unknown>): AppSettings {
  const rawOverrides =
    raw.samplingOverrides && typeof raw.samplingOverrides === 'object'
      ? (raw.samplingOverrides as Record<string, unknown>)
      : {};

  // Also honor top-level numeric sampling keys if a user edited settings.json directly.
  const temperature = sanitizeNumber(rawOverrides.temperature ?? raw.temperature);
  const top_p = sanitizeNumber(rawOverrides.top_p ?? raw.top_p);
  const top_k = sanitizeNumber(rawOverrides.top_k ?? raw.top_k);
  const min_p = sanitizeNumber(rawOverrides.min_p ?? raw.min_p);
  const presence_penalty = sanitizeNumber(rawOverrides.presence_penalty ?? raw.presence_penalty);

  const samplingOverrides: SamplingOverrides = {};
  if (temperature !== undefined) samplingOverrides.temperature = temperature;
  if (top_p !== undefined) samplingOverrides.top_p = top_p;
  if (top_k !== undefined) samplingOverrides.top_k = top_k;
  if (min_p !== undefined) samplingOverrides.min_p = min_p;
  if (presence_penalty !== undefined) samplingOverrides.presence_penalty = presence_penalty;

  const hasDirectOverrides = Object.keys(samplingOverrides).length > 0;
  const useCustomSampling =
    typeof raw.useCustomSampling === 'boolean' ? raw.useCustomSampling : hasDirectOverrides;

  return {
    endpoint:
      typeof raw.endpoint === 'string' && raw.endpoint.trim()
        ? normalizeEndpoint(raw.endpoint)
        : DEFAULT_SETTINGS.endpoint,
    model:
      typeof raw.model === 'string' && raw.model.trim()
        ? raw.model.trim()
        : DEFAULT_SETTINGS.model,
    enableThinking:
      typeof raw.enableThinking === 'boolean'
        ? raw.enableThinking
        : DEFAULT_SETTINGS.enableThinking,
    useCustomSampling,
    samplingOverrides,
    theme: raw.theme === 'dark-moss' ? 'dark-moss' : 'light',
    reminderAlertsEnabled:
      typeof raw.reminderAlertsEnabled === 'boolean'
        ? raw.reminderAlertsEnabled
        : DEFAULT_SETTINGS.reminderAlertsEnabled,
    muteReminderSound:
      typeof raw.muteReminderSound === 'boolean'
        ? raw.muteReminderSound
        : DEFAULT_SETTINGS.muteReminderSound,
    notificationSound: sanitizeNotificationSound(raw.notificationSound),
    notificationVolume: sanitizeNotificationVolume(raw.notificationVolume)
  };
}

export function sanitizeMcpConfig(raw: Partial<McpConfig>): McpConfig {
  const rawServers = Array.isArray(raw.servers) ? raw.servers : [];
  const servers: McpServerConfig[] = rawServers
    .filter((s): s is McpServerConfig => Boolean(s && typeof s === 'object'))
    .map((s, idx) => {
      const id =
        typeof s.id === 'string' && s.id.trim()
          ? s.id.trim().replace(/[^a-zA-Z0-9_-]/g, '-')
          : `mcp-${idx + 1}`;
      const transport = s.transport === 'http' ? 'http' : 'stdio';
      const enabledTools: Record<string, boolean> = {};
      if (s.enabledTools && typeof s.enabledTools === 'object') {
        for (const [k, v] of Object.entries(s.enabledTools)) {
          if (typeof v === 'boolean') {
            enabledTools[k] = v;
          }
        }
      }

      const toolConfirmOverrides: Record<string, boolean> = {};
      if (s.toolConfirmOverrides && typeof s.toolConfirmOverrides === 'object') {
        for (const [k, v] of Object.entries(s.toolConfirmOverrides)) {
          if (typeof v === 'boolean') {
            toolConfirmOverrides[k] = v;
          }
        }
      }

      const env: Record<string, string> | undefined =
        s.env && typeof s.env === 'object'
          ? Object.fromEntries(
              Object.entries(s.env)
                .filter(([, v]) => typeof v === 'string')
                .map(([k, v]) => [k, String(v)])
            )
          : undefined;

      const headers: Record<string, string> | undefined =
        s.headers && typeof s.headers === 'object'
          ? Object.fromEntries(
              Object.entries(s.headers)
                .filter(([, v]) => typeof v === 'string')
                .map(([k, v]) => [k, String(v)])
            )
          : undefined;

      return {
        id,
        name: typeof s.name === 'string' && s.name.trim() ? s.name.trim() : id,
        enabled: typeof s.enabled === 'boolean' ? s.enabled : true,
        requireConfirm: typeof s.requireConfirm === 'boolean' ? s.requireConfirm : true,
        transport,
        command: typeof s.command === 'string' ? s.command.trim() : undefined,
        args: Array.isArray(s.args) ? s.args.map(String) : undefined,
        env,
        url: typeof s.url === 'string' ? s.url.trim() : undefined,
        headers,
        enabledTools,
        toolConfirmOverrides
      };
    });

  return { servers };
}

async function writeJsonAtomic(filePath: string, data: unknown): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp`;
  await fs.writeFile(tmpPath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  await fs.rename(tmpPath, filePath);
}

export async function loadSettings(): Promise<AppSettings> {
  try {
    const text = await fs.readFile(SETTINGS_PATH, 'utf8');
    const parsed = JSON.parse(text) as Partial<AppSettings> & Record<string, unknown>;
    return sanitizeSettings(parsed);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      await writeJsonAtomic(SETTINGS_PATH, DEFAULT_SETTINGS);
      return { ...DEFAULT_SETTINGS };
    }
    return { ...DEFAULT_SETTINGS };
  }
}

export async function saveSettings(next: Partial<AppSettings>): Promise<AppSettings> {
  const current = await loadSettings();
  const merged = sanitizeSettings({
    ...current,
    ...next,
    samplingOverrides:
      next.samplingOverrides !== undefined ? next.samplingOverrides : current.samplingOverrides
  });
  await writeJsonAtomic(SETTINGS_PATH, merged);
  return merged;
}

export async function loadMcpConfig(): Promise<McpConfig> {
  try {
    const text = await fs.readFile(MCP_CONFIG_PATH, 'utf8');
    const parsed = JSON.parse(text) as Partial<McpConfig>;
    return sanitizeMcpConfig(parsed);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      await writeJsonAtomic(MCP_CONFIG_PATH, DEFAULT_MCP_CONFIG);
      return { servers: [] };
    }
    return { servers: [] };
  }
}

export async function saveMcpConfig(next: Partial<McpConfig>): Promise<McpConfig> {
  const sanitized = sanitizeMcpConfig(next);
  await writeJsonAtomic(MCP_CONFIG_PATH, sanitized);
  return sanitized;
}

export async function setMcpToolConfirmOverride(
  serverId: string,
  toolName: string,
  requireConfirm: boolean
): Promise<McpConfig> {
  const current = await loadMcpConfig();
  const nextServers = current.servers.map((server) => {
    if (server.id !== serverId) return server;
    return {
      ...server,
      toolConfirmOverrides: {
        ...server.toolConfirmOverrides,
        [toolName]: requireConfirm
      }
    };
  });
  return saveMcpConfig({ servers: nextServers });
}
