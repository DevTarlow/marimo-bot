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
import type { McpManager } from './mcp.js';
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
        "Append a timestamped note to today's daily Markdown note, or save a pinned fact to MEMORY.md when pinned is true.",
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
        "Read today's note, a specific YYYY-MM-DD daily note, MEMORY.md, or REMINDERS.md.",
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
      description: 'Append a Markdown checklist reminder item (- [ ] task) to REMINDERS.md.',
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
        'Mark a single reminder in REMINDERS.md as done (- [x]) or not done (- [ ]) by matching its text. Only call this when the user uniquely identifies one reminder; if multiple active reminders match, stop and ask the user which one they meant instead of calling complete_reminder for each match.',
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
      description: 'Remove a reminder line from REMINDERS.md by matching its text.',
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
      description: 'Remove a pinned fact or preference from MEMORY.md by matching its text.',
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
        'Case-insensitive keyword search across SOUL.md, MEMORY.md, REMINDERS.md, and all daily notes.',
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

export function getActiveTools(mcpManager: McpManager, mcpConfig: McpConfig): UnifiedTool[] {
  const builtins = getBuiltinTools();
  const usedNames = new Set(builtins.map((t) => t.name));
  const allTools: UnifiedTool[] = [...builtins];

  for (const server of mcpManager.getStatuses(mcpConfig)) {
    if (!server.enabled || !server.connected) continue;
    for (const mcpTool of server.tools) {
      if (!mcpTool.enabled) continue;

      let exposedName = mcpTool.name;
      if (usedNames.has(exposedName)) {
        exposedName = `${server.id}__${mcpTool.name}`;
      }
      usedNames.add(exposedName);

      allTools.push({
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

  return allTools;
}

export function toOpenAiTools(tools: UnifiedTool[]): OpenAiToolDefinition[] {
  return tools.map((t) => ({
    type: 'function',
    function: {
      name: t.name,
      description: t.description,
      parameters: t.inputSchema
    }
  }));
}
