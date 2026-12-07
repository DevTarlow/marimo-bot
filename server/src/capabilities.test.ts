import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'marimo-capabilities-test-'));
process.env.MARIMO_DATA_DIR = tmpDir;

const memory = await import('./memory.js');
const skills = await import('./skills.js');
const reminders = await import('./reminders.js');
const tools = await import('./tools.js');

before(async () => {
  await memory.ensureDataDir();
});

after(async () => {
  await fs.rm(tmpDir, { recursive: true, force: true });
});

describe('SKILL.md frontmatter parsing and load_skill', () => {
  it('parses YAML frontmatter name, description, and body and ignores missing descriptions', () => {
    const parsed = skills.parseSkillMarkdown(
      `---\r\nname: "focus-check"\r\ndescription: 'Short focus reset routine.'\r\n---\r\n\r\n# Focus Check\r\n\r\nTake one breath and pick the top task.\r\n`,
      'fallback-dir'
    );
    assert.deepEqual(parsed, {
      name: 'focus-check',
      description: 'Short focus reset routine.',
      body: '# Focus Check\n\nTake one breath and pick the top task.'
    });

    const missingDesc = skills.parseSkillMarkdown('---\nname: broken\n---\n\nBody', 'broken');
    assert.equal(missingDesc, null);
  });

  it('injects only compact 1-line catalog into system prompt and loads full body on demand', async () => {
    const skillDir = path.join(tmpDir, 'skills', 'quick-standup');
    await fs.mkdir(skillDir, { recursive: true });
    await fs.writeFile(
      path.join(skillDir, 'SKILL.md'),
      `---\nname: quick-standup\ndescription: Summarize yesterday, today, and blockers in 3 bullets.\n---\n\n# Quick Standup\n\nRead yesterday's note and list 3 concise bullets.\nSECRET_SKILL_BODY_MARKER\n`,
      'utf8'
    );

    const prompt = await memory.buildSystemPrompt();
    assert.ok(
      prompt.includes('- quick-standup: Summarize yesterday, today, and blockers in 3 bullets.')
    );
    assert.equal(prompt.includes('SECRET_SKILL_BODY_MARKER'), false);

    const loadSkillTool = tools.getBuiltinTools().find((t) => t.name === 'load_skill');
    assert.ok(loadSkillTool, 'load_skill tool should exist');

    const loaded = await loadSkillTool.execute({ name: 'quick-standup' });
    assert.ok(loaded.includes('# Skill: quick-standup'));
    assert.ok(loaded.includes('SECRET_SKILL_BODY_MARKER'));

    const missing = await loadSkillTool.execute({ name: 'nonexistent-skill' });
    assert.ok(missing.includes('Available skills: quick-standup'));
  });
});

describe('due reminders, notified-state deduplication, and snooze', () => {
  it('parses @YYYY-MM-DD HH:MM on active items and ignores untagged or completed lines', () => {
    const parsed = reminders.parseScheduledReminders(
      [
        '# Reminders',
        '- [ ] Take dog out @2026-12-08 09:00',
        '- [ ] Send invoice',
        '- [x] Already done @2026-12-08 08:00',
        '- [ ] Invalid date @2026-02-31 25:00'
      ].join('\n')
    );

    assert.equal(parsed.length, 1);
    assert.equal(parsed[0].task, 'Take dog out');
    assert.equal(parsed[0].dueLabel, '2026-12-08 09:00');
  });

  it('deduplicates notifications in reminder-state.json across repeated checks', async () => {
    await fs.rm(reminders.REMINDER_STATE_PATH, { force: true });
    await memory.writeMemoryFile(
      'REMINDERS.md',
      '# Reminders\n\n- [ ] Take dog out @2026-12-08 09:00\n- [ ] Future task @2026-12-08 18:00\n- [ ] Send invoice\n'
    );

    const checkTime = new Date(2026, 11, 8, 9, 5, 0, 0);
    const first = await reminders.checkDueReminders(checkTime);
    assert.equal(first.due.length, 1);
    assert.equal(first.newlyDue.length, 1);
    assert.equal(first.newlyDue[0].task, 'Take dog out');

    const second = await reminders.checkDueReminders(new Date(2026, 11, 8, 9, 6, 0, 0));
    assert.equal(second.due.length, 1);
    assert.equal(second.newlyDue.length, 0);

    const stateRaw = JSON.parse(await fs.readFile(reminders.REMINDER_STATE_PATH, 'utf8')) as {
      notified: Record<string, string>;
    };
    assert.ok(stateRaw.notified['2026-12-08 09:00|take dog out']);
  });

  it('snoozeReminder bumps @YYYY-MM-DD HH:MM by 15m and triggers fresh notification when new time arrives', async () => {
    await memory.writeMemoryFile(
      'REMINDERS.md',
      '# Reminders\n\n- [ ] Take dog out @2026-12-08 09:00\n- [ ] Send invoice\n'
    );

    const now = new Date(2026, 11, 8, 9, 2, 0, 0);
    await reminders.checkDueReminders(now);

    const snoozed = await reminders.snoozeReminder('- [ ] Take dog out @2026-12-08 09:00', 15, now);
    assert.equal(snoozed.status, 'snoozed');
    if (snoozed.status === 'snoozed') {
      assert.equal(snoozed.dueLabel, '2026-12-08 09:17');
      assert.equal(snoozed.entry, '- [ ] Take dog out @2026-12-08 09:17');
    }

    const beforeSnoozeEnds = await reminders.checkDueReminders(new Date(2026, 11, 8, 9, 10, 0, 0));
    assert.equal(beforeSnoozeEnds.due.length, 0);
    assert.equal(beforeSnoozeEnds.newlyDue.length, 0);

    const afterSnoozeEnds = await reminders.checkDueReminders(new Date(2026, 11, 8, 9, 17, 0, 0));
    assert.equal(afterSnoozeEnds.due.length, 1);
    assert.equal(afterSnoozeEnds.newlyDue.length, 1);
    assert.equal(afterSnoozeEnds.newlyDue[0].dueLabel, '2026-12-08 09:17');
  });

  it('buildGroundedGreeting highlights due reminders and yesterday note without LLM calls', async () => {
    const now = new Date(2026, 11, 8, 9, 10, 0, 0);
    const yesterday = new Date(now);
    yesterday.setDate(yesterday.getDate() - 1);
    const yStr = memory.getLocalDateString(yesterday);

    await memory.writeMemoryFile(
      'REMINDERS.md',
      '# Reminders\n\n- [ ] Take dog out @2026-12-08 09:00\n'
    );
    await memory.writeMemoryFile(
      `notes/${yStr}.md`,
      `# Notes for ${yStr}\n\n- [18:10] Wrapped up local MCP setup\n`
    );

    const result = await reminders.buildGroundedGreeting(now);
    assert.equal(result.dueCount, 1);
    assert.equal(result.yesterdayFile, `notes/${yStr}.md`);
    assert.ok(result.greeting?.includes('Reminder due: Take dog out.'));
    assert.ok(result.greeting?.includes(`Yesterday (${yStr}): Wrapped up local MCP setup.`));
  });
});
