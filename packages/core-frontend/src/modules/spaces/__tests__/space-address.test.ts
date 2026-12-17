import { describe, expect, it } from 'vitest';
import {
  addressInSpace,
  addressOfOldLink,
  anyDefaultBranch,
  defaultBranchOfEachRepository,
  idOfOldLink,
  isIdSegment,
  nodeAddressOf,
  parseSpaceAddress,
  parseSpaceHref,
  spaceAddressOf,
  withAddressParam,
  type SpaceAddresses,
} from '../utils/space-address';
import type { ReachableSpace } from '../utils/space-location';

const space = (over: Partial<ReachableSpace>): ReachableSpace =>
  ({
    id: 'id',
    app: 'knowledge',
    name: 'KnowledgeBase',
    description: '',
    source: 'hexis',
    repositoryKey: 'primary',
    defaultBranch: 'main',
    folder: 'KnowledgeBase',
    mirror: null,
    ...over,
  }) as ReachableSpace;

/** The one branch of a space kept in the database. */
const OWN_BRANCH = '~~5f0c1a52-3f0e-4c1b-9b7e-0a1b2c3d4e5f';

const KNOWN: SpaceAddresses = {
  kbDirName: 'knowledge-base',
  spaces: [
    space({ id: 'p1', name: "Ada's Knowledge", kind: 'personal', source: 'database', repositoryKey: null, defaultBranch: OWN_BRANCH, folder: '' }),
    space({ id: 'k1', name: 'KnowledgeBase', folder: 'KnowledgeBase' }),
    space({ id: 's1', app: 'skills', name: 'Skills', folder: 'Skills' }),
    space({ id: 's2', app: 'skills', name: 'Plugins', folder: 'Plugins' }),
    space({ id: 'k2', name: 'Team Handbook', source: 'hexis', repositoryKey: 'team-handbook', defaultBranch: '~team-handbook~main', folder: '' }),
    space({ id: 's3', app: 'skills', name: 'Community', source: 'mirror', repositoryKey: 'community', defaultBranch: '~community~release', folder: 'skills' }),
  ],
};

/** Each row: the branch and workspace path the server takes, and the address a person sees. */
const PLACES: Array<[what: string, branch: string, workspacePath: string, address: string]> = [
  [
    'a file of a space of the first repository',
    'main',
    'knowledge-base/KnowledgeBase/How to get started.md',
    '/knowledge/KnowledgeBase/How%20to%20get%20started.md',
  ],
  ['a file in a folder of that space', 'main', 'knowledge-base/KnowledgeBase/Team/Plan.md', '/knowledge/KnowledgeBase/Team/Plan.md'],
  [
    'a file of a space that is a whole other repository',
    '~team-handbook~main',
    'knowledge-base/access.md',
    '/knowledge/Team%20Handbook/access.md',
  ],
  ['the root of such a space', '~team-handbook~main', 'knowledge-base', '/knowledge/Team%20Handbook'],
  [
    'a file of a space that is a folder of another repository',
    '~community~release',
    'knowledge-base/skills/pdf/SKILL.md',
    '/skills-and-tools/Community/pdf/SKILL.md',
  ],
  ['the root of such a space', '~community~release', 'knowledge-base/skills', '/skills-and-tools/Community'],
  ['a skill of the first repository', 'main', 'knowledge-base/Skills/deploy/SKILL.md', '/skills-and-tools/Skills/deploy/SKILL.md'],
  ['a file of a personal space', OWN_BRANCH, 'knowledge-base/notes/Plan.md', "/knowledge/Ada's%20Knowledge/notes/Plan.md"],
  ['the root of such a space', OWN_BRANCH, 'knowledge-base', "/knowledge/Ada's%20Knowledge"],
  ['a file in a draft of the first repository', 'ali/fix', 'knowledge-base/KnowledgeBase/Plan.md', '/knowledge/KnowledgeBase/Plan.md?draft=ali%2Ffix'],
  [
    'a file in a draft of another repository, said by the name a person knows',
    '~team-handbook~ali/fix',
    'knowledge-base/Welcome.md',
    '/knowledge/Team%20Handbook/Welcome.md?draft=ali%2Ffix',
  ],
];

describe('the address of a file names its space', () => {
  it.each(PLACES)('%s', (_what, branch, workspacePath, address) => {
    expect(spaceAddressOf(branch, workspacePath, KNOWN)).toBe(address);
    const [pathname, search = ''] = address.split('?');
    const read = parseSpaceAddress(pathname!, search ? `?${search}` : '', KNOWN);
    expect(read).toMatchObject({ branch, workspaceRelativePath: workspacePath });
    // And back: the place that was read builds the address it was read from.
    expect(addressInSpace(read!.space, read!.inside, read!.branch)).toBe(address);
  });

  it('reads the path inside the space, empty at its root', () => {
    expect(parseSpaceAddress('/knowledge/KnowledgeBase/Team/Plan.md', '', KNOWN)?.inside).toBe('Team/Plan.md');
    expect(parseSpaceAddress('/knowledge/KnowledgeBase', '', KNOWN)?.inside).toBe('');
    expect(parseSpaceAddress('/knowledge/KnowledgeBase', '', KNOWN)?.workspaceRelativePath).toBe('knowledge-base/KnowledgeBase');
  });

  it('takes the branch with no file as the root of a space that is its whole repository', () => {
    expect(spaceAddressOf('~team-handbook~main', '', KNOWN)).toBe('/knowledge/Team%20Handbook');
    // The first repository has no such space: the branch alone has no address.
    expect(spaceAddressOf('main', '', KNOWN)).toBeNull();
  });

  it('gives no address to a file that is in no space', () => {
    for (const path of ['knowledge-base/roles.yaml', 'knowledge-base/Data/Tickets/1.md', 'knowledge-base', 'notes.txt']) {
      expect(spaceAddressOf('main', path, KNOWN)).toBeNull();
    }
    // A folder of another repository that its space does not cover.
    expect(spaceAddressOf('~community~release', 'knowledge-base/README.md', KNOWN)).toBeNull();
    // With no spaces known, nothing has an address.
    expect(spaceAddressOf('main', 'knowledge-base/KnowledgeBase/x.md', { kbDirName: 'knowledge-base', spaces: [] })).toBeNull();
  });

  it('reads a space name without telling case apart, and builds it as the space spells it', () => {
    const read = parseSpaceAddress('/knowledge/team%20handbook/Welcome.md', '', KNOWN)!;
    expect(read.space.id).toBe('k2');
    expect(addressInSpace(read.space, read.inside, read.branch)).toBe('/knowledge/Team%20Handbook/Welcome.md');
  });

  it('reads no place from an address that is no space of that app', () => {
    for (const pathname of [
      '/knowledge',
      '/knowledge/Gone/x.md',
      // A space of the other app.
      '/knowledge/Skills/deploy/SKILL.md',
      '/skills-and-tools',
      '/skills-and-tools/KnowledgeBase/x.md',
      '/account',
      '/workspace/main/knowledge-base/KnowledgeBase/x.md',
    ]) {
      expect(parseSpaceAddress(pathname, '', KNOWN)).toBeNull();
    }
    expect(parseSpaceAddress('/knowledge/KnowledgeBase/x.md', '', { kbDirName: 'knowledge-base', spaces: [] })).toBeNull();
  });

  it('tells the page of a plugin from a file of the space called Plugins by how it is spelled', () => {
    expect(parseSpaceAddress('/skills-and-tools/plugins/sales', '', KNOWN)).toBeNull();
    expect(parseSpaceAddress('/skills-and-tools/Plugins/sales/mcp.json', '?server=crm', KNOWN)).toMatchObject({
      branch: 'main',
      workspaceRelativePath: 'knowledge-base/Plugins/sales/mcp.json',
    });
  });

  it("keeps one of the app's own pages when a space has taken its exact name", () => {
    const taken = space({ id: 'x', app: 'skills', name: 'plugins', source: 'hexis', repositoryKey: 'plugins-2', defaultBranch: '~plugins-2~main', folder: '' });
    const known: SpaceAddresses = { kbDirName: 'knowledge-base', spaces: [taken] };
    // The page wins: the address is not read as the space, and the space's files have no address.
    expect(parseSpaceAddress('/skills-and-tools/plugins/sales', '', known)).toBeNull();
    expect(spaceAddressOf('~plugins-2~main', 'knowledge-base/a.md', known)).toBeNull();
    expect(nodeAddressOf('~plugins-2~main', 'some-id', null, known)).toBeNull();
  });
});

describe('an address written out in one piece', () => {
  it('is read with its draft, and its fragment comes back beside it', () => {
    const read = parseSpaceHref('/knowledge/Team%20Handbook/Welcome.md?cr=4&draft=ali%2Ffix#goals', KNOWN)!;
    expect(read.hash).toBe('#goals');
    expect(read.location).toMatchObject({ branch: '~team-handbook~ali/fix', workspaceRelativePath: 'knowledge-base/Welcome.md' });
  });

  it('changes one query parameter and keeps the rest of the query and the fragment', () => {
    const address = '/knowledge/KnowledgeBase/Plan.md?fullscreen=1#goals';
    const inDraft = withAddressParam(address, 'draft', 'ali/fix');
    expect(inDraft).toBe('/knowledge/KnowledgeBase/Plan.md?fullscreen=1&draft=ali%2Ffix#goals');
    expect(withAddressParam(inDraft, 'draft', null)).toBe(address);
    expect(withAddressParam('/knowledge/KnowledgeBase?draft=x', 'draft', null)).toBe('/knowledge/KnowledgeBase');
  });
});

describe('the address that opens a page by its id', () => {
  it('stands on the space the link was written in, when it is in the same repository', () => {
    const plugins = KNOWN.spaces.find((s) => s.name === 'Plugins')!;
    expect(nodeAddressOf('main', 'service-terms', plugins, KNOWN)).toBe('/skills-and-tools/Plugins/service-terms');
  });

  it('stands on the first space of the repository otherwise, and says the draft', () => {
    expect(nodeAddressOf('main', 'service-terms', null, KNOWN)).toBe('/knowledge/KnowledgeBase/service-terms');
    // The space given is in another repository than the branch.
    expect(nodeAddressOf('~team-handbook~ali/fix', 'welcome', KNOWN.spaces[0]!, KNOWN)).toBe(
      '/knowledge/Team%20Handbook/welcome?draft=ali%2Ffix',
    );
  });

  it('has none when the repository has no space', () => {
    expect(nodeAddressOf('~elsewhere~main', 'x', null, KNOWN)).toBeNull();
  });

  it('is read back as one segment after the space, in the spelling of an id', () => {
    expect(parseSpaceHref('/knowledge/KnowledgeBase/service-terms#scope', KNOWN)?.location.inside).toBe('service-terms');
    for (const id of ['service-terms', 'a', '9lives', 'plan_2']) expect(isIdSegment(id)).toBe(true);
    // A file name, a capital, a deeper path and the space's root are no id.
    for (const other of ['Plan.md', 'Guides', 'guides/intro', '', '-x']) expect(isIdSegment(other)).toBe(false);
  });
});

describe('the default branch of each repository', () => {
  it('is listed once per repository, and once for a space kept in the database, in the order of the spaces', () => {
    expect(defaultBranchOfEachRepository(KNOWN)).toEqual([OWN_BRANCH, 'main', '~team-handbook~main', '~community~release']);
  });

  it('is a repository\'s when any will do, and a personal space\'s only when there is no other', () => {
    expect(anyDefaultBranch(KNOWN)).toBe('main');
    expect(anyDefaultBranch({ ...KNOWN, spaces: KNOWN.spaces.slice(0, 1) })).toBe(OWN_BRANCH);
  });
});

describe('a link by id from before spaces', () => {
  it('is one segment after the branch, in the spelling of an id', () => {
    expect(idOfOldLink('main/service-terms')).toBe('service-terms');
    expect(idOfOldLink('ali%2Ffix/service-terms')).toBe('service-terms');
  });

  it('is no path, and no branch alone', () => {
    for (const rest of ['', 'main', 'main/knowledge-base/KnowledgeBase', 'main/Plan.md', 'main/KnowledgeBase']) {
      expect(idOfOldLink(rest)).toBeNull();
    }
  });
});

describe('a link from before spaces', () => {
  it('opens the space named after its top folder, with the rest, the query and the fragment', () => {
    expect(addressOfOldLink('main/knowledge-base/KnowledgeBase/How%20to%20get%20started.md', '', '', KNOWN)).toBe(
      '/knowledge/KnowledgeBase/How%20to%20get%20started.md',
    );
    expect(addressOfOldLink('main/knowledge-base/Plugins/sales/mcp.json', '?server=crm', '#authorized', KNOWN)).toBe(
      '/skills-and-tools/Plugins/sales/mcp.json?server=crm#authorized',
    );
    // The folder alone is the space's root.
    expect(addressOfOldLink('main/knowledge-base/Skills', '', '', KNOWN)).toBe('/skills-and-tools/Skills');
  });

  it('finds the space without telling case apart, and leaves the branch it named behind', () => {
    expect(addressOfOldLink('ali%2Ffix/knowledge-base/knowledgebase/Plan.md', '', '#goals', KNOWN)).toBe(
      '/knowledge/KnowledgeBase/Plan.md#goals',
    );
  });

  it('reads no other old form', () => {
    for (const rest of [
      '',
      'main',
      // A node id, as old copied links named a page: read by `idOfOldLink`, not as a path.
      'main/service-terms',
      // No space is called after this top folder.
      'main/knowledge-base/Data/Tickets/1.md',
      'main/knowledge-base/roles.yaml',
      // Another folder than the one that holds the repository.
      'main/elsewhere/KnowledgeBase/x.md',
    ]) {
      expect(addressOfOldLink(rest, '', '', KNOWN)).toBeNull();
    }
  });
});

/**
 * b34846519: an embedded page names the file a relative link leads to by a
 * path from the root of its repository, `<branch>/<kb folder>/<path>`. When
 * the first part names no space, the space that holds the path on that
 * branch's repository opens.
 */
describe('a link from an embedded page (b34846519)', () => {
  const WITH_FOLDERS: SpaceAddresses = {
    ...KNOWN,
    spaces: [
      ...KNOWN.spaces,
      space({ id: 'k3', name: 'Field Guide', repositoryKey: 'guides', defaultBranch: '~guides~main', folder: 'docs/field' }),
      space({ id: 'k4', name: 'Sales Team', folder: 'Teams/Sales' }),
    ],
  };

  it('a space named first, in any case, still wins, as before', () => {
    expect(addressOfOldLink('main/knowledge-base/KNOWLEDGEBASE/Team/Plan.md', '?a=1', '#b', WITH_FOLDERS)).toBe('/knowledge/KnowledgeBase/Team/Plan.md?a=1#b');
  });

  it.each([
    ['a space that is its whole repository', '~team-handbook~main/knowledge-base/access.md', '/knowledge/Team%20Handbook/access.md'],
    ['a deeper file of it, its names encoded', '~team-handbook~main/knowledge-base/My%20Notes/a%20b.md', '/knowledge/Team%20Handbook/My%20Notes/a%20b.md'],
    ['a folder space of another repository', '~guides~main/knowledge-base/docs/field/a/b.md', '/knowledge/Field%20Guide/a/b.md'],
    ['a folder space two levels down in the first repository', 'main/knowledge-base/Teams/Sales/Q1.md', '/knowledge/Sales%20Team/Q1.md'],
  ])('on the default branch, opens %s at the path inside it', (_what, rest, to) => {
    expect(addressOfOldLink(rest, '', '', WITH_FOLDERS)).toBe(to);
    expect(addressOfOldLink(rest, '?fullscreen=1', '#goals', WITH_FOLDERS)).toBe(`${to}?fullscreen=1#goals`);
  });

  it.each([
    ['a branch of no repository', '~nowhere~main/knowledge-base/access.md'],
    ['a path in no space of the repository', '~guides~main/knowledge-base/docs/other.md'],
    ['a path in no space of the first repository', 'main/knowledge-base/Teams/Ops/x.md'],
    ['another folder than the kb folder', '~team-handbook~main/elsewhere/access.md'],
  ])('is nothing for %s', (_what, rest) => {
    expect(addressOfOldLink(rest, '?x=1', '#y', WITH_FOLDERS)).toBeNull();
  });

  it('the id form is still read as an id, not as a path', () => {
    expect(idOfOldLink('~team-handbook~main/service-terms')).toBe('service-terms');
    expect(addressOfOldLink('~team-handbook~main/service-terms', '', '', WITH_FOLDERS)).toBeNull();
  });

  // On a draft of the repository the space's address already carries
  // ?draft=…: the link's own query joins it with '&', never a second '?'.
  it('on a draft, the query is kept as a query of its own', () => {
    const to = addressOfOldLink('~team-handbook~ali%2Ffix/knowledge-base/Guides/a.md', '?x=1', '#y', WITH_FOLDERS)!;
    expect(to.split('?')).toHaveLength(2);
    expect(new URLSearchParams(to.slice(to.indexOf('?'), to.indexOf('#'))).get('x')).toBe('1');
  });
});
