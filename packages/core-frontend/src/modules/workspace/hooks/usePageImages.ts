import { useEffect, useMemo, useRef, useState } from 'react';
import { authFetch } from '../../../lib/api';
import { useRendererSurface } from '../components/renderers/rendererSurface';
import type { KbImageResolver } from '../components/renderers/kbMarkdownPipeline';

/** The largest image file a page is handed. A larger one is left out, as an image that is not there is. */
export const PAGE_IMAGE_MAX_BYTES = 10 * 1024 * 1024;

const NONE: ReadonlyMap<string, string> = new Map();

function asDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error('could not read the image'));
    reader.readAsDataURL(blob);
  });
}

/**
 * The image files an HTML page names in its markup, each as a `data:` URL.
 *
 * A page runs in a frame that loads nothing: no address reaches the
 * knowledge base from inside it. So the app reads each image the page names
 * (`<img src="charts/q3.png">`) for the person viewing it, through the same
 * route every viewer reads a file's bytes from, and writes the bytes into the
 * page before the frame is built. Where the file is kept (git, the database
 * or an object storage) is that route's business, and so is whether this
 * person may read it: an image they may not read, one that is missing, one
 * that is no image or one over {@link PAGE_IMAGE_MAX_BYTES} is left out.
 *
 * `ready` is false while a page that names images waits for them, so the
 * frame is built once, with its images. A page that names none is ready at
 * once. `view` names the view of the page: a new one (a Refresh, another
 * file) reads the images again.
 */
export function usePageImages(
  sources: readonly string[],
  resolve: KbImageResolver,
  view: string,
): { ready: boolean; images: ReadonlyMap<string, string> } {
  const surface = useRendererSurface();
  // The resolver changes when any image of the workspace changes. A page on
  // screen is not rebuilt for that: its scripts would start over.
  const resolveRef = useRef(resolve);
  const surfaceRef = useRef(surface);
  // Before the reading effect below, so it reads with the latest of both.
  useEffect(() => {
    resolveRef.current = resolve;
    surfaceRef.current = surface;
  });
  const key = useMemo(() => JSON.stringify([view, sources]), [view, sources]);
  const [loaded, setLoaded] = useState<{ key: string; images: ReadonlyMap<string, string> } | null>(null);

  useEffect(() => {
    if (sources.length === 0) return;
    const abort = new AbortController();
    void (async () => {
      const images = new Map<string, string>();
      await Promise.all(
        sources.map(async (source) => {
          try {
            const resolved = resolveRef.current(source);
            if (!resolved) return;
            const onSurface = surfaceRef.current;
            if (!onSurface && !resolved.src) return;
            const res = onSurface
              ? await onSurface.rawFetch(resolved.path, { signal: abort.signal })
              : await authFetch(resolved.src!, { signal: abort.signal });
            if (!res.ok) return;
            const blob = await res.blob();
            if (!blob.type.startsWith('image/') || blob.size > PAGE_IMAGE_MAX_BYTES) return;
            const url = await asDataUrl(blob);
            if (url.startsWith('data:image/')) images.set(source, url);
          } catch {
            // Left out: the page shows without it.
          }
        }),
      );
      if (!abort.signal.aborted) setLoaded({ key, images });
    })();
    return () => abort.abort();
    // `sources` is in `key`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  if (sources.length === 0) return { ready: true, images: NONE };
  return loaded?.key === key ? { ready: true, images: loaded.images } : { ready: false, images: NONE };
}
