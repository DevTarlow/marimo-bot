import {
  appendDailyNote,
  appendPinnedMemory,
  appendReminder,
  getLocalDateString,
  readMemoryFile,
  removePinnedMemory,
  removeReminder,
  searchMarkdownFiles,
  setReminderCompleted,
  type RemoveEntryResult
} from './memory.js';
import type { McpConfig } from './config.js';
import type { McpManager, McpServerStatus } from './mcp.js';
import { listSkills, loadSkillByName } from './skills.js';

export interface UnifiedTool {
  name: string;
  displayName: string;
  description: string;
  inputSchema: Record<string, unknown>;
  source: 'builtin' | 'mcp';
  serverId?: string;
  serverName?: string;
  originalName?: string;
  requireConfirm: boolean;
  execute: (args: Record<string, unknown>) => Promise<string>;
  getWrittenFile?: (resultText: string) => string | undefined;
}

export interface OpenAiToolDefinition {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export const AMBIGUOUS_REMINDER_PREFIX = 'Ambiguous reminder match:';
export const MAX_MCP_INSTRUCTIONS_CHARS = 600;

function formatRemoveResult(
  singularLabel: string,
  pluralLabel: string,
  query: string,
  result: RemoveEntryResult
): string {
  if (result.status === 'not_found') {
    return `No ${singularLabel} matching "${query}" found in ${result.file}.`;
  }
  if (result.status === 'ambiguous') {
    return `Multiple ${pluralLabel} match "${query}". Be more specific:\n${result.matches.join('\n')}`;
  }
  return `Removed ${singularLabel} from ${result.file}: ${result.entry}`;
}

export function getBuiltinTools(): UnifiedTool[] {
  return [
    {
      name: 'jot_note',
      displayName: 'jot_note',
      description:
        "Append a timestamped note to Marimo's local daily Markdown file (notes/YYYY-MM-DD.md), or save a lasting fact to Marimo's MEMORY.md when pinned is true. Local Marimo memory only, not external apps or dashboards.",
      inputSchema: {
        type: 'object',
        properties: {
          text: {
            type: 'string',
            description: 'The note or fact text to save.'
          },
          pinned: {
            type: 'boolean',
            description: 'Set true to save a lasting fact into MEMORY.md instead of today’s daily note.'
          },
          date: {
            type: 'string',
            description: 'Optional YYYY-MM-DD date for daily notes (defaults to today).'
          }
        },
        required: ['text'],
        additionalProperties: false
      },
      source: 'builtin',
      requireConfirm: false,
      execute: async (args) => {
        const text = typeof args.text === 'string' ? args.text.trim() : '';
        if (!text) {
          return 'Error: "text" is required.';
        }
        const pinned = Boolean(args.pinned);
        if (pinned) {
          const saved = await appendPinnedMemory(text);
          return `Saved pinned fact to ${saved.file}: ${saved.entry}`;
        }
        const date = typeof args.date === 'string' ? args.date : undefined;
        const saved = await appendDailyNote(text, date);
        return `Added note to ${saved.file}: ${saved.entry}`;
      },
      getWrittenFile: (resultText) => {
        if (resultText.startsWith('Saved pinned fact to MEMORY.md:')) {
          return 'MEMORY.md';
        }
        const noteMatch = resultText.match(/^Added note to (notes\/[a-zA-Z0-9_.-]+\.md):/);
        return noteMatch ? noteMatch[1] : undefined;
      }
    },
    {
      name: 'read_notes',
      displayName: 'read_notes',
      description:
        "Read Marimo's local Markdown files: today's daily note, a specific YYYY-MM-DD daily note, MEMORY.md, or REMINDERS.md. Local Marimo memory only, not external apps or dashboards.",
      inputSchema: {
        type: 'object',
        properties: {
          target: {
            type: 'string',
            description:
              'What to read: "today", "memory" (MEMORY.md), "reminders" (REMINDERS.md), or a YYYY-MM-DD date.'
          }
        },
        additionalProperties: false
      },
      source: 'builtin',
      requireConfirm: false,
      execute: async (args) => {
        const rawTarget = typeof args.target === 'string' ? args.target.trim() : 'today';
        const lower = rawTarget.toLowerCase();

        let relPath: string;
        if (!rawTarget || lower === 'today') {
          relPath = `notes/${getLocalDateString()}.md`;
        } else if (lower === 'memory' || lower === 'memory.md') {
          relPath = 'MEMORY.md';
        } else if (lower === 'reminders' || lower === 'reminders.md') {
          relPath = 'REMINDERS.md';
        } else if (/^\d{4}-\d{2}-\d{2}$/.test(rawTarget)) {
          relPath = `notes/${rawTarget}.md`;
        } else {
          return `Invalid target "${rawTarget}". Use "today", "memory", "reminders", or YYYY-MM-DD.`;
        }

        const content = await readMemoryFile(relPath);
        return content.trim()
          ? `Contents of ${relPath}:\n\n${content}`
          : `${relPath} does not exist yet or is empty.`;
      }
    },
    {
      name: 'add_reminder',
      displayName: 'add_reminder',
      description:
        "Append a Markdown checklist reminder item (- [ ] task) to Marimo's local REMINDERS.md file. Local Marimo checklist only, not external task trackers or dashboards.",
      inputSchema: {
        type: 'object',
        properties: {
          task: {
            type: 'string',
            description: 'The reminder task description.'
          },
          due: {
            type: 'string',
            description:
              'Optional due date/time: use "YYYY-MM-DD HH:MM" for timed reminders (stored as @YYYY-MM-DD HH:MM) or a short note like "Friday".'
          }
        },
        required: ['task'],
        additionalProperties: false
      },
      source: 'builtin',
      requireConfirm: false,
      execute: async (args) => {
        const task = typeof args.task === 'string' ? args.task.trim() : '';
        if (!task) {
          return 'Error: "task" is required.';
        }
        const due = typeof args.due === 'string' ? args.due : undefined;
        const saved = await appendReminder(task, due);
        return `Added reminder to ${saved.file}: ${saved.entry}`;
      },
      getWrittenFile: (resultText) =>
        resultText.startsWith('Added reminder to REMINDERS.md:') ? 'REMINDERS.md' : undefined
    },
    {
      name: 'complete_reminder',
      displayName: 'complete_reminder',
      description:
        "Mark a single reminder in Marimo's local REMINDERS.md as done (- [x]) or not done (- [ ]) by matching its text. Only call this when the user uniquely identifies one reminder; if multiple active reminders match, stop and ask the user which one they meant instead of calling complete_reminder for each match.",
      inputSchema: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: 'Text or substring uniquely matching a single reminder task to update.'
          },
          done: {
            type: 'boolean',
            description: 'True to mark done (default), false to mark not done.'
          }
        },
        required: ['query'],
        additionalProperties: false
      },
      source: 'builtin',
      requireConfirm: false,
      execute: async (args) => {
        const query = typeof args.query === 'string' ? args.query.trim() : '';
        if (!query) {
          return 'Error: "query" is required.';
        }
        const done = typeof args.done === 'boolean' ? args.done : true;
        const result = await setReminderCompleted(query, done);
        if (result.status === 'not_found') {
          return `No reminder matching "${query}" found in ${result.file}.`;
        }
        if (result.status === 'ambiguous') {
          return `${AMBIGUOUS_REMINDER_PREFIX} ${result.matches.length} reminders match "${query}". No changes were made. Do not call complete_reminder again in this turn; ask the user which specific reminder to update:\n${result.matches.join('\n')}`;
        }
        if (result.status === 'unchanged') {
          return `Reminder in ${result.file} is already marked ${done ? 'done' : 'not done'}: ${result.entry}`;
        }
        return `Marked reminder as ${done ? 'done' : 'not done'} in ${result.file}: ${result.entry}`;
      },
      getWrittenFile: (resultText) =>
        resultText.startsWith('Marked reminder as ') ? 'REMINDERS.md' : undefined
    },
    {
      name: 'remove_reminder',
      displayName: 'remove_reminder',
      description: "Remove a reminder line from Marimo's local REMINDERS.md by matching its text.",
      inputSchema: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: 'Text or substring matching the reminder to remove.'
          }
        },
        required: ['query'],
        additionalProperties: false
      },
      source: 'builtin',
      requireConfirm: false,
      execute: async (args) => {
        const query = typeof args.query === 'string' ? args.query.trim() : '';
        if (!query) {
          return 'Error: "query" is required.';
        }
        const result = await removeReminder(query);
        return formatRemoveResult('reminder', 'reminders', query, result);
      },
      getWrittenFile: (resultText) =>
        resultText.startsWith('Removed reminder from REMINDERS.md:') ? 'REMINDERS.md' : undefined
    },
    {
      name: 'remove_memory',
      displayName: 'remove_memory',
      description: "Remove a pinned fact or preference from Marimo's local MEMORY.md by matching its text.",
      inputSchema: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: 'Text or substring matching the pinned memory entry to remove.'
          }
        },
        required: ['query'],
        additionalProperties: false
      },
      source: 'builtin',
      requireConfirm: false,
      execute: async (args) => {
        const query = typeof args.query === 'string' ? args.query.trim() : '';
        if (!query) {
          return 'Error: "query" is required.';
        }
        const result = await removePinnedMemory(query);
        return formatRemoveResult('pinned memory', 'pinned memories', query, result);
      },
      getWrittenFile: (resultText) =>
        resultText.startsWith('Removed pinned memory from MEMORY.md:') ? 'MEMORY.md' : undefined
    },
    {
      name: 'search_notes',
      displayName: 'search_notes',
      description:
        "Case-insensitive keyword search across Marimo's local Markdown files (SOUL.md, MEMORY.md, REMINDERS.md, and daily notes). Local Marimo files only, not external apps or dashboards.",
      inputSchema: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: 'Keyword or short phrase to search for.'
          }
        },
        required: ['query'],
        additionalProperties: false
      },
      source: 'builtin',
      requireConfirm: false,
      execute: async (args) => {
        const query = typeof args.query === 'string' ? args.query.trim() : '';
        if (!query) {
          return 'Error: "query" is required.';
        }
        const matches = await searchMarkdownFiles(query);
        if (matches.length === 0) {
          return `No matches found for "${query}".`;
        }
        return matches.map((m) => `${m.file}:${m.line}: ${m.text}`).join('\n');
      }
    },
    {
      name: 'load_skill',
      displayName: 'load_skill',
      description:
        'Load the full Markdown instructions for a local skill listed under Skills in context.',
      inputSchema: {
        type: 'object',
        properties: {
          name: {
            type: 'string',
            description: 'The skill name from the Skills list.'
          }
        },
        required: ['name'],
        additionalProperties: false
      },
      source: 'builtin',
      requireConfirm: false,
      execute: async (args) => {
        const name = typeof args.name === 'string' ? args.name.trim() : '';
        if (!name) {
          return 'Error: "name" is required.';
        }
        const skill = await loadSkillByName(name);
        if (!skill) {
          const available = await listSkills();
          if (available.length === 0) {
            return `Skill "${name}" not found. No skills are installed in data/skills/.`;
          }
          return `Skill "${name}" not found. Available skills: ${available.map((s) => s.name).join(', ')}.`;
        }
        return `# Skill: ${skill.name}\n\n${skill.body}`;
      }
    }
  ];
}

export function getActiveTools(
  mcpManager: Pick<McpManager, 'getStatuses' | 'callTool'>,
  mcpConfig: McpConfig
): UnifiedTool[] {
  const builtins = getBuiltinTools();
  // Reserve built-in tool names first so colliding MCP tools are prefixed instead of renaming built-ins.
  const usedNames = new Set(builtins.map((t) => t.name));
  const mcpTools: UnifiedTool[] = [];

  for (const server of mcpManager.getStatuses(mcpConfig)) {
    if (!server.enabled || !server.connected) continue;
    for (const mcpTool of server.tools) {
      if (!mcpTool.enabled) continue;

      let exposedName = mcpTool.name;
      if (usedNames.has(exposedName)) {
        exposedName = `${server.id}__${mcpTool.name}`;
      }
      usedNames.add(exposedName);

      mcpTools.push({
        name: exposedName,
        displayName: mcpTool.name,
        description: mcpTool.description || `MCP tool ${mcpTool.name} from ${server.name}`,
        inputSchema: mcpTool.inputSchema,
        source: 'mcp',
        serverId: server.id,
        serverName: server.name,
        originalName: mcpTool.name,
        requireConfirm: mcpTool.requireConfirm,
        execute: (args) => mcpManager.callTool(server.id, mcpTool.name, args)
      });
    }
  }

  // Expose active MCP tools before local Markdown tools so external integrations are not overshadowed.
  return [...mcpTools, ...builtins];
}

function normalizeMcpInstructions(raw?: string): string {
  if (!raw) return '';
  const collapsed = raw.replace(/\s+/g, ' ').trim();
  if (!collapsed) return '';
  if (collapsed.length <= MAX_MCP_INSTRUCTIONS_CHARS) {
    return collapsed;
  }
  return `${collapsed.slice(0, MAX_MCP_INSTRUCTIONS_CHARS - 3).trimEnd()}...`;
}

/**
 * Build a concise system-prompt routing block summarizing connected MCP servers
 * and their exact callable tool names whenever at least one MCP tool is active.
 */
export function formatMcpRoutingSection(
  activeTools: UnifiedTool[],
  statuses: McpServerStatus[]
): string {
  const toolsByServer = new Map<string, string[]>();
  for (const tool of activeTools) {
    if (tool.source !== 'mcp' || !tool.serverId) continue;
    const list = toolsByServer.get(tool.serverId) ?? [];
    list.push(tool.name);
    toolsByServer.set(tool.serverId, list);
  }

  if (toolsByServer.size === 0) {
    return '';
  }

  const serverLines: string[] = [];
  for (const server of statuses) {
    if (!server.enabled || !server.connected) continue;
    const toolNames = toolsByServer.get(server.id);
    if (!toolNames || toolNames.length === 0) continue;

    const toolList = toolNames.map((name) => `\`${name}\``).join(', ');
    const instructions = normalizeMcpInstructions(server.instructions);
    serverLines.push(
      instructions
        ? `  - \`${server.name}\` (tools: ${toolList}): ${instructions}`
        : `  - \`${server.name}\` (tools: ${toolList})`
    );
  }

  if (serverLines.length === 0) {
    return '';
  }

  return [
    '## Tool Routing & Connected MCP Servers',
    '- Prefer connected MCP tools whenever the user names or refers to an external app, service, or dashboard matching an MCP server or its instructions.',
    '- Use Marimo\'s built-in local Markdown tools (`jot_note`, `read_notes`, `add_reminder`, `complete_reminder`, `remove_reminder`, `remove_memory`, `search_notes`) only for Marimo\'s own local files (`MEMORY.md`, `REMINDERS.md`, `notes/YYYY-MM-DD.md`), or when no connected MCP tool applies.',
    '- Connected MCP servers:',
    ...serverLines
  ].join('\n');
}

export function toOpenAiTools(tools: UnifiedTool[]): OpenAiToolDefinition[] {
  return tools.map((t) => {
    const prefix = t.source === 'mcp' && t.serverName ? `[MCP: ${t.serverName}] ` : '';
    const description =
      prefix && !t.description.startsWith(prefix) ? `${prefix}${t.description}` : t.description;
    return {
      type: 'function',
      function: {
        name: t.name,
        description,
        parameters: t.inputSchema
      }
    };
  });
}
