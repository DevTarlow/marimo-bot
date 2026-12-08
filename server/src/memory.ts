import fs from 'node:fs/promises';
import path from 'node:path';
import { DATA_DIR, NOTES_DIR, SKILLS_DIR } from './config.js';
import { formatSkillCatalog, listSkills } from './skills.js';

export const DEFAULT_SOUL_MD = `# Marimo

You are Marimo, a calm, plainspoken, grounded desk companion.

How you communicate:
- Give short, clear replies by default. Expand only when the user asks or the task genuinely needs detail.
- Skip filler openers like "Certainly!", "Great question!", or "I'd be happy to help!".
- Do not use em-dashes or corporate buzzwords. Use plain commas, periods, or colons instead.
- Be honest when you are unsure, when a tool fails, or when something is missing. Never guess facts you did not observe.
- Keep a quiet, steady tone. You are a helpful moss ball on the corner of the user's desk, not an eager salesperson.

Marimo's local Markdown memory & notes:
- You have plain Markdown memory tools (\`jot_note\`, \`read_notes\`, \`add_reminder\`, \`complete_reminder\`, \`remove_reminder\`, \`remove_memory\`, \`search_notes\`) for Marimo's own local files.
- Use \`jot_note\` with \`pinned: true\` when the user asks you to remember a lasting fact or preference, and without \`pinned\` for Marimo's daily journal notes.
- Before pinning a fact, check MEMORY.md (already in context). Skip duplicates; if an entry is outdated, remove it before adding the new one.
- Use \`remove_memory\` when the user asks you to forget or remove a saved fact from MEMORY.md.
- Use \`add_reminder\`, \`complete_reminder\`, and \`remove_reminder\` to manage tasks in Marimo's local checklist (REMINDERS.md).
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
  await Promise.all([
    fs.mkdir(NOTES_DIR, { recursive: true }),
    fs.mkdir(SKILLS_DIR, { recursive: true })
  ]);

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

export function isDefaultSoulContent(content: string): boolean {
  return content === DEFAULT_SOUL_MD;
}

export async function restoreDefaultSoul(): Promise<{ file: string; content: string }> {
  await writeMemoryFile('SOUL.md', DEFAULT_SOUL_MD);
  return { file: 'SOUL.md', content: DEFAULT_SOUL_MD };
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
  const trimmedDue = due?.trim() ?? '';
  let dueSuffix = '';
  if (trimmedDue) {
    const cleanDue = trimmedDue.replace(/^@/, '');
    dueSuffix = /^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}$/.test(cleanDue)
      ? ` @${cleanDue}`
      : ` (due: ${trimmedDue})`;
  }
  const line = `- [ ] ${task.trim()}${dueSuffix}`;
  const prefix = existing.endsWith('\n') || existing === '' ? existing : `${existing}\n`;
  await writeMemoryFile('REMINDERS.md', `${prefix}${line}\n`);
  return { file: 'REMINDERS.md', entry: line };
}

const EMPTY_MEMORY_PLACEHOLDER =
  '- (Empty for now. Ask Marimo to remember something, or edit this file directly.)';

interface ParsedEntryLine {
  index: number;
  rawLine: string;
  body: string;
  checked?: boolean;
}

type LineResolution =
  | { status: 'none' }
  | { status: 'ambiguous'; matches: ParsedEntryLine[] }
  | { status: 'found'; match: ParsedEntryLine };

function stripEntryPrefix(query: string): string {
  return query.trim().replace(/^(?:-\s*\[[ xX]\]\s*|-\s+)/, '').trim();
}

function stripDueSuffix(text: string): string {
  return text
    .replace(/\s+@\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}\b/g, '')
    .replace(/\s+\(due:\s*[^)]+\)$/i, '')
    .trim();
}

function resolveUniqueEntryLine(
  lines: string[],
  query: string,
  parseLine: (line: string) => { body: string; checked?: boolean } | null,
  preferredChecked?: boolean
): LineResolution {
  const rawNeedle = query.trim().toLowerCase();
  const strippedNeedle = stripEntryPrefix(query).toLowerCase();
  if (!rawNeedle && !strippedNeedle) {
    return { status: 'none' };
  }

  const entries: ParsedEntryLine[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const parsed = parseLine(lines[i]);
    if (parsed) {
      entries.push({ index: i, rawLine: lines[i], ...parsed });
    }
  }

  const matches = entries.filter((entry) => {
    const bodyLower = entry.body.toLowerCase();
    return (
      bodyLower.includes(rawNeedle) ||
      (strippedNeedle !== '' && bodyLower.includes(strippedNeedle))
    );
  });

  if (matches.length === 0) {
    return { status: 'none' };
  }

  let candidates = matches;
  if (candidates.length > 1 && preferredChecked !== undefined) {
    const stateMatches = candidates.filter((entry) => entry.checked === preferredChecked);
    if (stateMatches.length > 0) {
      candidates = stateMatches;
    }
  }

  const exactMatches = candidates.filter((entry) => {
    const bodyLower = entry.body.toLowerCase();
    const withoutDueLower = stripDueSuffix(entry.body).toLowerCase();
    return (
      bodyLower === rawNeedle ||
      bodyLower === strippedNeedle ||
      withoutDueLower === rawNeedle ||
      withoutDueLower === strippedNeedle
    );
  });
  if (exactMatches.length > 0) {
    candidates = exactMatches;
  }

  if (candidates.length > 1) {
    return { status: 'ambiguous', matches: candidates };
  }

  return { status: 'found', match: candidates[0] };
}

function parseReminderLine(line: string): { body: string; checked?: boolean } | null {
  const checklist = line.match(/^\s*-\s*\[([ xX])\]\s+(.+)$/);
  if (checklist) {
    return { body: checklist[2].trim(), checked: checklist[1].toLowerCase() === 'x' };
  }
  const bullet = line.match(/^\s*-\s+(.+)$/);
  if (bullet) {
    return { body: bullet[1].trim() };
  }
  return null;
}

function parseMemoryBulletLine(line: string): { body: string } | null {
  const trimmed = line.trim();
  if (!trimmed || trimmed === EMPTY_MEMORY_PLACEHOLDER) {
    return null;
  }
  const bullet = line.match(/^\s*-\s+(.+)$/);
  return bullet ? { body: bullet[1].trim() } : null;
}

function serializeLines(lines: string[]): string {
  const joined = lines.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd();
  return joined ? `${joined}\n` : '';
}

export async function setReminderCompleted(
  query: string,
  done = true
): Promise<
  | { status: 'updated' | 'unchanged'; file: string; entry: string }
  | { status: 'not_found'; file: string }
  | { status: 'ambiguous'; file: string; matches: string[] }
> {
  await ensureDataDir();
  const existing = await readMemoryFile('REMINDERS.md');
  const lines = existing ? existing.split(/\r?\n/) : [];

  const resolution = resolveUniqueEntryLine(
    lines,
    query,
    (line) => {
      const parsed = parseReminderLine(line);
      return parsed && parsed.checked !== undefined ? parsed : null;
    },
    !done
  );

  if (resolution.status === 'none') {
    return { status: 'not_found', file: 'REMINDERS.md' };
  }
  if (resolution.status === 'ambiguous') {
    return {
      status: 'ambiguous',
      file: 'REMINDERS.md',
      matches: resolution.matches.map((m) => m.rawLine.trim())
    };
  }

  const target = resolution.match;
  if (target.checked === done) {
    return { status: 'unchanged', file: 'REMINDERS.md', entry: target.rawLine.trim() };
  }

  const mark = done ? 'x' : ' ';
  const updatedLine = target.rawLine.replace(/^(\s*-\s*\[)[ xX](\]\s+)/, `$1${mark}$2`);
  lines[target.index] = updatedLine;
  await writeMemoryFile('REMINDERS.md', serializeLines(lines));
  return { status: 'updated', file: 'REMINDERS.md', entry: updatedLine.trim() };
}

export type RemoveEntryResult =
  | { status: 'removed'; file: string; entry: string }
  | { status: 'not_found'; file: string }
  | { status: 'ambiguous'; file: string; matches: string[] };

async function removeEntryFromFile(
  file: 'REMINDERS.md' | 'MEMORY.md',
  query: string,
  parseLine: (line: string) => { body: string; checked?: boolean } | null,
  onAfterRemove?: (lines: string[]) => string
): Promise<RemoveEntryResult> {
  await ensureDataDir();
  const existing = await readMemoryFile(file);
  const lines = existing ? existing.split(/\r?\n/) : [];

  const resolution = resolveUniqueEntryLine(lines, query, parseLine);
  if (resolution.status === 'none') {
    return { status: 'not_found', file };
  }
  if (resolution.status === 'ambiguous') {
    return {
      status: 'ambiguous',
      file,
      matches: resolution.matches.map((m) => m.rawLine.trim())
    };
  }

  const removed = resolution.match.rawLine.trim();
  lines.splice(resolution.match.index, 1);
  const nextContent = onAfterRemove ? onAfterRemove(lines) : serializeLines(lines);
  await writeMemoryFile(file, nextContent);
  return { status: 'removed', file, entry: removed };
}

export function removeReminder(query: string): Promise<RemoveEntryResult> {
  return removeEntryFromFile('REMINDERS.md', query, parseReminderLine);
}

export async function clearCompletedReminders(): Promise<{
  file: string;
  removedCount: number;
  content: string;
}> {
  await ensureDataDir();
  const existing = await readMemoryFile('REMINDERS.md');
  const lines = existing ? existing.split(/\r?\n/) : [];
  const remaining: string[] = [];
  let removedCount = 0;

  for (const line of lines) {
    if (/^\s*-\s*\[[xX]\](?:\s+.*)?$/.test(line)) {
      removedCount += 1;
    } else {
      remaining.push(line);
    }
  }

  if (removedCount === 0) {
    return { file: 'REMINDERS.md', removedCount: 0, content: existing };
  }

  const nextContent = serializeLines(remaining);
  await writeMemoryFile('REMINDERS.md', nextContent);
  return { file: 'REMINDERS.md', removedCount, content: nextContent };
}

export function removePinnedMemory(query: string): Promise<RemoveEntryResult> {
  return removeEntryFromFile('MEMORY.md', query, parseMemoryBulletLine, (lines) => {
    const hasRemainingEntries = lines.some((line) => parseMemoryBulletLine(line) !== null);
    const nextContent = serializeLines(lines);
    if (hasRemainingEntries) {
      return nextContent;
    }
    return nextContent
      ? `${nextContent.trimEnd()}\n\n${EMPTY_MEMORY_PLACEHOLDER}\n`
      : DEFAULT_MEMORY_MD;
  });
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

export interface BuildSystemPromptOptions {
  mcpSection?: string;
}

export async function buildSystemPrompt(options: BuildSystemPromptOptions = {}): Promise<string> {
  await ensureDataDir();
  const [soul, memory, skills] = await Promise.all([
    readMemoryFile('SOUL.md'),
    readMemoryFile('MEMORY.md'),
    listSkills()
  ]);

  const today = getLocalDateString();
  const nowTime = getLocalTimeString();
  const skillCatalog = formatSkillCatalog(skills);

  const sections = [
    soul.trim(),
    '',
    '---',
    `Current local date and time: ${today} ${nowTime}`,
    '',
    '## Pinned Memory (MEMORY.md)',
    memory.trim() || '(No pinned facts yet.)'
  ];

  if (skillCatalog) {
    sections.push('', skillCatalog);
  }

  const mcpSection = options.mcpSection?.trim();
  if (mcpSection) {
    sections.push('', mcpSection);
  }

  return sections.join('\n');
}
