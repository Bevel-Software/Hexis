import { afterEach, describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import type { FileTreeEntry } from '@bevel-software/platform-shared';
import { WorkspaceContext, type WorkspaceContextValue } from '../../workspace';
import { makeWorkspaceFixture } from '../../../__tests__/workspace-fixture';
import { configureSpaces, firstSpaces, spaceFixture } from '../../../__tests__/space-addresses';
import { PluginsTree, SkillsTree } from '../components/SkillsTree';

/**
 * The skills tree draws the default branch of the repository on screen, not
 * the first repository's. Repository A holds the first spaces; repository B
 * has a Skills space of its own (`Playbooks`, its `Skills` folder).
 */

const KB = 'knowledge-base';
const A_MAIN = '~alpha~main';
const B_MAIN = '~beta~trunk';

const file = (rel: string): FileTreeEntry => ({ name: rel.split('/').pop()!, relativePath: rel, type: 'file' });
const dir = (rel: string, children: FileTreeEntry[]): FileTreeEntry => ({
  name: rel.split('/').pop()!,
  relativePath: rel,
  type: 'directory',
  children,
});

const TREE: FileTreeEntry = dir('.', [
  dir(KB, [
    dir(`${KB}/Skills`, [
      dir(`${KB}/Skills/Sales`, [
        dir(`${KB}/Skills/Sales/discovery-call`, [
          file(`${KB}/Skills/Sales/discovery-call/SKILL.md`),
          file(`${KB}/Skills/Sales/discovery-call/checklist.md`),
        ]),
      ]),
    ]),
  ]),
]);

function twoRepositories() {
  return configureSpaces([
    ...firstSpaces(A_MAIN).map((s) => ({ ...s, repositoryKey: 'alpha' })),
    spaceFixture({ id: 'sp-b-skills', app: 'skills', name: 'Playbooks', folder: 'Skills', repositoryKey: 'beta', defaultBranch: B_MAIN }),
  ]);
}

afterEach(() => configureSpaces(firstSpaces()));

function Pathname() {
  const location = useLocation();
  return <div aria-label="pathname">{`${location.pathname}${location.search}`}</div>;
}

function tree(workspaceBranch: string) {
  const workspace: WorkspaceContextValue = makeWorkspaceFixture({ fileTree: TREE, kbDirName: KB, openFilePath: null, workspaceBranch });
  return (
    <WorkspaceContext.Provider value={workspace}>
      <SkillsTree />
      <Pathname />
    </WorkspaceContext.Provider>
  );
}

const row = (name: string) => screen.getByRole('button', { name });

describe("SkillsTree on repository B's default branch", () => {
  it('marks the file on screen at its address in B', () => {
    twoRepositories();
    render(
      <MemoryRouter initialEntries={['/skills-and-tools/Playbooks/Sales/discovery-call/checklist.md']}>{tree(B_MAIN)}</MemoryRouter>,
    );
    expect(row('checklist.md')).toHaveAttribute('aria-current', 'true');
    expect(row('SKILL.md')).toHaveAttribute('aria-current', 'false');
  });

  it("does not mark the same path read in A's space", () => {
    twoRepositories();
    render(<MemoryRouter initialEntries={['/skills-and-tools/Skills/Sales/discovery-call/checklist.md']}>{tree(B_MAIN)}</MemoryRouter>);
    expect(screen.queryByRole('button', { name: 'checklist.md' })).not.toBeInTheDocument();
  });

  it("opens a row at B's address, with no draft", () => {
    twoRepositories();
    render(<MemoryRouter initialEntries={['/skills-and-tools']}>{tree(B_MAIN)}</MemoryRouter>);
    fireEvent.click(row('Sales'));
    fireEvent.click(row('discovery-call'));
    fireEvent.click(row('SKILL.md'));
    expect(screen.getByLabelText('pathname')).toHaveTextContent(/^\/skills-and-tools\/Playbooks\/Sales\/discovery-call\/SKILL\.md$/);
  });

  it("opens a row at B's address after the workspace moved from A to B", () => {
    twoRepositories();
    const { rerender } = render(<MemoryRouter initialEntries={['/skills-and-tools']}>{tree(A_MAIN)}</MemoryRouter>);
    rerender(<MemoryRouter initialEntries={['/skills-and-tools']}>{tree(B_MAIN)}</MemoryRouter>);
    fireEvent.click(row('Sales'));
    fireEvent.click(row('discovery-call'));
    fireEvent.click(row('SKILL.md'));
    expect(screen.getByLabelText('pathname')).toHaveTextContent(/^\/skills-and-tools\/Playbooks\/Sales\/discovery-call\/SKILL\.md$/);
  });
});

describe('the tree of a folder some levels deep', () => {
  function plugins(dir: string) {
    const workspace = makeWorkspaceFixture({ fileTree: TREE, kbDirName: KB, openFilePath: null, workspaceBranch: B_MAIN });
    twoRepositories();
    return render(
      <MemoryRouter initialEntries={['/skills-and-tools']}>
        <WorkspaceContext.Provider value={workspace}>
          <PluginsTree dir={dir} />
        </WorkspaceContext.Provider>
      </MemoryRouter>,
    );
  }

  it('finds the folder by its path', () => {
    plugins('Skills/Sales');
    expect(row('Sales')).toHaveAttribute('aria-expanded', 'true');
    expect(row('discovery-call')).toBeInTheDocument();
  });

  it('draws an absent one empty, under its last segment', () => {
    plugins('Skills/Marketing/Deep');
    expect(row('Deep')).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('Empty')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Skills/Marketing/Deep' })).toBeNull();
  });

  it("is the checkout root for '' ", () => {
    plugins('');
    expect(row('Skills')).toBeInTheDocument();
  });
});
