import { describe, it, expect } from 'vitest';
import {
  parseYamlSubset,
  parseOwnAccessEntries,
  parseAccessEntry,
  mergeGroupsIntoRoles,
  roleNameProblem,
  rolesIndexOf,
} from '../access-grammar.js';
import { groupMemberProblem, groupNameProblem, unsafeNameReason } from '../group-names.js';

describe('principal spellings — a bare name is the role, group/<Name> the group', () => {
  it('parses group/<Name> into the canonical group token, spacing normalised', () => {
    const r = parseAccessEntry('group/ Product  Team');
    expect(r).toEqual({ ok: true, entry: { kind: 'role', role: 'group/product team', displayRole: 'group/ Product  Team', deny: false } });
    const d = parseAccessEntry('deny group/Admin');
    expect(d.ok && d.entry.kind === 'role' && d.entry.role).toBe('group/admin');
    expect(parseAccessEntry('group/').ok).toBe(false);
  });

  it('reserves the group/ prefix for roles and groups alike', () => {
    expect(roleNameProblem('group/Ops')).toMatch(/cannot start with 'group\/'/);
    expect(roleNameProblem('role/Ops')).toMatch(/cannot start with 'role\/'/);
    expect(unsafeNameReason('group/Ops')).toMatch(/group\//);
    expect(groupNameProblem('role/Ops')).toMatch(/role\//);
  });

  it('a role is named by a name that is not empty and not a built-in word; a group by one that is also safe to write', () => {
    expect(roleNameProblem('Usage Manager')).toBeNull();
    expect(roleNameProblem('  ')).toBe('a role needs a name');
    expect(roleNameProblem('Everyone')).toMatch(/special meaning/);
    expect(groupNameProblem('GTM Team')).toBeNull();
    expect(groupNameProblem('everyone')).toMatch(/reserved name/);
    for (const unsafe of ['', 'Bad<Name>', '-lead', 'a: b', 'Dev #ops', 'two\nlines']) expect(groupNameProblem(unsafe), unsafe).not.toBeNull();
  });

  it('a group member is a person\'s address, never the token a role names a group with', () => {
    expect(groupMemberProblem(' Lee@X.io ')).toBeNull();
    expect(groupMemberProblem('not-an-address')).toBe('is not an email address');
    expect(groupMemberProblem('group:lee@x.io')).toMatch(/groups cannot contain other groups/);
  });

  it('the index of roles is forgiving: an entry that is no address, or a second role of one name, is left out', () => {
    const index = rolesIndexOf([
      { displayName: 'Admin', emails: [' Admin@X.io ', 'not-an-address'], groupRefs: ['ops'] },
      { displayName: 'admin', emails: ['second@x.io'], groupRefs: [] },
    ]);
    expect([...index.byCanonical.get('admin')!.emails]).toEqual(['admin@x.io']);
    expect(index.byEmail.has('second@x.io')).toBe(false);
  });

  it('merging keeps the bare key for the role and registers group/ for every group', () => {
    const index = rolesIndexOf([{ displayName: 'Admin', emails: ['admin@x.io'], groupRefs: [] }]);
    const groups = new Map([
      ['admin', { displayName: 'Admin', emails: new Set(['mallory@x.io']) }],
      ['sales', { displayName: 'Sales', emails: new Set(['sam@x.io']) }],
    ]);
    const warnings = mergeGroupsIntoRoles(index, groups);
    const idx = index.byCanonical;
    expect(idx.get('admin')?.kind).toBe('role');
    expect(idx.get('role/admin')).toBe(idx.get('admin'));
    expect(idx.get('group/admin')?.kind).toBe('group');
    expect(idx.get('sales')?.kind).toBe('group');
    expect(idx.get('group/sales')).toBe(idx.get('sales'));
    // The group's member holds only the group's keys, never the role's.
    expect([...(index.byEmail.get('mallory@x.io') ?? [])]).toEqual(['group/admin']);
    expect(warnings.join(' ')).toMatch(/group\/admin/);
  });

  it('merging gives a role to the members of the group it is assigned to, and says when that group is not there', () => {
    const index = rolesIndexOf([{ displayName: 'Leads', emails: ['lee@x.io'], groupRefs: ['ops', 'ghosts'] }]);
    const warnings = mergeGroupsIntoRoles(index, new Map([['ops', { displayName: 'Ops', emails: new Set(['dana@x.io']) }]]));
    expect([...index.byCanonical.get('leads')!.emails].sort()).toEqual(['dana@x.io', 'lee@x.io']);
    expect([...(index.byEmail.get('dana@x.io') ?? [])].sort()).toEqual(['group/ops', 'leads', 'ops', 'role/leads']);
    expect(warnings).toEqual(["role 'Leads' is assigned to a group 'ghosts' that does not exist. The assignment is ignored."]);
  });
});

describe('parseYamlSubset — inline empty collections', () => {
  it('reads `key: []` as an empty list, not the scalar "[]"', () => {
    const res = parseYamlSubset('owner: []');
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.value).toEqual({ owner: [] });
  });

  it('reads `key: {}` as an empty mapping, not the scalar "{}"', () => {
    const res = parseYamlSubset('groups: {}');
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.value).toEqual({ groups: {} });
  });
});

describe("the reserved 'plugin/' prefix — no role or group may pose as a plugin principal", () => {
  it('is no name for a group', () => {
    expect(groupNameProblem('plugin/GTM/read')).toMatch(/reserved 'plugin\/'/);
  });

  it('is no name for a role', () => {
    expect(roleNameProblem('plugin/GTM/read')).toMatch(/cannot start with 'plugin\/'/);
  });
});

describe('the access verbs of a whole-document configuration file', () => {
  it('reads the verbs, ignoring the other keys', () => {
    // The point of per-file access on these: they are configuration rather than
    // graph nodes, but they are exactly the files whose edits grant capability.
    // The verbs are ordinary keys beside the rest of the definition, exactly as
    // a `.tool` carries them beside `id:` and `tools:`.
    const pipeline = [
      '---',
      'name: Coding Delivery',
      'owner: Razvan <razvan@bevel.software>',
      'read:',
      '  - coding-agent <coding-agent@bevel.software>',
      'do:',
      '  - name: Coding',
      '---',
    ].join('\n');
    const entries = parseOwnAccessEntries(pipeline);
    expect(entries).not.toBeNull();
    expect(entries!.owner).toEqual([
      { kind: 'user', email: 'razvan@bevel.software', displayName: 'Razvan', deny: false },
    ]);
    expect(entries!.read).toEqual([
      { kind: 'user', email: 'coding-agent@bevel.software', displayName: 'coding-agent', deny: false },
    ]);
    expect(entries!.write).toEqual([]);
  });
});

describe('parseOwnAccessEntries — whole-document YAML the subset parser cannot read', () => {
  // A `.tool` / `.workflow` / `.agent` is one `---` fenced YAML document, and
  // real ones use folded and literal scalars and nested maps. The subset
  // parser stops at the first such line; the verbs must still be read.
  const doc = [
    '---',
    'apiVersion: bevel.software/v1',
    'kind: Agent',
    'id: delivery_coder',
    'description: >-',
    '  Writes and verifies the code for one delivery ticket. Runs the agent steps',
    '  of a coding pipeline.',
    'systemPrompt:',
    '  extend: |',
    '    You are executing exactly ONE step of a pipeline.',
    '    When your verdict is recorded, stop.',
    'env:',
    '  - { name: STAGING_URL, from: params, param: stagingUrl }',
    'owner: razvan.radulescu <razvan@bevel.software>',
    'read: coding-agent <coding-agent@bevel.software>',
    'write: Developer',
    '---',
    '',
    '# notes after the fence',
    '',
  ].join('\n');

  it('reads the verbs out of a document with folded and literal scalars', () => {
    const own = parseOwnAccessEntries(doc);
    expect(own).not.toBeNull();
    expect(own!.owner).toMatchObject([{ kind: 'user', email: 'razvan@bevel.software', deny: false }]);
    expect(own!.read).toMatchObject([{ kind: 'user', email: 'coding-agent@bevel.software', deny: false }]);
    expect(own!.write).toMatchObject([{ kind: 'role', role: 'developer', deny: false }]);
  });

  it('still answers null for a document that declares no verb, and for broken YAML', () => {
    expect(parseOwnAccessEntries('---\ndescription: >-\n  folded\n  text\n---\n')).toBeNull();
    // Broken for BOTH parsers: the folded scalar stops the subset one, the
    // unclosed flow sequence the full one.
    expect(parseOwnAccessEntries('---\ndescription: >-\n  folded\nread: [unclosed\n---\n')).toBeNull();
  });

  it('does not change what the subset parser already read', () => {
    // A node's frontmatter: the historical path, byte for byte.
    const node = '---\nnodeType: "[Project](../NodeTypes/Project.md)"\nid: project-x\nowner: Someone <s@x.io>\n---\n# Name\n';
    expect(parseOwnAccessEntries(node)!.owner).toMatchObject([{ kind: 'user', email: 's@x.io' }]);
  });
});

describe('parseOwnAccessEntries — quoted and flow-sequence verb values', () => {
  // The subset parser SUCCEEDS on these and hands the brackets or quotes to
  // the entry parser as text, so before the fallback they were dropped — or a
  // quoted role kept its quotes as part of its name. They are real YAML and
  // must resolve to the grants they spell.
  it('reads a flow sequence', () => {
    const own = parseOwnAccessEntries('---\nread: [coding-agent <coding-agent@bevel.software>, Developer]\n---\n');
    expect(own!.read).toMatchObject([
      { kind: 'user', email: 'coding-agent@bevel.software' },
      { kind: 'role', role: 'developer' },
    ]);
  });

  it('reads quoted scalars, inline and in a block list', () => {
    expect(parseOwnAccessEntries('---\nread: "coding-agent <coding-agent@bevel.software>"\n---\n')!.read).toMatchObject([
      { kind: 'user', email: 'coding-agent@bevel.software' },
    ]);
    expect(parseOwnAccessEntries("---\nwrite: 'Developer'\n---\n")!.write).toMatchObject([{ kind: 'role', role: 'developer' }]);
    expect(parseOwnAccessEntries('---\nowner:\n  - "Someone <s@x.io>"\n---\n')!.owner).toMatchObject([
      { kind: 'user', email: 's@x.io' },
    ]);
  });

  it('keeps the plain entries beside a quoted one exactly as the subset parser read them', () => {
    // One quoted value sends the whole document to the full parser, which
    // TYPES scalars: `true` and `42` would come back as a boolean and a number
    // and never reach the entry grammar. They must resolve exactly as they do
    // on the subset path — as the (odd, but legal) role names they spell.
    const viaFull = parseOwnAccessEntries(
      ['---', 'read: "coding-agent <coding-agent@bevel.software>"', 'write: true', 'owner:', '  - 42', '  - 0x10', '  - 1e3', '---', ''].join('\n'),
    );
    const viaSubset = parseOwnAccessEntries(['---', 'write: true', 'owner:', '  - 42', '  - 0x10', '  - 1e3', '---', ''].join('\n'));
    expect(viaFull!.write).toEqual(viaSubset!.write);
    expect(viaFull!.owner).toEqual(viaSubset!.owner);
    expect(viaFull!.write).toMatchObject([{ kind: 'role', role: 'true' }]);
    // Source spelling, not the number it parses to: `0x10` stays `0x10`.
    expect(viaFull!.owner.map((e) => (e as { role: string }).role)).toEqual(['42', '0x10', '1e3']);
  });

  it('leaves the plain forms on the subset path', () => {
    // An empty flow collection and bare scalars are the subset parser\'s own
    // grammar; nothing about them asks for the full parser.
    expect(parseOwnAccessEntries('---\nread: []\nwrite: Developer\n---\n')).toMatchObject({
      read: [],
      write: [{ kind: 'role', role: 'developer' }],
    });
  });
});
