import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'marimo-capabilities-test-'));
process.env.MARIMO_DATA_DIR = tmpDir;

const config = await import('./config.js');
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

  it('rejects path traversal and symlinks outside data/skills and caps long skill bodies', async () => {
    const outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), 'marimo-outside-skill-'));
    try {
      await fs.writeFile(
        path.join(outsideDir, 'SKILL.md'),
        '---\nname: escaped\ndescription: Should never load.\n---\n\nTOP_SECRET\n',
        'utf8'
      );

      const symlinkDir = path.join(tmpDir, 'skills', 'symlinked-dir');
      await fs.symlink(outsideDir, symlinkDir);

      const fileSymlinkDir = path.join(tmpDir, 'skills', 'symlinked-file');
      await fs.mkdir(fileSymlinkDir, { recursive: true });
      await fs.symlink(path.join(outsideDir, 'SKILL.md'), path.join(fileSymlinkDir, 'SKILL.md'));

      assert.equal(await skills.loadSkillByName('../MEMORY.md'), null);
      assert.equal(await skills.loadSkillByName('quick-standup/../../MEMORY.md'), null);
      assert.equal(await skills.loadSkillByName('symlinked-dir'), null);
      assert.equal(await skills.loadSkillByName('symlinked-file'), null);
      assert.equal(await skills.loadSkillByName('escaped'), null);

      const listedNames = (await skills.listSkills()).map((s) => s.name);
      assert.equal(listedNames.includes('escaped'), false);

      const hugeDir = path.join(tmpDir, 'skills', 'huge-skill');
      await fs.mkdir(hugeDir, { recursive: true });
      const longBody = 'A'.repeat(skills.MAX_SKILL_BODY_CHARS + 500);
      await fs.writeFile(
        path.join(hugeDir, 'SKILL.md'),
        `---\nname: huge-skill\ndescription: Oversized skill.\n---\n\n${longBody}\n`,
        'utf8'
      );

      const loadedHuge = await skills.loadSkillByName('huge-skill');
      assert.ok(loadedHuge);
      assert.equal(loadedHuge.truncated, true);
      assert.ok(loadedHuge.body.includes('[Truncated: skill body exceeded'));
      assert.ok(loadedHuge.body.length < longBody.length);
    } finally {
      await fs.rm(outsideDir, { recursive: true, force: true });
    }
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

  it('listDueReminders peeks due items without mutating reminder-state.json', async () => {
    await fs.rm(reminders.REMINDER_STATE_PATH, { force: true });
    await memory.writeMemoryFile(
      'REMINDERS.md',
      '# Reminders\n\n- [ ] Water plants @2026-12-08 09:00\n'
    );

    const checkTime = new Date(2026, 11, 8, 9, 5, 0, 0);
    const peeked = await reminders.listDueReminders(checkTime);
    assert.equal(peeked.due.length, 1);
    assert.equal(peeked.due[0].task, 'Water plants');

    await assert.rejects(fs.access(reminders.REMINDER_STATE_PATH));

    const checked = await reminders.checkDueReminders(checkTime);
    assert.equal(checked.newlyDue.length, 1);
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

  it('serializes concurrent checkDueReminders calls so newlyDue only fires once', async () => {
    await fs.rm(reminders.REMINDER_STATE_PATH, { force: true });
    await memory.writeMemoryFile(
      'REMINDERS.md',
      '# Reminders\n\n- [ ] Concurrent test @2026-12-08 10:00\n'
    );

    const checkTime = new Date(2026, 11, 8, 10, 1, 0, 0);
    const [a, b, c] = await Promise.all([
      reminders.checkDueReminders(checkTime),
      reminders.checkDueReminders(checkTime),
      reminders.checkDueReminders(checkTime)
    ]);

    const totalNewlyDue = a.newlyDue.length + b.newlyDue.length + c.newlyDue.length;
    assert.equal(totalNewlyDue, 1);
    assert.equal(a.due.length, 1);
    assert.equal(b.due.length, 1);
    assert.equal(c.due.length, 1);
  });
});

describe('settings notification sound and volume sanitization', () => {
  it('defaults and clamps reminderAlertsEnabled, muteReminderSound, notificationSound, and notificationVolume', () => {
    const defaults = config.sanitizeSettings({});
    assert.equal(defaults.reminderAlertsEnabled, true);
    assert.equal(defaults.muteReminderSound, false);
    assert.equal(defaults.notificationSound, 'chime');
    assert.equal(defaults.notificationVolume, 70);

    const custom = config.sanitizeSettings({
      reminderAlertsEnabled: false,
      muteReminderSound: true,
      notificationSound: 'bell',
      notificationVolume: 140
    });
    assert.equal(custom.reminderAlertsEnabled, false);
    assert.equal(custom.muteReminderSound, true);
    assert.equal(custom.notificationSound, 'bell');
    assert.equal(custom.notificationVolume, 100);

    const invalid = config.sanitizeSettings({
      reminderAlertsEnabled: 'yes' as unknown as boolean,
      muteReminderSound: 1 as unknown as boolean,
      notificationSound: 'airhorn' as unknown as 'chime',
      notificationVolume: -25
    });
    assert.equal(invalid.reminderAlertsEnabled, true);
    assert.equal(invalid.muteReminderSound, false);
    assert.equal(invalid.notificationSound, 'chime');
    assert.equal(invalid.notificationVolume, 0);
  });
});

describe('MCP tool ordering, collision handling, and routing prompt section', () => {
  it('places active MCP tools before built-ins, preserves built-in names on collision, and prefixes OpenAI descriptions', async () => {
    const mockMcpManager = {
      getStatuses: () => [
        {
          id: 'lichen-mcp',
          name: 'lichen-mcp',
          enabled: true,
          requireConfirm: false,
          transport: 'stdio' as const,
          connected: true,
          instructions: 'Read and edit Lichen dashboard.\nUse add_note to write.',
          tools: [
            {
              name: 'search_notes',
              description: 'Search Lichen notes by keyword.',
              inputSchema: { type: 'object', properties: { keyword: { type: 'string' } } },
              enabled: true,
              requireConfirm: false
            },
            {
              name: 'add_note',
              description: 'Add a new Lichen note from plain text.',
              inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
              enabled: true,
              requireConfirm: false
            },
            {
              name: 'disabled_tool',
              description: 'Should not appear.',
              inputSchema: { type: 'object', properties: {} },
              enabled: false,
              requireConfirm: false
            }
          ]
        }
      ],
      callTool: async () => 'ok'
    };

    const mcpConfig = config.DEFAULT_MCP_CONFIG;
    const activeTools = tools.getActiveTools(mockMcpManager, mcpConfig);
    const names = activeTools.map((t) => t.name);

    assert.equal(names[0], 'lichen-mcp__search_notes');
    assert.equal(names[1], 'add_note');
    assert.equal(names.includes('disabled_tool'), false);
    assert.ok(names.indexOf('add_note') < names.indexOf('jot_note'));
    assert.ok(names.includes('search_notes'));

    const openAi = tools.toOpenAiTools(activeTools);
    const addNoteOpenAi = openAi.find((t) => t.function.name === 'add_note');
    assert.equal(
      addNoteOpenAi?.function.description,
      '[MCP: lichen-mcp] Add a new Lichen note from plain text.'
    );
    const jotNoteOpenAi = openAi.find((t) => t.function.name === 'jot_note');
    assert.ok(jotNoteOpenAi?.function.description.includes('Local Marimo memory only'));

    const routingSection = tools.formatMcpRoutingSection(activeTools, mockMcpManager.getStatuses());
    assert.ok(routingSection.includes('## Tool Routing & Connected MCP Servers'));
    assert.ok(routingSection.includes('`lichen-mcp` (tools: `lichen-mcp__search_notes`, `add_note`):'));
    assert.ok(routingSection.includes('Read and edit Lichen dashboard. Use add_note to write.'));

    const promptWithMcp = await memory.buildSystemPrompt({ mcpSection: routingSection });
    assert.ok(promptWithMcp.includes('## Tool Routing & Connected MCP Servers'));
  });

  it('omits routing section when no MCP tools are active and caps long MCP server instructions', () => {
    const builtinsOnly = tools.getBuiltinTools();
    assert.equal(tools.formatMcpRoutingSection(builtinsOnly, []), '');

    const longInstructions = 'X'.repeat(tools.MAX_MCP_INSTRUCTIONS_CHARS + 120);
    const mockMcpManager = {
      getStatuses: () => [
        {
          id: 'verbose',
          name: 'verbose-server',
          enabled: true,
          requireConfirm: true,
          transport: 'stdio' as const,
          connected: true,
          instructions: longInstructions,
          tools: [
            {
              name: 'ping',
              description: 'Ping.',
              inputSchema: { type: 'object', properties: {} },
              enabled: true,
              requireConfirm: true
            }
          ]
        }
      ],
      callTool: async () => 'pong'
    };

    const activeTools = tools.getActiveTools(mockMcpManager, config.DEFAULT_MCP_CONFIG);
    const section = tools.formatMcpRoutingSection(activeTools, mockMcpManager.getStatuses());
    assert.ok(section.includes('`verbose-server` (tools: `ping`):'));
    assert.ok(section.includes('...'));
    assert.equal(section.includes(longInstructions), false);
  });
});
