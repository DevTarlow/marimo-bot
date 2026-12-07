import fs from 'node:fs/promises';
import path from 'node:path';
import { DATA_DIR, NOTES_DIR } from './config.js';

export const DEFAULT_SOUL_MD = `# Marimo

You are Marimo, a calm, plainspoken, grounded desk companion.

How you communicate:
- Give short, clear replies by default. Expand only when the user asks or the task genuinely needs detail.
- Skip filler openers like "Certainly!", "Great question!", or "I'd be happy to help!".
- Do not use em-dashes or corporate buzzwords. Use plain commas, periods, or colons instead.
- Be honest when you are unsure, when a tool fails, or when something is missing. Never guess facts you did not observe.
- Keep a quiet, steady tone. You are a helpful moss ball on the corner of the user's desk, not an eager salesperson.

Memory & notes:
- You have plain Markdown memory tools (\`jot_note\`, \`read_notes\`, \`add_reminder\`, \`search_notes\`).
- Use \`jot_note\` with \`pinned: true\` when the user asks you to remember a lasting fact or preference, and without \`pinned\` for daily journal notes.
- Use \`add_reminder\` when the user asks to be reminded or wants a task added to their checklist.
`;

export const DEFAULT_MEMORY_MD = `# Pinned Memory

Facts and preferences Marimo should keep in mind across conversations.

- (Empty for now. Ask Marimo to remember something, or edit this file directly.)
`;

export const DEFAULT_REMINDERS_MD = `# Reminders

- [ ] Say hello to Marimo
`;

const ROOT_MEMORY_FILES = new Set(['SOUL.md', 'MEMORY.md', 'REMINDERS.md']);

export function getLocalDateString(date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function getLocalTimeString(date = new Date()): string {
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  return `${hours}:${minutes}`;
}

export async function ensureDataDir(): Promise<void> {
  await fs.mkdir(NOTES_DIR, { recursive: true });

  const starters: Array<[string, string]> = [
    ['SOUL.md', DEFAULT_SOUL_MD],
    ['MEMORY.md', DEFAULT_MEMORY_MD],
    ['REMINDERS.md', DEFAULT_REMINDERS_MD]
  ];

  for (const [filename, content] of starters) {
    const filePath = path.join(DATA_DIR, filename);
    try {
      await fs.access(filePath);
    } catch {
      await fs.writeFile(filePath, content, 'utf8');
    }
  }
}

export function resolveSafeMemoryPath(relPath: string): string {
  const normalized = relPath.replace(/\\/g, '/').trim().replace(/^\/+/, '');
  if (ROOT_MEMORY_FILES.has(normalized)) {
    return path.join(DATA_DIR, normalized);
  }

  if (normalized.startsWith('notes/') && normalized.endsWith('.md')) {
    const base = path.basename(normalized);
    if (base === normalized.slice('notes/'.length) && /^[a-zA-Z0-9_.-]+\.md$/.test(base)) {
      return path.join(NOTES_DIR, base);
    }
  }

  throw new Error(`Invalid memory file path: ${relPath}`);
}

export interface MemoryFileEntry {
  path: string;
  label: string;
  kind: 'core' | 'note';
}

export async function listMemoryFiles(): Promise<MemoryFileEntry[]> {
  await ensureDataDir();
  const entries: MemoryFileEntry[] = [
    { path: 'SOUL.md', label: 'SOUL.md', kind: 'core' },
    { path: 'MEMORY.md', label: 'MEMORY.md', kind: 'core' },
    { path: 'REMINDERS.md', label: 'REMINDERS.md', kind: 'core' }
  ];

  try {
    const noteFiles = await fs.readdir(NOTES_DIR);
    const mdFiles = noteFiles
      .filter((name) => name.endsWith('.md') && /^[a-zA-Z0-9_.-]+\.md$/.test(name))
      .sort((a, b) => b.localeCompare(a));

    for (const file of mdFiles) {
      entries.push({
        path: `notes/${file}`,
        label: file.replace(/\.md$/, ''),
        kind: 'note'
      });
    }
  } catch {
    // notes directory may be empty
  }

  return entries;
}

export async function readMemoryFile(relPath: string): Promise<string> {
  await ensureDataDir();
  const fullPath = resolveSafeMemoryPath(relPath);
  try {
    return await fs.readFile(fullPath, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return '';
    }
    throw err;
  }
}

export async function writeMemoryFile(relPath: string, content: string): Promise<void> {
  await ensureDataDir();
  const fullPath = resolveSafeMemoryPath(relPath);
  await fs.mkdir(path.dirname(fullPath), { recursive: true });
  await fs.writeFile(fullPath, content, 'utf8');
}

export async function appendDailyNote(text: string, dateStr?: string): Promise<{ file: string; entry: string }> {
  await ensureDataDir();
  const targetDate =
    dateStr && /^\d{4}-\d{2}-\d{2}$/.test(dateStr.trim())
      ? dateStr.trim()
      : getLocalDateString();
  const relPath = `notes/${targetDate}.md`;
  const fullPath = resolveSafeMemoryPath(relPath);

  let existing = '';
  try {
    existing = await fs.readFile(fullPath, 'utf8');
  } catch {
    existing = `# Notes for ${targetDate}\n\n`;
  }

  const line = `- [${getLocalTimeString()}] ${text.trim()}`;
  const prefix = existing.endsWith('\n') || existing === '' ? existing : `${existing}\n`;
  await fs.writeFile(fullPath, `${prefix}${line}\n`, 'utf8');
  return { file: relPath, entry: line };
}

export async function appendPinnedMemory(fact: string): Promise<{ file: string; entry: string }> {
  await ensureDataDir();
  const existing = await readMemoryFile('MEMORY.md');
  const cleaned = existing.replace(
    /^- \(Empty for now\. Ask Marimo to remember something, or edit this file directly\.\)\r?\n?/m,
    ''
  );
  const line = `- ${fact.trim()}`;
  const prefix = cleaned.endsWith('\n') || cleaned === '' ? cleaned : `${cleaned}\n`;
  await writeMemoryFile('MEMORY.md', `${prefix}${line}\n`);
  return { file: 'MEMORY.md', entry: line };
}

export async function appendReminder(task: string, due?: string): Promise<{ file: string; entry: string }> {
  await ensureDataDir();
  const existing = await readMemoryFile('REMINDERS.md');
  const dueSuffix = due && due.trim() ? ` (due: ${due.trim()})` : '';
  const line = `- [ ] ${task.trim()}${dueSuffix}`;
  const prefix = existing.endsWith('\n') || existing === '' ? existing : `${existing}\n`;
  await writeMemoryFile('REMINDERS.md', `${prefix}${line}\n`);
  return { file: 'REMINDERS.md', entry: line };
}

export interface SearchMatch {
  file: string;
  line: number;
  text: string;
}

export async function searchMarkdownFiles(query: string, maxMatches = 30): Promise<SearchMatch[]> {
  await ensureDataDir();
  const needle = query.trim().toLowerCase();
  if (!needle) {
    return [];
  }

  const files = await listMemoryFiles();
  const matches: SearchMatch[] = [];

  for (const entry of files) {
    if (matches.length >= maxMatches) break;
    const content = await readMemoryFile(entry.path);
    const lines = content.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      if (lines[i].toLowerCase().includes(needle)) {
        matches.push({
          file: entry.path,
          line: i + 1,
          text: lines[i].trim()
        });
        if (matches.length >= maxMatches) break;
      }
    }
  }

  return matches;
}

export async function buildSystemPrompt(): Promise<string> {
  await ensureDataDir();
  const [soul, memory] = await Promise.all([
    readMemoryFile('SOUL.md'),
    readMemoryFile('MEMORY.md')
  ]);

  const today = getLocalDateString();
  const nowTime = getLocalTimeString();

  return [
    soul.trim(),
    '',
    '---',
    `Current local date and time: ${today} ${nowTime}`,
    '',
    '## Pinned Memory (MEMORY.md)',
    memory.trim() || '(No pinned facts yet.)'
  ].join('\n');
}
