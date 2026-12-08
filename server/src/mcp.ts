import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { McpConfig, McpServerConfig } from './config.js';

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

interface ActiveConnection {
  config: McpServerConfig;
  client: Client;
  instructions?: string;
  tools: Array<{
    name: string;
    description: string;
    inputSchema: Record<string, unknown>;
  }>;
}

function connectionFingerprint(server: McpServerConfig): string {
  return JSON.stringify({
    enabled: server.enabled,
    transport: server.transport,
    command: server.command ?? '',
    args: server.args ?? [],
    env: server.env ?? {},
    url: server.url ?? '',
    headers: server.headers ?? {}
  });
}

export class McpManager {
  private connections = new Map<string, ActiveConnection>();
  private errors = new Map<string, string>();
  private lastConfig: McpConfig = { servers: [] };

  updateConfig(config: McpConfig): void {
    this.lastConfig = config;
    for (const server of config.servers) {
      const existing = this.connections.get(server.id);
      if (existing) {
        existing.config = server;
      }
    }
  }

  async sync(config: McpConfig, force = false): Promise<void> {
    this.lastConfig = config;

    if (force) {
      await this.disconnectAll();
      this.errors.clear();
      const enabledServers = config.servers.filter((s) => s.enabled);
      await Promise.all(enabledServers.map((server) => this.connectServer(server)));
      return;
    }

    const nextById = new Map(config.servers.map((s) => [s.id, s]));

    // Close removed, disabled, or connection-changed servers
    const toClose: string[] = [];
    for (const [id, conn] of this.connections.entries()) {
      const next = nextById.get(id);
      if (!next || !next.enabled || connectionFingerprint(conn.config) !== connectionFingerprint(next)) {
        toClose.push(id);
      } else {
        conn.config = next;
      }
    }

    await Promise.all(
      toClose.map(async (id) => {
        const conn = this.connections.get(id);
        this.connections.delete(id);
        if (conn) {
          try {
            await conn.client.close();
          } catch {
            // ignore close error
          }
        }
      })
    );

    const toConnect: McpServerConfig[] = [];
    for (const server of config.servers) {
      if (!server.enabled) {
        this.errors.delete(server.id);
        continue;
      }
      if (!this.connections.has(server.id)) {
        this.errors.delete(server.id);
        toConnect.push(server);
      }
    }

    await Promise.all(toConnect.map((server) => this.connectServer(server)));
  }

  private async connectServer(server: McpServerConfig): Promise<void> {
    const client = new Client(
      { name: 'marimo-bot', version: '0.3.0' },
      { capabilities: {} }
    );

    try {
      const transport = this.createTransport(server);
      await Promise.race([
        client.connect(transport),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('MCP connection timed out after 10s')), 10_000)
        )
      ]);

      const rawInstructions = client.getInstructions();
      const instructions =
        typeof rawInstructions === 'string' && rawInstructions.trim()
          ? rawInstructions.trim()
          : undefined;

      const listed = await client.listTools();
      const tools = (listed.tools ?? []).map((t) => ({
        name: t.name,
        description: t.description ?? '',
        inputSchema:
          t.inputSchema && typeof t.inputSchema === 'object'
            ? (t.inputSchema as Record<string, unknown>)
            : { type: 'object', properties: {} }
      }));

      this.connections.set(server.id, { config: server, client, instructions, tools });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.errors.set(server.id, message);
      try {
        await client.close();
      } catch {
        // ignore close errors on failed connect
      }
    }
  }

  private createTransport(server: McpServerConfig) {
    if (server.transport === 'http') {
      if (!server.url) {
        throw new Error('HTTP MCP server is missing a URL');
      }
      const headers = server.headers && Object.keys(server.headers).length > 0 ? server.headers : undefined;
      return new StreamableHTTPClientTransport(new URL(server.url), {
        requestInit: headers ? { headers } : undefined
      });
    }

    if (!server.command) {
      throw new Error('stdio MCP server is missing a command');
    }

    const inheritedEnv: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (typeof v === 'string') {
        inheritedEnv[k] = v;
      }
    }

    return new StdioClientTransport({
      command: server.command,
      args: server.args ?? [],
      env: server.env ? { ...inheritedEnv, ...server.env } : inheritedEnv
    });
  }

  getStatuses(config: McpConfig = this.lastConfig): McpServerStatus[] {
    return config.servers.map((server) => {
      const active = this.connections.get(server.id);
      const error = this.errors.get(server.id);

      const tools: DiscoveredMcpTool[] = (active?.tools ?? []).map((t) => ({
        name: t.name,
        description: t.description,
        inputSchema: t.inputSchema,
        enabled: server.enabledTools[t.name] !== false,
        requireConfirm: server.toolConfirmOverrides[t.name] ?? server.requireConfirm
      }));

      return {
        id: server.id,
        name: server.name,
        enabled: server.enabled,
        requireConfirm: server.requireConfirm,
        transport: server.transport,
        connected: Boolean(active),
        ...(active?.instructions ? { instructions: active.instructions } : {}),
        error,
        tools
      };
    });
  }

  async callTool(serverId: string, toolName: string, args: Record<string, unknown>): Promise<string> {
    const conn = this.connections.get(serverId);
    if (!conn) {
      throw new Error(`MCP server "${serverId}" is not connected`);
    }

    const result = await conn.client.callTool({
      name: toolName,
      arguments: args
    });

    if ('content' in result && Array.isArray(result.content)) {
      const parts = result.content.map((item) => {
        if (item && typeof item === 'object' && 'type' in item) {
          if (item.type === 'text' && 'text' in item) {
            return String(item.text);
          }
          return JSON.stringify(item);
        }
        return String(item);
      });
      const text = parts.join('\n').trim();
      if (result.isError) {
        throw new Error(text || 'MCP tool returned an error');
      }
      return text || '(MCP tool completed with no output)';
    }

    return JSON.stringify(result);
  }

  async disconnectAll(): Promise<void> {
    const closing = Array.from(this.connections.values()).map(async ({ client }) => {
      try {
        await client.close();
      } catch {
        // ignore cleanup error
      }
    });
    this.connections.clear();
    await Promise.all(closing);
  }
}
