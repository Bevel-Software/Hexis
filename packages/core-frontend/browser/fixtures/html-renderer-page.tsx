/**
 * The page entry `html-renderer-refresh.browser.ts` bundles: the REAL HTML
 * renderer, as the file page mounts it — inside the app's router, workspace
 * and git contexts, with the file page's page-tools provider, so the frame's
 * document is built with the tool bridge exactly as on the file page.
 * Nothing here stands in for the renderer; only the file page around it.
 * `signedIn` puts the real session hook above it, as the app's auth gate does.
 */
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { SignedIn } from './SignedIn';
import { GitContext, type GitContextValue } from '../../src/modules/git';
import { PageToolsContext, WorkspaceContext, pickFileRenderer, type WorkspaceContextValue } from '../../src/modules/workspace';
import { configureSpaceAddresses, type ReachableSpace } from '../../src/modules/spaces';

declare global {
  interface Window {
    /**
     * Mount the renderer on `#root` showing `content` as `filePath`.
     * `spaces` are the spaces the app knows, as the shell says them once
     * `/api/spaces` answers: a file in no space has no address, so a link
     * to another file leads nowhere without them.
     */
    mountHtmlPage(opts: { content: string; filePath: string; pagePath: string; signedIn?: boolean; spaces?: ReachableSpace[] }): void;
  }
}

const workspace = { workspaceId: 'main', kbDirName: 'knowledge-base' } as unknown as WorkspaceContextValue;
const git = { status: { branch: 'main' } } as unknown as GitContextValue;

window.mountHtmlPage = ({ content, filePath, pagePath, signedIn, spaces }) => {
  const host = document.getElementById('root');
  if (!host) throw new Error('no #root to mount on');
  if (spaces) configureSpaceAddresses({ spaces, kbDirName: 'knowledge-base' });
  const HtmlRenderer = pickFileRenderer(filePath);
  const page = (
    <MemoryRouter initialEntries={[`/workspace/main/${filePath}`]}>
      <WorkspaceContext.Provider value={workspace}>
        <GitContext.Provider value={git}>
          <PageToolsContext.Provider value={{ pagePath }}>
            <div style={{ height: 600, display: 'flex', flexDirection: 'column' }}>
              <HtmlRenderer content={content} filePath={filePath} onSave={async () => undefined} readOnly />
            </div>
          </PageToolsContext.Provider>
        </GitContext.Provider>
      </WorkspaceContext.Provider>
    </MemoryRouter>
  );
  createRoot(host).render(signedIn ? <SignedIn>{page}</SignedIn> : page);
};
