import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, within, act } from '@testing-library/react';
import { MemoryRouter, useLocation, useNavigate, useNavigationType } from 'react-router-dom';
import type { FileTreeEntry } from '@bevel-software/platform-shared';
import { WorkspaceContext, type WorkspaceContextValue } from '../../workspace';
import { makeWorkspaceFixture } from '../../../__tests__/workspace-fixture';
import { PluginsTree, SkillsTree, type RootRow } from '../components/SkillsTree';
import { LibraryContext } from '../state/library-context';
import type { LibraryContextValue } from '../state/library-data';

/**
 * The Skills section of the Library nav: the shared root as Knowledge's tree
 * rows, the root itself a collapsible folder row like Knowledge and Data in
 * the explorer, with the two things that differ from Knowledge — where a
 * click goes (the skill page, on the default branch) and which row is
 * current (the file the URL names).
 */

const KB = 'knowledge-base';

const file = (rel: string): FileTreeEntry => ({ name: rel.split('/').pop()!, relativePath: rel, type: 'file' });
const dir = (rel: string, children: FileTreeEntry[]): FileTreeEntry => ({
  name: rel.split('/').pop()!,
  relativePath: rel,
  type: 'directory',
  children,
});

const TREE: FileTreeEntry = dir('.', [
  dir(KB, [
    dir(`${KB}/KnowledgeBase`, [file(`${KB}/KnowledgeBase/Handbook.md`)]),
    dir(`${KB}/Skills`, [
      dir(`${KB}/Skills/Engineering`, [
        dir(`${KB}/Skills/Engineering/deploy`, [file(`${KB}/Skills/Engineering/deploy/SKILL.md`)]),
      ]),
      dir(`${KB}/Skills/Sales`, [
        dir(`${KB}/Skills/Sales/discovery-call`, [
          file(`${KB}/Skills/Sales/discovery-call/SKILL.md`),
          file(`${KB}/Skills/Sales/discovery-call/checklist.md`),
        ]),
      ]),
    ]),
  ]),
]);

function LocationProbe() {
  const location = useLocation();
  const navigationType = useNavigationType();
  return (
    <>
      <div aria-label="pathname">{location.pathname}</div>
      <div aria-label="navigation type">{navigationType}</div>
    </>
  );
}

function renderTree(url: string, over: Partial<WorkspaceContextValue> = {}) {
  const workspace = makeWorkspaceFixture({ fileTree: TREE, kbDirName: KB, ...over });
  const view = render(
    <MemoryRouter initialEntries={[url]}>
      <WorkspaceContext.Provider value={workspace}>
        <SkillsTree />
        <LocationProbe />
      </WorkspaceContext.Provider>
    </MemoryRouter>,
  );
  return { workspace, ...view };
}

const row = (name: string) => screen.getByRole('button', { name });

describe('SkillsTree', () => {
  it('draws the root as a folder row, open with its scopes collapsed under it', () => {
    renderTree('/skills-and-tools');
    expect(row('Skills')).toHaveAttribute('aria-expanded', 'true');
    // The scopes sit under the root, collapsed until opened.
    expect(row('Engineering')).toBeInTheDocument();
    expect(row('Sales')).toBeInTheDocument();
    expect(screen.queryByText('deploy')).not.toBeInTheDocument();
    expect(screen.queryByText('discovery-call')).not.toBeInTheDocument();
  });

  it('collapses and reopens like any folder — Knowledge and Data get the same row', () => {
    renderTree('/skills-and-tools');
    fireEvent.click(row('Skills'));
    expect(row('Skills')).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('button', { name: 'Engineering' })).not.toBeInTheDocument();
    fireEvent.click(row('Skills'));
    expect(row('Engineering')).toBeInTheDocument();
  });

  it('reveals and marks the file the URL names — the Library never sets an open tab', () => {
    renderTree('/skills-and-tools/Skills/Sales/discovery-call/checklist.md', {
      openFilePath: null,
    });
    expect(row('checklist.md')).toHaveAttribute('aria-current', 'true');
    expect(row('SKILL.md')).toHaveAttribute('aria-current', 'false');
    // The other scope stays shut: only the named file's folders open.
    expect(screen.queryByText('deploy')).not.toBeInTheDocument();
  });

  it('opens a clicked file on its skill page, on the default branch, whatever is checked out', () => {
    renderTree('/skills-and-tools');
    fireEvent.click(row('Sales'));
    fireEvent.click(row('discovery-call'));
    fireEvent.click(row('SKILL.md'));
    expect(screen.getByLabelText('pathname')).toHaveTextContent('/skills-and-tools/Skills/Sales/discovery-call/SKILL.md');
  });

  it('marks no row for the same file in a draft: the tree draws the default branch', () => {
    renderTree('/skills-and-tools/Skills/Sales/discovery-call/checklist.md?draft=ali%2Ffix', { openFilePath: null });
    expect(screen.queryByRole('button', { name: 'checklist.md' })).not.toBeInTheDocument();
  });

  it('draws the Skills folder even when the knowledge base has none yet, and creates it on first use', () => {
    const noSkills = dir('.', [dir(KB, [dir(`${KB}/KnowledgeBase`, [])])]);
    const createDirectory = vi.fn().mockResolvedValue(undefined);
    const dispatchUpload = vi.fn().mockResolvedValue(undefined);
    renderTree('/skills-and-tools', { fileTree: noSkills, createDirectory, dispatchUpload });
    // The row is there, empty: nothing beneath it but the muted "Empty" row
    // the open folder shows — a folder, caret and all, not a file.
    const skills = row('Skills');
    expect(skills).toBeInTheDocument();
    expect(skills).toHaveAttribute('aria-expanded', 'true');
    expect(skills.querySelectorAll('svg')).toHaveLength(1);
    expect(screen.getByText('Empty')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Engineering' })).not.toBeInTheDocument();
    // What writes is offered; what would read a folder that is not there is not.
    fireEvent.contextMenu(skills);
    const menu = screen.getByRole('menu', { name: 'Actions for Skills' });
    expect(within(menu).getByRole('menuitem', { name: /New folder/ })).toBeInTheDocument();
    expect(within(menu).queryByRole('menuitem', { name: /Download/ })).not.toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });

    // A new scope goes to the folder's future path — the write creates it.
    fireEvent.click(screen.getByRole('button', { name: 'New folder in Skills' }));
    const input = screen.getByPlaceholderText('folder name');
    fireEvent.change(input, { target: { value: 'Marketing' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(createDirectory).toHaveBeenCalledWith(`${KB}/Skills/Marketing`);

    // So does a drop — stamped with the tree that took it, so the upload's
    // banners appear here and not in the Plugins tree below.
    const dropped = new File(['x'], 'SKILL.md');
    fireEvent.drop(skills, { dataTransfer: { getData: () => '', items: undefined, files: [dropped] } });
    expect(dispatchUpload).toHaveBeenCalledWith(
      { kind: 'files', files: [dropped] },
      `${KB}/Skills`,
      'library:Skills',
    );
  });

  it('renders nothing while the tree has not loaded', () => {
    renderTree('/skills-and-tools', { fileTree: null });
    expect(screen.queryByText('Skills')).not.toBeInTheDocument();
  });

  it('takes a drop on the root row, uploading into Skills/', () => {
    const dispatchUpload = vi.fn().mockResolvedValue(undefined);
    renderTree('/skills-and-tools', { dispatchUpload });
    const dropped = new File(['x'], 'notes.md');
    fireEvent.drop(row('Skills'), {
      dataTransfer: { getData: () => '', items: undefined, files: [dropped] },
    });
    expect(dispatchUpload).toHaveBeenCalledWith(
      { kind: 'files', files: [dropped] },
      `${KB}/Skills`,
      'library:Skills',
    );
  });

  it('cannot be dragged away — a reserved root stays where the platform put it', () => {
    renderTree('/skills-and-tools');
    expect(row('Skills').closest('[draggable]')).toHaveAttribute('draggable', 'false');
    expect(row('Engineering').closest('[draggable]')).toHaveAttribute('draggable', 'true');
  });

  it("opens the folder's menu on the root row, minus what a reserved root must not do", () => {
    renderTree('/skills-and-tools');
    fireEvent.contextMenu(row('Skills'));
    const menu = screen.getByRole('menu', { name: 'Actions for Skills' });
    expect(within(menu).getByRole('menuitem', { name: /New folder/ })).toBeInTheDocument();
    expect(within(menu).getByRole('menuitem', { name: /Manage access/ })).toBeInTheDocument();
    expect(within(menu).queryByRole('menuitem', { name: /Rename/ })).not.toBeInTheDocument();
    expect(within(menu).queryByRole('menuitem', { name: /Delete/ })).not.toBeInTheDocument();
    expect(within(menu).queryByRole('menuitem', { name: /Pin/ })).not.toBeInTheDocument();
  });

  it('hands focus back to the root row when its menu closes on Escape', () => {
    renderTree('/skills-and-tools');
    fireEvent.contextMenu(row('Skills'));
    screen.getByRole('menu', { name: 'Actions for Skills' });
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('menu', { name: 'Actions for Skills' })).not.toBeInTheDocument();
    expect(document.activeElement).toBe(row('Skills'));
  });

  it('keeps a right-click anywhere in the section from reaching the nav behind it', () => {
    const onNav = vi.fn();
    const workspace = makeWorkspaceFixture({ fileTree: TREE, kbDirName: KB });
    render(
      <MemoryRouter initialEntries={['/skills-and-tools']}>
        <WorkspaceContext.Provider value={workspace}>
          <div onContextMenu={onNav}>
            <SkillsTree />
          </div>
        </WorkspaceContext.Provider>
      </MemoryRouter>,
    );
    fireEvent.contextMenu(row('Skills'));
    fireEvent.contextMenu(screen.getByTestId('skills-tree'));
    expect(onNav).not.toHaveBeenCalled();
  });

  it("the root row's New folder button creates a scope directly under the root", () => {
    const createDirectory = vi.fn().mockResolvedValue(undefined);
    renderTree('/skills-and-tools', { createDirectory });
    fireEvent.click(screen.getByRole('button', { name: 'New folder in Skills' }));
    const input = screen.getByPlaceholderText('folder name');
    fireEvent.change(input, { target: { value: 'Marketing' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(createDirectory).toHaveBeenCalledWith(`${KB}/Skills/Marketing`);
  });
});

/**
 * The same tree, holding the OTHER root: `Plugins/` exactly as it is on disk,
 * manifests and all. One component, one set of rows; what differs is the
 * folder it is handed.
 */
describe('PluginsTree', () => {
  const PLUGINS: FileTreeEntry = dir('.', [
    dir(KB, [
      dir(`${KB}/Plugins`, [
        dir(`${KB}/Plugins/GTM`, [
          file(`${KB}/Plugins/GTM/plugin.json`),
          file(`${KB}/Plugins/GTM/mcp.json`),
          dir(`${KB}/Plugins/GTM/skills`, [
            dir(`${KB}/Plugins/GTM/skills/outreach`, [file(`${KB}/Plugins/GTM/skills/outreach/SKILL.md`)]),
          ]),
        ]),
        dir(`${KB}/Plugins/personal-u1`, [file(`${KB}/Plugins/personal-u1/plugin.json`)]),
      ]),
    ]),
  ]);

  function renderPlugins(
    url: string,
    over: Partial<WorkspaceContextValue> = {},
    onCreatePlugin?: (parent: string) => void,
    isGroupingFolder?: (rel: string) => boolean,
    /** Drawn as a space: the root row under the space's name. */
    spaceRow?: RootRow,
  ) {
    const workspace = makeWorkspaceFixture({ fileTree: PLUGINS, kbDirName: KB, ...over });
    return render(
      <MemoryRouter initialEntries={[url]}>
        <WorkspaceContext.Provider value={workspace}>
          <PluginsTree onCreatePlugin={onCreatePlugin} isGroupingFolder={isGroupingFolder} row={spaceRow} />
          <LocationProbe />
        </WorkspaceContext.Provider>
      </MemoryRouter>,
    );
  }

  it('draws the Plugins root as a reserved folder row, its plugins collapsed under it', () => {
    renderPlugins('/skills-and-tools');
    expect(screen.getByTestId('plugins-tree')).toBeInTheDocument();
    expect(row('Plugins')).toHaveAttribute('aria-expanded', 'true');
    expect(row('Plugins').closest('[draggable]')).toHaveAttribute('draggable', 'false');
    expect(row('GTM')).toBeInTheDocument();
    expect(row('personal-u1')).toBeInTheDocument();
    expect(screen.queryByText('Plugin settings')).not.toBeInTheDocument();
  });

  it("opens a plugin's files at their canonical default-branch URL — the item route decides the page", () => {
    renderPlugins('/skills-and-tools');
    fireEvent.click(row('GTM'));
    fireEvent.click(row('Plugin settings'));
    expect(screen.getByLabelText('pathname')).toHaveTextContent('/skills-and-tools/Plugins/GTM/plugin.json');
  });

  it("names a plugin's plugin.json Plugin settings, with the real name on hover", () => {
    renderPlugins('/skills-and-tools');
    fireEvent.click(row('GTM'));
    expect(row('Plugin settings')).toHaveAttribute('title', 'plugin.json');
    expect(screen.queryByText('plugin.json')).not.toBeInTheDocument();
    // Every other file keeps its own name and no extra tooltip.
    expect(row('mcp.json')).not.toHaveAttribute('title');
  });

  it('draws the folder even when the knowledge base has none yet', () => {
    const none = dir('.', [dir(KB, [dir(`${KB}/KnowledgeBase`, [])])]);
    renderPlugins('/skills-and-tools', { fileTree: none });
    expect(row('Plugins')).toBeInTheDocument();
    expect(row('Plugins')).toHaveAttribute('aria-expanded', 'true');
    // The same row component as Knowledge: an open empty folder says so.
    expect(screen.getByText('Empty')).toBeInTheDocument();
    fireEvent.click(row('Plugins'));
    expect(screen.queryByText('Empty')).not.toBeInTheDocument();
  });

  it("offers New plugin on every folder's menu when wired — after the tree's own create items — and on no file's", () => {
    const onCreatePlugin = vi.fn();
    renderPlugins('/skills-and-tools', {}, onCreatePlugin);

    fireEvent.contextMenu(row('Plugins'));
    const rootMenu = screen.getByRole('menu', { name: 'Actions for Plugins' });
    const labels = within(rootMenu).getAllByRole('menuitem').map((i) => i.textContent);
    expect(labels.indexOf('New plugin')).toBeGreaterThan(labels.indexOf('New folder'));
    fireEvent.click(within(rootMenu).getByRole('menuitem', { name: 'New plugin' }));
    // The root: the plugin goes at the top of Plugins/, named by its path from the repository's root.
    expect(onCreatePlugin).toHaveBeenLastCalledWith('Plugins');
    expect(screen.queryByRole('menu')).toBeNull();

    // A folder below it: the plugin goes INSIDE, named by its path from the repository's root.
    fireEvent.contextMenu(row('GTM'));
    fireEvent.click(within(screen.getByRole('menu', { name: 'Actions for GTM' })).getByRole('menuitem', { name: 'New plugin' }));
    expect(onCreatePlugin).toHaveBeenLastCalledWith('Plugins/GTM');

    fireEvent.click(row('GTM'));
    fireEvent.contextMenu(row('Plugin settings'));
    expect(within(screen.getByRole('menu', { name: 'Actions for Plugin settings' })).queryByRole('menuitem', { name: 'New plugin' })).toBeNull();
  });

  it('offers New plugin only where a plugin may be made — the root and grouping folders, never a plugin or what is inside one', () => {
    const onCreatePlugin = vi.fn();
    // The layout's answer, from membership: the fixture's two plugin folders
    // (the shared GTM and the personal space) own everything beneath them.
    const pluginFolders = ['Plugins/GTM', 'Plugins/personal-u1'];
    const isGroupingFolder = (rel: string) => !pluginFolders.some((f) => rel === f || rel.startsWith(`${f}/`));
    renderPlugins('/skills-and-tools', {}, onCreatePlugin, isGroupingFolder);
    fireEvent.contextMenu(row('Plugins'));
    expect(within(screen.getByRole('menu', { name: 'Actions for Plugins' })).getByRole('menuitem', { name: 'New plugin' })).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });
    for (const folder of ['GTM', 'personal-u1']) {
      fireEvent.contextMenu(row(folder));
      expect(within(screen.getByRole('menu', { name: `Actions for ${folder}` })).queryByRole('menuitem', { name: 'New plugin' })).toBeNull();
      fireEvent.keyDown(document, { key: 'Escape' });
    }
    fireEvent.click(row('GTM'));
    fireEvent.contextMenu(row('skills'));
    expect(within(screen.getByRole('menu', { name: 'Actions for skills' })).queryByRole('menuitem', { name: 'New plugin' })).toBeNull();
  });

  it('keeps New plugin on the row of a space and on a folder inside it, made where the person clicked', () => {
    const onCreatePlugin = vi.fn();
    // The Plugins root drawn as the open space of the sidebar, under the space's name.
    renderPlugins('/skills-and-tools/Team%20Plugins', {}, onCreatePlugin, undefined, { label: 'Team Plugins' });

    fireEvent.contextMenu(row('Team Plugins'));
    fireEvent.click(within(screen.getByRole('menu', { name: 'Actions for Team Plugins' })).getByRole('menuitem', { name: 'New plugin' }));
    // The tree says the folder; the layout turns it into the space's catalogue path.
    expect(onCreatePlugin).toHaveBeenLastCalledWith('Plugins');

    fireEvent.contextMenu(row('GTM'));
    fireEvent.click(within(screen.getByRole('menu', { name: 'Actions for GTM' })).getByRole('menuitem', { name: 'New plugin' }));
    expect(onCreatePlugin).toHaveBeenLastCalledWith('Plugins/GTM');
  });

  it('offers no New plugin when nothing is wired — the tree grows no verb of its own', () => {
    renderPlugins('/skills-and-tools');
    fireEvent.contextMenu(row('Plugins'));
    expect(within(screen.getByRole('menu', { name: 'Actions for Plugins' })).queryByRole('menuitem', { name: 'New plugin' })).toBeNull();
  });
});

/**
 * Deleting, from the tree, the skill on screen lands on Skills & Tools in
 * place of its entry, with the catalog read again so it no longer lists the
 * skill. Before, the page stayed on the item that was gone.
 */
describe('SkillsTree: deleting the item on screen', () => {
  const ON_SCREEN = '/skills-and-tools/Skills/Sales/discovery-call/SKILL.md';
  const OTHER = '/skills-and-tools/Skills/Engineering/deploy/SKILL.md';

  /** Opens `ON_SCREEN`, as a link would, while the delete runs. */
  function GoToSkill() {
    const navigate = useNavigate();
    return <button onClick={() => navigate(ON_SCREEN)}>Go to the skill</button>;
  }

  async function deleteRow(
    name: string,
    { at = ON_SCREEN, landed = Promise.resolve({ activePath: null, closedActive: false }) } = {},
  ) {
    const reload = vi.fn();
    const deleteEntry = vi.fn(() => landed);
    const workspace = makeWorkspaceFixture({ fileTree: TREE, kbDirName: KB, openFilePath: null, deleteEntry });
    render(
      <MemoryRouter initialEntries={[at]}>
        <LibraryContext.Provider value={{ reload } as unknown as LibraryContextValue}>
          <WorkspaceContext.Provider value={workspace}>
            <SkillsTree />
            <LocationProbe />
            <GoToSkill />
          </WorkspaceContext.Provider>
        </LibraryContext.Provider>
      </MemoryRouter>,
    );
    // The tree reveals the item on screen; anywhere else, Sales is opened.
    if (at !== ON_SCREEN) fireEvent.click(row('Sales'));
    fireEvent.contextMenu(row(name));
    await act(async () => {
      fireEvent.click(screen.getByRole('menuitem', { name: /Delete/i }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    });
    return { reload, deleteEntry };
  }

  it('lands on Skills & Tools with the catalog read again, replacing the entry', async () => {
    const { reload, deleteEntry } = await deleteRow('discovery-call');
    expect(deleteEntry).toHaveBeenCalledWith(`${KB}/Skills/Sales/discovery-call`);
    expect(screen.getByLabelText('pathname')).toHaveTextContent(/^\/skills-and-tools$/);
    expect(screen.getByLabelText('navigation type')).toHaveTextContent('REPLACE');
    expect(reload).toHaveBeenCalled();
  });

  it('decides by the page on screen when the delete lands, not when it was asked', async () => {
    let land!: (value: { activePath: null; closedActive: false }) => void;
    const landed = new Promise<{ activePath: null; closedActive: false }>((resolve) => {
      land = resolve;
    });
    await deleteRow('discovery-call', { at: OTHER, landed });
    // While the server works, the person opens the skill being deleted.
    fireEvent.click(screen.getByRole('button', { name: 'Go to the skill' }));
    expect(screen.getByLabelText('pathname')).toHaveTextContent(ON_SCREEN);
    await act(async () => {
      land({ activePath: null, closedActive: false });
    });
    expect(screen.getByLabelText('pathname')).toHaveTextContent(/^\/skills-and-tools$/);
    expect(screen.getByLabelText('navigation type')).toHaveTextContent('REPLACE');
  });

  it('stays on the page when the item deleted is another one', async () => {
    const { reload } = await deleteRow('checklist.md');
    expect(screen.getByLabelText('pathname')).toHaveTextContent(ON_SCREEN);
    expect(reload).not.toHaveBeenCalled();
  });
});

describe('SkillsTree: menu', () => {
  it('is the folder menu alone — New plugin is the Plugins tree\'s injection, not the tree\'s', () => {
    renderTree('/skills-and-tools');
    fireEvent.contextMenu(row('Engineering'));
    expect(within(screen.getByRole('menu', { name: 'Actions for Engineering' })).queryByRole('menuitem', { name: 'New plugin' })).toBeNull();
  });
});

/**
 * The Skills tree reads the same filtered listing as Knowledge's explorer, so
 * it answers the same way — for ITS root. The server counts what it withheld
 * per folder, and the notice reads the Skills folder's own count: what was
 * kept out of Knowledge says nothing about Skills.
 */
describe('SkillsTree: an empty tree says why', () => {
  const EMPTY_KB = (withheld: { listing?: number; skills?: number } = {}): FileTreeEntry => {
    const skills: FileTreeEntry = { ...dir(`${KB}/Skills`, []), ...(withheld.skills ? { withheld: withheld.skills } : {}) };
    return {
      ...dir('.', [dir(KB, [dir(`${KB}/KnowledgeBase`, []), dir(`${KB}/Plugins`, []), skills])]),
      ...(withheld.listing ? { withheld: withheld.listing } : {}),
    };
  };

  it('says nothing is shared when entries were withheld from the Skills folder', () => {
    // The folder's own count alone decides; the listing total is not consulted.
    renderTree('/skills-and-tools', { fileTree: EMPTY_KB({ skills: 4 }) });
    expect(screen.getByTestId('tree-empty-notice')).toHaveTextContent(
      'Nothing here is shared with you yet. Ask an admin to grant you access.',
    );
  });

  it('says the knowledge base is empty, with the create hint for a writer, when nothing was withheld', () => {
    renderTree('/skills-and-tools', { fileTree: EMPTY_KB() });
    expect(screen.getByTestId('tree-empty-notice')).toHaveTextContent(/^This knowledge base is empty\./);
    expect(screen.getByTestId('tree-empty-create-hint')).toBeInTheDocument();
  });

  it('says empty, not "nothing shared", when what was withheld lies elsewhere in the listing', () => {
    renderTree('/skills-and-tools', { fileTree: EMPTY_KB({ listing: 4 }) });
    expect(screen.getByTestId('tree-empty-notice')).toHaveTextContent(/^This knowledge base is empty\./);
    expect(screen.queryByText(/Nothing here is shared/)).not.toBeInTheDocument();
  });

  it('shows neither message once one entry is visible', () => {
    renderTree('/skills-and-tools', { fileTree: { ...TREE, withheld: 2 } });
    expect(screen.queryByTestId('tree-empty-notice')).not.toBeInTheDocument();
  });
});

/**
 * WHERE the two Library trees take their roots from. `Skills/` and `Plugins/`
 * are children of the checkout — the `<kbDirName>/` folder the deployment
 * names — and of nothing else. On core-staging a stray `Plugins/` beside the
 * checkout became the whole Plugins tree (one plugin instead of ten) and the
 * Skills tree, finding no `Skills/` there, showed Empty.
 */
describe('The Library trees root at the checkout', () => {
  /** What sat beside the checkout on core-staging on 2026-09-22. */
  const STRAYS: FileTreeEntry[] = [
    dir('KnowledgeBase', [file('KnowledgeBase/Planted.md')]),
    dir('Plugins', [dir('Plugins/zz-stray', [file('Plugins/zz-stray/plugin.json')])]),
    dir('Skills', [dir('Skills/stray-scope', [file('Skills/stray-scope/SKILL.md')])]),
    file('Stray.docx'),
  ];

  /** One checkout holding both roots, so one fixture serves both trees. */
  const CHECKOUT = dir(KB, [
    dir(`${KB}/KnowledgeBase`, [file(`${KB}/KnowledgeBase/Handbook.md`)]),
    dir(`${KB}/Skills`, [dir(`${KB}/Skills/Engineering`, [])]),
    dir(`${KB}/Plugins`, [dir(`${KB}/Plugins/GTM`, []), dir(`${KB}/Plugins/Product`, [])]),
  ]);

  function renderBoth(tree: FileTreeEntry | null) {
    const workspace = makeWorkspaceFixture({ fileTree: tree, kbDirName: KB });
    return render(
      <MemoryRouter initialEntries={['/skills-and-tools']}>
        <WorkspaceContext.Provider value={workspace}>
          <SkillsTree />
          <PluginsTree />
        </WorkspaceContext.Provider>
      </MemoryRouter>,
    );
  }

  /** Every row on screen, by the path it addresses. */
  const paths = () =>
    Array.from(document.querySelectorAll('[data-tree-path]')).map(
      (el) => (el as HTMLElement).dataset.treePath!,
    );

  it('renders the checkout\'s Skills and Plugins, and exactly those with strays beside them', () => {
    const { unmount } = renderBoth(dir('.', [CHECKOUT]));
    const clean = paths();
    expect(clean).toContain(`${KB}/Skills`);
    expect(clean).toContain(`${KB}/Plugins`);
    unmount();

    renderBoth(dir('.', [...STRAYS, CHECKOUT]));
    expect(paths()).toEqual(clean);
  });

  it('renders no row outside the checkout — the stray plugin and scope are not theirs', () => {
    renderBoth(dir('.', [...STRAYS, CHECKOUT]));
    for (const p of paths()) expect(p.startsWith(`${KB}/`)).toBe(true);
    expect(screen.queryByText('zz-stray')).toBeNull();
    expect(screen.queryByText('stray-scope')).toBeNull();
    expect(screen.getByText('GTM')).toBeInTheDocument();
    expect(screen.getByText('Engineering')).toBeInTheDocument();
  });

  it('shows the empty state naming the missing checkout in both trees, and no row at all', () => {
    renderBoth(dir('.', STRAYS));
    const notices = screen.getAllByTestId('tree-empty-notice');
    expect(notices).toHaveLength(2);
    for (const n of notices) {
      expect(n).toHaveTextContent('Nothing to show here: the repository checkout is missing.');
    }
    expect(paths()).toEqual([]);
    expect(screen.queryByText('Skills')).toBeNull();
    expect(screen.queryByText('Plugins')).toBeNull();
  });

  it('still renders nothing at all while the tree is loading', () => {
    renderBoth(null);
    expect(screen.queryByTestId('tree-empty-notice')).toBeNull();
    expect(screen.queryByTestId('skills-tree')).toBeNull();
    expect(screen.queryByTestId('plugins-tree')).toBeNull();
  });
});
