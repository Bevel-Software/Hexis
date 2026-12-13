import { useEffect, useState, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { DRAFT_PARAM, NODE_PARAM, useSpaceLocation, withAddressParam } from '../../spaces';
import { fetchNodeWorkspacePath, kbFileUrl, nodeIdAsked } from '../routing/kb-routes';
import { ErrorScreen } from './ErrorScreen';

/**
 * Takes a person from an id address to the page it names.
 *
 * A link written as an id (`[terms](service-terms)`) opens
 * `<a space's root>?node=<id>` (see `kbNodeUrl`): the link cannot know the
 * page's path, and the path is what a file's address is made of. This gate
 * sits on the routes of a space. While the address carries `node` it asks
 * the server where that page is, on the branch the address names, and
 * replaces the address with the file's own. Whatever else the address
 * carried (a view, a fragment) goes along. Without `node` it draws what it
 * wraps.
 *
 * The server answers nothing for an id the reader may not read, and a page
 * that lies in no space has no address: both end on the same "not found".
 */
export function NodeLinkGate({ children }: { children: ReactNode }) {
  const here = useSpaceLocation();
  const location = useLocation();
  const navigate = useNavigate();
  const id = nodeIdAsked(location.search);
  const branch = here?.branch ?? null;
  // The id that was looked for and not found, so a new id asks again.
  const [missing, setMissing] = useState<string | null>(null);

  useEffect(() => {
    if (!id || !branch) return;
    let cancelled = false;
    void fetchNodeWorkspacePath(branch, id).then((path) => {
      if (cancelled) return;
      let to = path === null ? null : kbFileUrl(branch, path);
      if (to === null) {
        setMissing(id);
        return;
      }
      // The file's address says its own draft. The rest of the query is the view the link asked for.
      const rest = new URLSearchParams(location.search);
      rest.delete(NODE_PARAM);
      rest.delete(DRAFT_PARAM);
      for (const [name, value] of rest) to = withAddressParam(to, name, value);
      navigate(to + location.hash, { replace: true, state: location.state });
    });
    return () => {
      cancelled = true;
    };
  }, [id, branch, location.search, location.hash, location.state, navigate]);

  if (!id) return <>{children}</>;
  if (missing === id || !branch) {
    return (
      <ErrorScreen title="Page not found">
        <p className="text-ui text-ink-muted">
          No page you can open here has the id <span className="font-mono text-ink">{id}</span>.
        </p>
        <p className="text-meta text-ink-faint">It may have been removed, or this link may have the id wrong.</p>
      </ErrorScreen>
    );
  }
  return (
    <div className="flex h-full w-full items-center justify-center bg-canvas px-6">
      <div role="status" aria-live="polite" className="text-head text-ink">
        Opening {id}…
      </div>
    </div>
  );
}
