import { useMemo } from 'react';
import { authFetch } from '../../../../lib/api';
import { rawFileUrl } from '../../services/workspace.api';
import { useRendererFileRef, useRendererWorkspaceId } from './rendererWorkspace';
import { useRendererSurface, type RendererRawRead } from './rendererSurface';

/**
 * What to say of a read the server refused. A 410 or a 503 carries the
 * server's own sentence, written to be read: a file kept in an object
 * storage that is no longer set up, or gone from it, and likewise a branch
 * that no longer exists. That sentence is shown. `fallback` for every other
 * failure, and for one with no sentence.
 */
export async function readFailure(res: Response, fallback: string): Promise<string> {
  if (res.status !== 410 && res.status !== 503) return fallback;
  const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
  return typeof body?.error === 'string' && body.error !== '' ? body.error : fallback;
}

/**
 * Where THIS renderer reads a file's bytes from.
 *
 * In the app: the workspace raw file route under the session, for the
 * workspace the renderer is pointed at and the save it is bound to — which
 * every byte-reading viewer here used to spell out for itself, five times
 * over, each one re-deriving the version-ref rules. On a
 * {@link RendererSurface} (the embed): that surface's own route, with its own
 * credential, because there is no session to send.
 *
 * Null while there is no workspace to read from, which is the same "nothing
 * to read yet" every caller already handled.
 */
export function useRendererRawRead(): RendererRawRead | null {
  const surface = useRendererSurface();
  const workspaceId = useRendererWorkspaceId();
  const fileRef = useRendererFileRef();
  // The save as PRIMITIVES, so the memo depends on exactly what it reads
  // rather than on a context object a provider may rebuild per render.
  const versionRef = fileRef?.ref ?? null;
  const versionSide = fileRef?.side;
  return useMemo<RendererRawRead | null>(() => {
    if (surface) {
      // A surface shows one page's working tree and has no history to point
      // at, so it is never pinned to a save.
      return {
        url: (path, options) => surface.rawUrl(path, options),
        fetch: (path, options) => surface.rawFetch(path, options),
        pinnedToVersion: false,
      };
    }
    if (!workspaceId) return null;
    const url = (path: string, options?: { version?: number }) =>
      rawFileUrl(
        workspaceId,
        path,
        versionRef === null
          ? { version: options?.version }
          : { ref: versionRef, side: versionSide },
      );
    return {
      url,
      fetch: (path, options) => authFetch(url(path, options), { signal: options?.signal }),
      pinnedToVersion: versionRef !== null,
    };
  }, [surface, workspaceId, versionRef, versionSide]);
}
