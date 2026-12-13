import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation, useNavigationType } from 'react-router-dom';
import { configureSpaces, firstSpaces, spaceFixture } from '../../../../__tests__/space-addresses';
import { NodeLinkGate } from '../NodeLinkGate';

/**
 * A link written as an id opens `<a space's root>?node=<id>`. The gate asks
 * the server where that page is and moves the tab to the file's own address.
 * The server is stubbed at `fetch`: which id it knows, and on which branch.
 */

const HANDBOOK = spaceFixture({
  id: 'sp-handbook',
  name: 'Team Handbook',
  source: 'hexis',
  repositoryKey: 'team-handbook',
  defaultBranch: '~team-handbook~main',
  folder: '',
});

/** `branch\nid` → the workspace path the server answers. Anything else is a 404. */
let known: Record<string, string>;
let asked: string[];

function Address() {
  const { pathname, search, hash } = useLocation();
  return (
    <>
      <output aria-label="address">{`${pathname}${search}${hash}`}</output>
      <output aria-label="navigation">{useNavigationType()}</output>
    </>
  );
}
const address = () => screen.getByLabelText('address').textContent;

function renderAt(at: string) {
  return render(
    <MemoryRouter initialEntries={[at]}>
      <NodeLinkGate>
        <div>the page behind</div>
      </NodeLinkGate>
      <Address />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  configureSpaces([...firstSpaces('main'), HANDBOOK]);
  known = {};
  asked = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const match = /^\/api\/workspace\/([^/]+)\/resolve-id\/([^/?]+)$/.exec(String(input));
      if (!match) return new Response('{}', { status: 404 });
      const key = `${decodeURIComponent(match[1]!)}\n${decodeURIComponent(match[2]!)}`;
      asked.push(key);
      const workspacePath = known[key];
      return workspacePath
        ? new Response(JSON.stringify({ workspacePath }), { status: 200, headers: { 'Content-Type': 'application/json' } })
        : new Response('{}', { status: 404 });
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

describe('NodeLinkGate', () => {
  it('draws what it wraps when the address asks for no id, and asks the server nothing', () => {
    renderAt('/knowledge/KnowledgeBase/Team/Plan.md?fullscreen=1');
    expect(screen.getByText('the page behind')).toBeInTheDocument();
    expect(asked).toEqual([]);
  });

  it("takes an id to the file's own address, replacing the entry, with the view and the fragment the link asked for", async () => {
    known['main\nplan-node'] = 'knowledge-base/KnowledgeBase/Team/Plan.md';
    renderAt('/knowledge/KnowledgeBase?node=plan-node&fullscreen=1#goal');

    // Until the answer, the page behind is not drawn at an address that names no file of its own.
    expect(screen.queryByText('the page behind')).not.toBeInTheDocument();
    expect(screen.getByText('Opening plan-node…')).toBeInTheDocument();

    await waitFor(() => expect(address()).toBe('/knowledge/KnowledgeBase/Team/Plan.md?fullscreen=1#goal'));
    expect(screen.getByLabelText('navigation')).toHaveTextContent('REPLACE');
    expect(screen.getByText('the page behind')).toBeInTheDocument();
  });

  it('asks on the draft the address names, and keeps the person in it', async () => {
    known['alice/fix\nplan-node'] = 'knowledge-base/KnowledgeBase/Team/Plan.md';
    renderAt('/knowledge/KnowledgeBase?draft=alice%2Ffix&node=plan-node');
    await waitFor(() => expect(address()).toBe('/knowledge/KnowledgeBase/Team/Plan.md?draft=alice%2Ffix'));
    expect(asked).toEqual(['alice/fix\nplan-node']);
  });

  it('lands in the space that holds the page, which need not be the one the link stood on', async () => {
    known['main\ndeploy'] = 'knowledge-base/Skills/deploy/SKILL.md';
    renderAt('/knowledge/KnowledgeBase?node=deploy');
    await waitFor(() => expect(address()).toBe('/skills-and-tools/Skills/deploy/SKILL.md'));
  });

  it('asks the repository of the space the address names', async () => {
    known['~team-handbook~main\nwho-may-read'] = 'knowledge-base/access.md';
    renderAt('/knowledge/Team%20Handbook?node=who-may-read#owners');
    await waitFor(() => expect(address()).toBe('/knowledge/Team%20Handbook/access.md#owners'));
    expect(asked).toEqual(['~team-handbook~main\nwho-may-read']);
  });

  it('says the page was not found for an id the server does not answer, and stays where it is', async () => {
    renderAt('/knowledge/KnowledgeBase?node=no-such-node');
    expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeInTheDocument();
    expect(screen.getByText('no-such-node')).toBeInTheDocument();
    expect(address()).toBe('/knowledge/KnowledgeBase?node=no-such-node');
    expect(screen.queryByText('the page behind')).not.toBeInTheDocument();
  });

  it('says the same for a page that lies in no space: it has no address to go to', async () => {
    known['main\nticket-1'] = 'knowledge-base/Data/Tickets/1.md';
    renderAt('/knowledge/KnowledgeBase?node=ticket-1');
    expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeInTheDocument();
    expect(address()).toBe('/knowledge/KnowledgeBase?node=ticket-1');
  });

  it('says the same when the address names no space to ask in', async () => {
    renderAt('/knowledge/Gone?node=plan-node');
    expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeInTheDocument();
    expect(asked).toEqual([]);
  });
});
