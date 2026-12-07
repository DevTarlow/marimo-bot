import fs from 'node:fs/promises';
import path from 'node:path';
import { SKILLS_DIR } from './config.js';

export const MAX_SKILL_BODY_CHARS = 8000;
export const MAX_SKILL_DESCRIPTION_CHARS = 200;

export interface SkillMetadata {
  name: string;
  description: string;
  dirName: string;
  filePath: string;
}

export interface ParsedSkill extends SkillMetadata {
  body: string;
  truncated?: boolean;
}

function unquoteYamlValue(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function isSafeSkillSegment(segment: string): boolean {
  const trimmed = segment.trim();
  if (!trimmed || trimmed === '.' || trimmed === '..') return false;
  if (trimmed.includes('/') || trimmed.includes('\\') || trimmed.includes('\0')) return false;
  return !trimmed.includes('..');
}

async function resolveContainedSkillPath(dirName: string): Promise<string | null> {
  if (!isSafeSkillSegment(dirName)) {
    return null;
  }

  let realSkillsDir: string;
  try {
    realSkillsDir = await fs.realpath(SKILLS_DIR);
  } catch {
    return null;
  }

  const candidateDir = path.join(SKILLS_DIR, dirName);
  const candidateFile = path.join(candidateDir, 'SKILL.md');

  try {
    const [dirStat, fileStat, realDir, realFile] = await Promise.all([
      fs.lstat(candidateDir),
      fs.lstat(candidateFile),
      fs.realpath(candidateDir),
      fs.realpath(candidateFile)
    ]);

    if (dirStat.isSymbolicLink() || fileStat.isSymbolicLink()) {
      return null;
    }

    const prefix = realSkillsDir.endsWith(path.sep) ? realSkillsDir : `${realSkillsDir}${path.sep}`;
    if (!realDir.startsWith(prefix) || !realFile.startsWith(prefix)) {
      return null;
    }

    return realFile;
  } catch {
    return null;
  }
}

export function capSkillBody(body: string, maxChars = MAX_SKILL_BODY_CHARS): {
  body: string;
  truncated: boolean;
} {
  if (body.length <= maxChars) {
    return { body, truncated: false };
  }
  return {
    body: `${body.slice(0, maxChars).trimEnd()}\n\n[Truncated: skill body exceeded ${maxChars} character limit.]`,
    truncated: true
  };
}

export function parseSkillMarkdown(
  rawContent: string,
  fallbackName: string
): { name: string; description: string; body: string } | null {
  const normalized = rawContent.replace(/\r\n/g, '\n');
  if (!normalized.startsWith('---\n')) {
    return null;
  }

  const endIdx = normalized.indexOf('\n---', 4);
  if (endIdx === -1) {
    return null;
  }

  const afterClose = normalized.slice(endIdx + 4);
  if (afterClose.length > 0 && !afterClose.startsWith('\n')) {
    return null;
  }

  const frontmatter = normalized.slice(4, endIdx);
  const body = afterClose.replace(/^\n+/, '').trim();

  let name = '';
  let description = '';

  const lines = frontmatter.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const match = line.match(/^([a-zA-Z0-9_-]+)\s*:\s*(.*)$/);
    if (!match) continue;

    const key = match[1].toLowerCase();
    const rawVal = match[2].trim();

    if (rawVal === '|' || rawVal === '>') {
      const blockLines: string[] = [];
      while (i + 1 < lines.length && /^[ \t]+/.test(lines[i + 1])) {
        i += 1;
        blockLines.push(lines[i].trim());
      }
      const joined = blockLines.join(' ').trim();
      if (key === 'name' && !name) name = joined;
      if (key === 'description' && !description) description = joined;
      continue;
    }

    const val = unquoteYamlValue(rawVal);
    if (key === 'name' && !name) name = val;
    if (key === 'description' && !description) description = val;
  }

  const resolvedName = name || fallbackName.trim();
  if (!resolvedName || !description) {
    return null;
  }

  return {
    name: resolvedName,
    description,
    body
  };
}

export async function listSkills(): Promise<SkillMetadata[]> {
  let entries: import('node:fs').Dirent[];
  try {
    entries = await fs.readdir(SKILLS_DIR, { withFileTypes: true });
  } catch {
    return [];
  }

  const skills: SkillMetadata[] = [];
  const sortedDirs = entries
    .filter((entry) => entry.isDirectory() && !entry.isSymbolicLink())
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));

  for (const dirName of sortedDirs) {
    const skillPath = await resolveContainedSkillPath(dirName);
    if (!skillPath) continue;

    try {
      const raw = await fs.readFile(skillPath, 'utf8');
      const parsed = parseSkillMarkdown(raw, dirName);
      if (parsed) {
        skills.push({
          name: parsed.name,
          description: parsed.description,
          dirName,
          filePath: `skills/${dirName}/SKILL.md`
        });
      }
    } catch {
      // ignore missing or unreadable SKILL.md
    }
  }

  return skills;
}

export async function loadSkillByName(name: string): Promise<ParsedSkill | null> {
  const trimmed = name.trim();
  if (!trimmed || /[/\\]|\.\./.test(trimmed) || trimmed.includes('\0')) {
    return null;
  }

  const needle = trimmed.toLowerCase();
  const skills = await listSkills();
  const match = skills.find(
    (s) => s.name.toLowerCase() === needle || s.dirName.toLowerCase() === needle
  );
  if (!match) return null;

  const containedPath = await resolveContainedSkillPath(match.dirName);
  if (!containedPath) return null;

  const raw = await fs.readFile(containedPath, 'utf8');
  const parsed = parseSkillMarkdown(raw, match.dirName);
  if (!parsed) return null;

  const capped = capSkillBody(parsed.body);
  return {
    ...match,
    body: capped.body,
    truncated: capped.truncated
  };
}

export function formatSkillCatalog(skills: SkillMetadata[]): string {
  if (skills.length === 0) return '';
  const lines = skills.map((s) => {
    const desc =
      s.description.length > MAX_SKILL_DESCRIPTION_CHARS
        ? `${s.description.slice(0, MAX_SKILL_DESCRIPTION_CHARS - 3).trimEnd()}...`
        : s.description;
    return `- ${s.name}: ${desc}`;
  });
  return [
    '## Skills (on demand)',
    'Call `load_skill` with a skill name only when the task matches:',
    ...lines
  ].join('\n');
}
