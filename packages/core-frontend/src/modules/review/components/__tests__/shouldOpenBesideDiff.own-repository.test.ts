import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { configureSpaces, firstSpaces, spaceFixture } from '../../../../__tests__/space-addresses';
import { kbFileUrl } from '../../../workspace/routing/kb-routes';
import { shouldOpenBesideDiff } from '../ReviewPanel';

/**
 * Old-layout hunt 2: "selecting a changed skill must not switch apps", in a
 * NEW deployment. Two spaces of their own repositories (Knowledge "Field
 * Notes", Skills & Tools "Team Tools"), no `primary`.
 *
 * Tested on the exported rule, as `isPluginItemPath.test.ts` does: the panel's
 * file picker does not open under the component harness (see its comment).
 * Each case also asks the address a file opens at (`kbFileUrl`, what
 * `openFile` navigates to), to show which app opening it lands in.
 */
const KB = 'knowledge-base';
const NOTES = spaceFixture({ id: 'notes', app: 'knowledge', name: 'Field Notes', repositoryKey: 'field-notes', defaultBranch: '~field-notes~main', folder: '' });
const TOOLS = spaceFixture({ id: 'tools', app: 'skills', name: 'Team Tools', repositoryKey: 'team-tools', defaultBranch: '~team-tools~main', folder: '' });

beforeEach(() => configureSpaces([NOTES, TOOLS]));
afterEach(() => configureSpaces(firstSpaces()));

const open = (path: string, branch: string) => shouldOpenBesideDiff({ kind: 'modified', path, kbDirName: KB, branch });

describe('shouldOpenBesideDiff in spaces of their own repositories', () => {
  it('opens a page of a Knowledge space beside the diff, which stays in Knowledge', () => {
    expect(kbFileUrl('~field-notes~main', `${KB}/Clients/Acme.md`)).toMatch(/^\/knowledge\//);
    expect(open(`${KB}/Clients/Acme.md`, '~field-notes~main')).toBe(true);
  });

  // FAULT. A changed skill of "Team Tools", on its default branch: opening it
  // goes to `/skills-and-tools/Team%20Tools/gtm/skills/rfi/SKILL.md`, which
  // switches the shell to Skills & Tools — the review panel, the diff and the
  // session vanish because a row of the list was clicked. The rule answers
  // `true` (open it) because `isPluginItemPath` (ReviewPanel.tsx:46) only
  // knows a skill by a top `Plugins/` folder.
  // Fixed: the rule asks the address the file opens at.
  it('does not open a skill of a Skills & Tools space on its default branch', () => {
    expect(kbFileUrl('~team-tools~main', `${KB}/gtm/skills/rfi/SKILL.md`)).toMatch(/^\/skills-and-tools\//);
    expect(open(`${KB}/gtm/skills/rfi/SKILL.md`, '~team-tools~main')).toBe(false);
  });

  // FAULT, the other way. A Knowledge space with a folder a person called
  // `Plugins`: its page stays in Knowledge, yet the rule answers `false`, so
  // clicking the changed page shows the diff without the page beside it.
  // Fixed, the other way: a folder's name decides nothing.
  it('opens a page under a folder called Plugins in a Knowledge space', () => {
    expect(kbFileUrl('~field-notes~main', `${KB}/Plugins/Vendors/Acme.md`)).toMatch(/^\/knowledge\//);
    expect(open(`${KB}/Plugins/Vendors/Acme.md`, '~field-notes~main')).toBe(true);
  });
});
