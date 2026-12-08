import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { DATA_DIR } from './config.js';
import {
  ensureDataDir,
  getLocalDateString,
  readMemoryFile,
  writeMemoryFile
} from './memory.js';

export const REMINDER_STATE_PATH = path.join(DATA_DIR, 'reminder-state.json');

export interface ScheduledReminder {
  id: string;
  rawLine: string;
  task: string;
  dueLabel: string;
  dueTimestamp: number;
}

export interface ReminderState {
  notified: Record<string, string>;
}

const DUE_TIMESTAMP_RE = /@(\d{4})-(\d{2})-(\d{2})\s+(\d{2}):(\d{2})\b/;

export function formatLocalDueTimestamp(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return `${y}-${m}-${d} ${hh}:${mm}`;
}

export function parseDueTimestamp(text: string): { dueLabel: string; dueTimestamp: number } | null {
  const match = text.match(DUE_TIMESTAMP_RE);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);

  const parsed = new Date(year, month - 1, day, hour, minute, 0, 0);
  if (
    parsed.getFullYear() !== year ||
    parsed.getMonth() !== month - 1 ||
    parsed.getDate() !== day ||
    parsed.getHours() !== hour ||
    parsed.getMinutes() !== minute
  ) {
    return null;
  }

  return {
    dueLabel: `${match[1]}-${match[2]}-${match[3]} ${match[4]}:${match[5]}`,
    dueTimestamp: parsed.getTime()
  };
}

export function parseScheduledReminders(content: string): ScheduledReminder[] {
  const lines = content ? content.split(/\r?\n/) : [];
  const items: ScheduledReminder[] = [];

  for (const line of lines) {
    const active = line.match(/^\s*-\s*\[\s\]\s+(.+)$/);
    if (!active) continue;

    const body = active[1].trim();
    const due = parseDueTimestamp(body);
    if (!due) continue;

    const task = body.replace(DUE_TIMESTAMP_RE, '').replace(/\s{2,}/g, ' ').trim();
    items.push({
      id: `${due.dueLabel}|${task.toLowerCase()}`,
      rawLine: line.trim(),
      task: task || body,
      dueLabel: due.dueLabel,
      dueTimestamp: due.dueTimestamp
    });
  }

  return items;
}

async function readReminderState(): Promise<ReminderState> {
  try {
    const raw = await fs.readFile(REMINDER_STATE_PATH, 'utf8');
    const parsed = JSON.parse(raw) as Partial<ReminderState>;
    const notified: Record<string, string> = {};
    if (parsed && parsed.notified && typeof parsed.notified === 'object') {
      for (const [k, v] of Object.entries(parsed.notified)) {
        if (typeof v === 'string') {
          notified[k] = v;
        }
      }
    }
    return { notified };
  } catch {
    return { notified: {} };
  }
}

async function writeReminderState(state: ReminderState): Promise<void> {
  await fs.mkdir(path.dirname(REMINDER_STATE_PATH), { recursive: true });
  const tmpPath = `${REMINDER_STATE_PATH}.${crypto.randomUUID()}.tmp`;
  await fs.writeFile(tmpPath, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
  await fs.rename(tmpPath, REMINDER_STATE_PATH);
}

export async function listDueReminders(now = new Date()): Promise<{
  due: ScheduledReminder[];
}> {
  await ensureDataDir();
  const content = await readMemoryFile('REMINDERS.md');
  const scheduled = parseScheduledReminders(content);
  const nowMs = now.getTime();
  return {
    due: scheduled.filter((item) => nowMs >= item.dueTimestamp)
  };
}

let reminderCheckChain: Promise<unknown> = Promise.resolve();

export function checkDueReminders(now = new Date()): Promise<{
  due: ScheduledReminder[];
  newlyDue: ScheduledReminder[];
}> {
  const run = reminderCheckChain.then(() => checkDueRemindersUnsafe(now));
  reminderCheckChain = run.catch(() => undefined);
  return run;
}

async function checkDueRemindersUnsafe(now = new Date()): Promise<{
  due: ScheduledReminder[];
  newlyDue: ScheduledReminder[];
}> {
  await ensureDataDir();
  const content = await readMemoryFile('REMINDERS.md');
  const scheduled = parseScheduledReminders(content);
  const nowMs = now.getTime();
  const due = scheduled.filter((item) => nowMs >= item.dueTimestamp);

  const state = await readReminderState();
  const activeIds = new Set(scheduled.map((s) => s.id));

  let stateChanged = false;
  const nextNotified: Record<string, string> = {};
  for (const [id, ts] of Object.entries(state.notified)) {
    if (activeIds.has(id)) {
      nextNotified[id] = ts;
    } else {
      stateChanged = true;
    }
  }

  const newlyDue: ScheduledReminder[] = [];
  for (const item of due) {
    if (!nextNotified[item.id]) {
      newlyDue.push(item);
      nextNotified[item.id] = now.toISOString();
      stateChanged = true;
    }
  }

  if (stateChanged) {
    await writeReminderState({ notified: nextNotified });
  }

  return { due, newlyDue };
}

export type SnoozeReminderResult =
  | { status: 'snoozed'; file: string; entry: string; dueLabel: string }
  | { status: 'not_found'; file: string }
  | { status: 'ambiguous'; file: string; matches: string[] };

export async function snoozeReminder(
  query: string,
  minutes = 15,
  now = new Date()
): Promise<SnoozeReminderResult> {
  await ensureDataDir();
  const existing = await readMemoryFile('REMINDERS.md');
  const lines = existing ? existing.split(/\r?\n/) : [];
  const needle = query.trim().toLowerCase();
  if (!needle) {
    return { status: 'not_found', file: 'REMINDERS.md' };
  }

  const activeLines: Array<{ index: number; rawLine: string; body: string }> = [];
  for (let i = 0; i < lines.length; i += 1) {
    const match = lines[i].match(/^\s*-\s*\[\s\]\s+(.+)$/);
    if (match) {
      activeLines.push({ index: i, rawLine: lines[i], body: match[1].trim() });
    }
  }

  const matches = activeLines.filter(
    (entry) =>
      entry.rawLine.trim().toLowerCase() === needle || entry.body.toLowerCase().includes(needle)
  );

  if (matches.length === 0) {
    return { status: 'not_found', file: 'REMINDERS.md' };
  }

  const exact = matches.filter(
    (entry) =>
      entry.rawLine.trim().toLowerCase() === needle || entry.body.toLowerCase() === needle
  );
  const candidates = exact.length > 0 ? exact : matches;

  if (candidates.length > 1) {
    return {
      status: 'ambiguous',
      file: 'REMINDERS.md',
      matches: candidates.map((m) => m.rawLine.trim())
    };
  }

  const target = candidates[0];
  const parsedDue = parseDueTimestamp(target.body);
  const baseMs = Math.max(parsedDue?.dueTimestamp ?? now.getTime(), now.getTime());
  const nextDate = new Date(baseMs + minutes * 60_000);
  const nextDueLabel = formatLocalDueTimestamp(nextDate);

  const updatedLine = DUE_TIMESTAMP_RE.test(target.rawLine)
    ? target.rawLine.replace(DUE_TIMESTAMP_RE, `@${nextDueLabel}`)
    : `${target.rawLine.trimEnd()} @${nextDueLabel}`;

  lines[target.index] = updatedLine;
  const serialized = `${lines.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd()}\n`;
  await writeMemoryFile('REMINDERS.md', serialized);

  return {
    status: 'snoozed',
    file: 'REMINDERS.md',
    entry: updatedLine.trim(),
    dueLabel: nextDueLabel
  };
}

function summarizeYesterdayNote(content: string): string | null {
  const lines = content
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));
  if (lines.length === 0) return null;

  const lastLine = lines[lines.length - 1]
    .replace(/^-\s*\[\d{2}:\d{2}\]\s*/, '')
    .replace(/^-\s+/, '')
    .trim();
  if (!lastLine) return null;

  const snippet = lastLine.length > 72 ? `${lastLine.slice(0, 69).trimEnd()}...` : lastLine;
  return lines.length > 1 ? `${lines.length} notes, latest: ${snippet}` : snippet;
}

export async function buildGroundedGreeting(now = new Date()): Promise<{
  greeting: string | null;
  dueCount: number;
  yesterdayFile?: string;
}> {
  await ensureDataDir();
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  const yesterdayStr = getLocalDateString(yesterday);
  const yesterdayRelPath = `notes/${yesterdayStr}.md`;

  const [remindersContent, yesterdayContent] = await Promise.all([
    readMemoryFile('REMINDERS.md'),
    readMemoryFile(yesterdayRelPath)
  ]);

  const scheduled = parseScheduledReminders(remindersContent);
  const due = scheduled.filter((item) => now.getTime() >= item.dueTimestamp);
  const yesterdaySummary = yesterdayContent ? summarizeYesterdayNote(yesterdayContent) : null;

  const parts: string[] = [];
  if (due.length > 0) {
    const preview = due
      .slice(0, 2)
      .map((d) => d.task)
      .join(', ');
    const extra = due.length > 2 ? ` (+${due.length - 2} more)` : '';
    parts.push(
      due.length === 1
        ? `Reminder due: ${preview}.`
        : `${due.length} reminders due: ${preview}${extra}.`
    );
  }

  if (yesterdaySummary) {
    parts.push(`Yesterday (${yesterdayStr}): ${yesterdaySummary}.`);
  }

  return {
    greeting: parts.length > 0 ? parts.join(' ') : null,
    dueCount: due.length,
    ...(yesterdaySummary ? { yesterdayFile: yesterdayRelPath } : {})
  };
}
