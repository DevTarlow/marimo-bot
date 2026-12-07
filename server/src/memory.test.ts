import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'marimo-memory-test-'));
process.env.MARIMO_DATA_DIR = tmpDir;

const memory = await import('./memory.js');
const tools = await import('./tools.js');

const remindersPath = path.join(tmpDir, 'REMINDERS.md');

before(async () => {
  await memory.ensureDataDir();
});

after(async () => {
  await fs.rm(tmpDir, { recursive: true, force: true });
});

describe('setReminderCompleted ambiguity handling', () => {
  it('returns ambiguous with matching items and makes zero writes when multiple active reminders match', async () => {
    const initial = '# Reminders\n\n- [ ] Call dentist\n- [ ] Call bank\n';
    await memory.writeMemoryFile('REMINDERS.md', initial);
    const beforeStat = await fs.stat(remindersPath);

    const result = await memory.setReminderCompleted('call', true);

    assert.equal(result.status, 'ambiguous');
    assert.equal(result.file, 'REMINDERS.md');
    assert.deepEqual(result.matches, ['- [ ] Call dentist', '- [ ] Call bank']);

    const afterContent = await fs.readFile(remindersPath, 'utf8');
    const afterStat = await fs.stat(remindersPath);
    assert.equal(afterContent, initial);
    assert.equal(afterStat.mtimeMs, beforeStat.mtimeMs);
  });

  it('still returns ambiguous for multiple active matches even if a completed exact match exists', async () => {
    const initial = '# Reminders\n\n- [x] Call\n- [ ] Call dentist\n- [ ] Call bank\n';
    await memory.writeMemoryFile('REMINDERS.md', initial);

    const result = await memory.setReminderCompleted('call', true);

    assert.equal(result.status, 'ambiguous');
    assert.deepEqual(result.matches, ['- [ ] Call dentist', '- [ ] Call bank']);

    const afterContent = await fs.readFile(remindersPath, 'utf8');
    assert.equal(afterContent, initial);
  });

  it('completes the single remaining active reminder when another match is already done', async () => {
    const initial = '# Reminders\n\n- [x] Call dentist\n- [ ] Call bank\n';
    await memory.writeMemoryFile('REMINDERS.md', initial);

    const result = await memory.setReminderCompleted('call', true);

    assert.equal(result.status, 'updated');
    assert.equal(result.entry, '- [x] Call bank');

    const afterContent = await fs.readFile(remindersPath, 'utf8');
    assert.equal(afterContent, '# Reminders\n\n- [x] Call dentist\n- [x] Call bank\n');
  });

  it('complete_reminder tool returns ambiguous notice and makes zero writes', async () => {
    const initial = '# Reminders\n\n- [ ] Call dentist\n- [ ] Call bank\n';
    await memory.writeMemoryFile('REMINDERS.md', initial);

    const completeTool = tools.getBuiltinTools().find((t) => t.name === 'complete_reminder');
    assert.ok(completeTool, 'complete_reminder tool should exist');

    const output = await completeTool.execute({ query: 'call' });

    assert.ok(output.startsWith(tools.AMBIGUOUS_REMINDER_PREFIX));
    assert.ok(output.includes('- [ ] Call dentist'));
    assert.ok(output.includes('- [ ] Call bank'));
    assert.equal(await fs.readFile(remindersPath, 'utf8'), initial);
  });
});

describe('clearCompletedReminders', () => {
  it('removes - [x] and - [X] lines while preserving active reminders', async () => {
    const initial =
      '# Reminders\n\n- [x] Call dentist\n- [ ] Call bank\n- [X] Buy groceries\n';
    await memory.writeMemoryFile('REMINDERS.md', initial);

    const result = await memory.clearCompletedReminders();

    assert.equal(result.removedCount, 2);
    assert.equal(result.content, '# Reminders\n\n- [ ] Call bank\n');
    assert.equal(await fs.readFile(remindersPath, 'utf8'), '# Reminders\n\n- [ ] Call bank\n');
  });

  it('makes zero writes when there are no completed reminders', async () => {
    const initial = '# Reminders\n\n- [ ] Call bank\n';
    await memory.writeMemoryFile('REMINDERS.md', initial);
    const beforeStat = await fs.stat(remindersPath);

    const result = await memory.clearCompletedReminders();

    assert.equal(result.removedCount, 0);
    assert.equal(result.content, initial);
    const afterStat = await fs.stat(remindersPath);
    assert.equal(afterStat.mtimeMs, beforeStat.mtimeMs);
  });
});

describe('restoreDefaultSoul', () => {
  it('restores SOUL.md to DEFAULT_SOUL_MD after customization', async () => {
    const soulPath = path.join(tmpDir, 'SOUL.md');
    await memory.writeMemoryFile('SOUL.md', '# Custom Soul\n\nBe a pirate.\n');
    assert.equal(memory.isDefaultSoulContent(await fs.readFile(soulPath, 'utf8')), false);

    const result = await memory.restoreDefaultSoul();

    assert.equal(result.file, 'SOUL.md');
    assert.equal(result.content, memory.DEFAULT_SOUL_MD);
    assert.equal(await fs.readFile(soulPath, 'utf8'), memory.DEFAULT_SOUL_MD);
    assert.equal(memory.isDefaultSoulContent(result.content), true);
  });
});
