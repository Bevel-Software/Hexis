/**
 * The page entry `more-row-group.browser.ts` bundles: the REAL `MoreRow`, two
 * rows of one group and one row of another, mounted on `#root`. Nothing here
 * stands in for the row; the browser does the closing.
 */
import { createRoot } from 'react-dom/client';
import { MoreRow } from '../../src/shared/mcp/MoreRow';

declare global {
  interface Window {
    /** Mount the rows on `#root`. */
    mountMoreRows(): void;
  }
}

window.mountMoreRows = () => {
  const host = document.getElementById('root');
  if (!host) throw new Error('no #root to mount on');
  createRoot(host).render(
    <>
      <MoreRow summary="First" group="rows" data-testid="first">
        <p>first body</p>
      </MoreRow>
      <MoreRow variant="card" summary="Second" group="rows" data-testid="second">
        <p>second body</p>
      </MoreRow>
      <MoreRow summary="Elsewhere" group="other" data-testid="elsewhere">
        <p>elsewhere body</p>
      </MoreRow>
    </>,
  );
};
