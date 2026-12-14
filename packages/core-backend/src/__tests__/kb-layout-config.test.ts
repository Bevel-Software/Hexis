import { describe, test, expect, afterEach } from 'vitest';
import {
  AGENTS_FILE,
  DEFAULT_KB_LAYOUT,
  KNOWLEDGE_BASE_DIR,
  PLUGINS_DIR,
  SKILLS_DIR,
  configureKbLayout,
  currentKbLayout,
  isPlatformFile,
  PLATFORM_FILE_NAMES,
  pluginOfPath,
  renderKbLayoutPlaceholders,
  reservedRootDirNames,
  validateAgentsFileName,
  validateKbLayout,
  validateKbRootName,
  normalizeSkillRoot,
  WORKFLOWS_DIR,
  type KbLayout,
} from '@bevel-software/platform-shared';

/**
 * The KB layout is module state shared by every test in the process, so each
 * test that reconfigures it puts the defaults back — exactly what a deployment
 * that names nothing runs with.
 */
afterEach(() => configureKbLayout({ ...DEFAULT_KB_LAYOUT }));

/** The helpers under the browser's configured layout — the shape these cases were written against. */
const validateGuideName = (name: string, roots: KbLayout = DEFAULT_KB_LAYOUT) => validateAgentsFileName(name, roots);
const platformFile = (path: string) => isPlatformFile(path, currentKbLayout());

describe('KB layout — validation', () => {
  test('accepts the defaults and any three distinct plain folder names', () => {
    expect(validateKbLayout({ ...DEFAULT_KB_LAYOUT })).toBeNull();
    expect(
      validateKbLayout({ knowledgeBaseDir: 'docs', skillsDir: 'skills', pluginsDir: 'plugins' }),
    ).toBeNull();
  });

  test('refuses a root that could escape the repository or hide from the scanners', () => {
    expect(validateKbRootName('')).not.toBeNull();
    expect(validateKbRootName('a/b')).not.toBeNull();
    expect(validateKbRootName('a\\b')).not.toBeNull();
    expect(validateKbRootName('..')).not.toBeNull();
    expect(validateKbRootName('.git')).not.toBeNull();
    expect(validateKbRootName('.hidden')).not.toBeNull();
    expect(validateKbRootName('bad\nname')).not.toBeNull();
    // The same rule every file and folder name passes: reserved Windows
    // names, forbidden characters, trailing dots and spaces.
    expect(validateKbRootName('CON')).not.toBeNull();
    expect(validateKbRootName('a\u007fb')).not.toBeNull();
    expect(validateKbRootName('a:b')).not.toBeNull();
    expect(validateKbRootName('name.')).not.toBeNull();
    expect(validateKbRootName('x'.repeat(300))).not.toBeNull();
    expect(validateKbRootName('Skills')).toBeNull();
    expect(validateKbRootName('My Skills')).toBeNull();
  });

  test('a skill root forgives trailing slashes only — an empty segment inside is malformed', () => {
    expect(normalizeSkillRoot('Skills/Eng/deploy/')).toBe('Skills/Eng/deploy');
    expect(normalizeSkillRoot('Skills/Eng/deploy//')).toBe('Skills/Eng/deploy');
    expect(normalizeSkillRoot('Skills//deploy')).toBeNull();
    expect(normalizeSkillRoot('Skills/./deploy')).toBeNull();
    expect(normalizeSkillRoot('/Skills/deploy')).toBeNull();
  });

  test('refuses a configurable root that takes a fixed reserved name', () => {
    expect(
      validateKbLayout({ knowledgeBaseDir: 'KnowledgeBase', skillsDir: 'data', pluginsDir: 'Plugins' }),
    ).toMatch(/reserved folder name/);
  });

  test('reserves Data, Agents and Workflows, in any letter case, and names them in the refusal', () => {
    for (const name of ['Data', 'agents', 'Workflows', 'WORKFLOWS']) {
      expect(
        validateKbLayout({ knowledgeBaseDir: 'KnowledgeBase', skillsDir: name, pluginsDir: 'Plugins' }),
        name,
      ).toBe(`"${name.toLowerCase()}" is a reserved folder name (Data, Agents, Workflows).`);
    }
    expect(WORKFLOWS_DIR).toBe('Workflows');
    expect([...reservedRootDirNames(DEFAULT_KB_LAYOUT)]).toEqual(
      expect.arrayContaining(['Data', 'Agents', 'Workflows']),
    );
  });

  test('no longer knows Pipelines: not reserved, and free to be a root', () => {
    expect(reservedRootDirNames(DEFAULT_KB_LAYOUT).has('Pipelines')).toBe(false);
    expect(
      validateKbLayout({ knowledgeBaseDir: 'KnowledgeBase', skillsDir: 'Pipelines', pluginsDir: 'Plugins' }),
    ).toBeNull();
  });

  test('renders placeholders without interpreting $-patterns in a folder name', () => {
    expect(
      renderKbLayoutPlaceholders('a {{skillsDir}} b', { knowledgeBaseDir: 'K', skillsDir: 'Sales$&', pluginsDir: 'P' }),
    ).toBe('a Sales$& b');
    expect(renderKbLayoutPlaceholders('no placeholders', DEFAULT_KB_LAYOUT)).toBe('no placeholders');
  });

  test('refuses two roots sharing a name, case-insensitively — one folder on a case-insensitive disk', () => {
    expect(
      validateKbLayout({ knowledgeBaseDir: 'KnowledgeBase', skillsDir: 'skills', pluginsDir: 'Skills' }),
    ).toMatch(/three different names/);
  });
});

describe('KB layout — configuration', () => {
  test('applies the names to the live bindings every consumer reads', () => {
    configureKbLayout({ knowledgeBaseDir: 'docs', skillsDir: 'skills', pluginsDir: 'plugins' });
    expect(KNOWLEDGE_BASE_DIR).toBe('docs');
    expect(SKILLS_DIR).toBe('skills');
    expect(PLUGINS_DIR).toBe('plugins');
    expect(currentKbLayout()).toEqual({
      knowledgeBaseDir: 'docs',
      skillsDir: 'skills',
      pluginsDir: 'plugins',
      agentsFile: 'AGENTS.md',
    });
  });

  test('the derived sets follow the configured names rather than snapshotting the defaults', () => {
    configureKbLayout({ knowledgeBaseDir: 'docs', skillsDir: 'skills', pluginsDir: 'plugins' });
    expect(reservedRootDirNames(currentKbLayout()).has('plugins')).toBe(true);
    expect(reservedRootDirNames(currentKbLayout()).has('Plugins')).toBe(false);
    // Path rules read the configured name too.
    expect(pluginOfPath('plugins/GTM/skills/x/SKILL.md', currentKbLayout())).toBe('GTM');
    expect(pluginOfPath('Plugins/GTM/skills/x/SKILL.md', currentKbLayout())).toBeNull();
  });

  test('throws on an invalid layout and leaves the current one untouched', () => {
    expect(() =>
      configureKbLayout({ knowledgeBaseDir: 'a', skillsDir: 'a', pluginsDir: 'b' }),
    ).toThrow(/three different names/);
    expect(currentKbLayout()).toEqual(DEFAULT_KB_LAYOUT);
  });

  test('trims what it applies', () => {
    configureKbLayout({ knowledgeBaseDir: ' docs ', skillsDir: 'skills', pluginsDir: 'plugins' });
    expect(KNOWLEDGE_BASE_DIR).toBe('docs');
  });
});

/**
 * The agent guide's file name — the fourth thing a deployment may name. The
 * default is what every deployment before this change ran with, so the
 * default-name tests here are the regression net for all of them.
 */
describe('KB layout — the agent guide\'s file name', () => {
  test('defaults to AGENTS.md, and a layout that names no guide is the default layout', () => {
    expect(AGENTS_FILE).toBe('AGENTS.md');
    expect(DEFAULT_KB_LAYOUT.agentsFile).toBe('AGENTS.md');
    // An older server's /api/config body, and a deployment that saved three
    // folder names before the setting existed, both look like this.
    configureKbLayout({ knowledgeBaseDir: 'docs', skillsDir: 'skills', pluginsDir: 'plugins' });
    expect(AGENTS_FILE).toBe('AGENTS.md');
  });

  test('accepts a plain markdown name and applies it to the live binding', () => {
    expect(validateGuideName('HEXIS.md')).toBeNull();
    configureKbLayout({ ...DEFAULT_KB_LAYOUT, agentsFile: 'HEXIS.md' });
    expect(AGENTS_FILE).toBe('HEXIS.md');
    expect(currentKbLayout().agentsFile).toBe('HEXIS.md');
  });

  test('refuses every shape that is not one markdown file name of its own', () => {
    // A folder path: the guide is read from the repository root and nowhere else.
    expect(validateGuideName('guides/HEXIS.md')).toMatch(/single file name/);
    expect(validateGuideName('guides\\HEXIS.md')).toMatch(/single file name/);
    // Not markdown: the per-file access rules apply to `.md` alone.
    expect(validateGuideName('HEXIS.txt')).toMatch(/end in \.md/);
    // Nothing at all.
    expect(validateGuideName('')).toMatch(/required/);
    expect(validateGuideName('   ')).toMatch(/required/);
    // A dot-file every scanner skips — including the one that draws the tree.
    expect(validateGuideName('.hidden.md')).toMatch(/start with a dot/);
    // The guide's own pre-rename name stays legacy content.
    expect(validateGuideName('CLAUDE.md')).toMatch(/pre-rename name/);
    expect(validateGuideName('claude.md')).toMatch(/pre-rename name/);
    // The other platform files: two platform roles on one path.
    expect(validateGuideName('access.md')).toMatch(/platform file name/);
    expect(validateGuideName('.bevelignore')).toMatch(/platform file name/);
    expect(validateGuideName('mcp-description.md')).toMatch(/platform file name/);
    // The rule every path component passes.
    expect(validateGuideName('CON.md')).not.toBeNull();
    expect(validateGuideName('a:b.md')).not.toBeNull();
  });

  test('refuses the name of a root folder, whichever of the two the save names', () => {
    expect(validateGuideName('Plugins.md', { ...DEFAULT_KB_LAYOUT, pluginsDir: 'Plugins.md' }))
      .toMatch(/already the plugins folder/);
    // Case-insensitively, like the folders are to each other: one entry on a
    // case-insensitive disk.
    expect(validateKbLayout({ ...DEFAULT_KB_LAYOUT, skillsDir: 'guide.md', agentsFile: 'GUIDE.md' }))
      .toMatch(/already the skills folder/);
    // And the whole-layout check says which field it is about.
    expect(validateKbLayout({ ...DEFAULT_KB_LAYOUT, agentsFile: 'HEXIS.txt' }))
      .toMatch(/agent guide's file name/);
  });

  test('renders {{agentsFile}} so the written guide names the file it lives in', () => {
    expect(
      renderKbLayoutPlaceholders('see {{agentsFile}}', { ...DEFAULT_KB_LAYOUT, agentsFile: 'HEXIS.md' }),
    ).toBe('see HEXIS.md');
    // A `$`-pattern in the name is a name, not a replacement pattern.
    expect(
      renderKbLayoutPlaceholders('{{agentsFile}}', { ...DEFAULT_KB_LAYOUT, agentsFile: 'A$&.md' }),
    ).toBe('A$&.md');
    expect(renderKbLayoutPlaceholders('see {{agentsFile}}', DEFAULT_KB_LAYOUT)).toBe('see AGENTS.md');
  });

  test('the guide is no platform file under any name: a root AGENTS.md is the organisation\'s own page', () => {
    // The platform's guide is served from code and never written to the
    // repository, so nothing under its name is the platform's to protect.
    // access.md is no platform file either: the platform writes it, and refuses a change of it on its own.
    expect(PLATFORM_FILE_NAMES).toEqual(['.bevelignore']);
    expect(platformFile('.bevelignore')).toBe(true);
    expect(platformFile('Team/.bevelignore')).toBe(true);
    expect(platformFile('access.md')).toBe(false);
    expect(platformFile('AGENTS.md')).toBe(false);
    // Roles and groups are not files: a file of one of their old names is nobody's but its author's.
    expect(platformFile('roles.yaml')).toBe(false);
    expect(platformFile('groups.yaml')).toBe(false);

    // A name a deployment saved for the written guide is a read alias now,
    // not a file, and makes no platform file either.
    configureKbLayout({ ...DEFAULT_KB_LAYOUT, agentsFile: 'HEXIS.md' });
    expect(platformFile('HEXIS.md')).toBe(false);
    expect(platformFile('AGENTS.md')).toBe(false);
  });

});
