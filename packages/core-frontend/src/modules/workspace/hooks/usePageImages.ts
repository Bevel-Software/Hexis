import { useEffect, useMemo, useRef, useState } from 'react';
import { authFetch } from '../../../lib/api';
import { useRendererSurface } from '../components/renderers/rendererSurface';
import type { KbImageResolver } from '../components/renderers/kbMarkdownPipeline';

/** The largest image file a page is handed. A larger one is left out, as an image that is not there is. */
export const PAGE_IMAGE_MAX_BYTES = 10 * 1024 * 1024;

/** How long one image's read may take before the page shows without it. */
const PAGE_IMAGE_READ_MS = 20_000;
/** How many images are read at the same time. */
const PAGE_IMAGE_READS_AT_ONCE = 4;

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
    const images = new Map<string, string>();
    const read = async (source: string): Promise<void> => {
      try {
        const resolved = resolveRef.current(source);
        if (!resolved) return;
        const onSurface = surfaceRef.current;
        if (!onSurface && !resolved.src) return;
        // A read that stalls is given up on, so the page shows without it.
        const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(PAGE_IMAGE_READ_MS)]);
        const res = onSurface
          ? await onSurface.rawFetch(resolved.path, { signal })
          : await authFetch(resolved.src!, { signal });
        const declared = Number(res.headers.get('content-length') ?? 0);
        const type = res.headers.get('content-type') ?? '';
        if (!res.ok || declared > PAGE_IMAGE_MAX_BYTES || !type.startsWith('image/')) {
          // Not read: the body is dropped before it is held in memory.
          void res.body?.cancel().catch(() => undefined);
          return;
        }
        const blob = await res.blob();
        if (!blob.type.startsWith('image/') || blob.size > PAGE_IMAGE_MAX_BYTES) return;
        const url = await asDataUrl(blob);
        if (url.startsWith('data:image/')) images.set(source, url);
      } catch {
        // Left out: the page shows without it.
      }
    };
    void (async () => {
      // A few at a time: a page may name many images.
      const waiting = [...sources];
      const worker = async (): Promise<void> => {
        for (let next = waiting.shift(); next !== undefined; next = waiting.shift()) await read(next);
      };
      await Promise.all(Array.from({ length: PAGE_IMAGE_READS_AT_ONCE }, worker));
      if (!abort.signal.aborted) setLoaded({ key, images });
    })();
    return () => {
      abort.abort();
      // Another view of the same page (back from Edit) reads its images again.
      setLoaded(null);
    };
    // `sources` is in `key`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  if (sources.length === 0) return { ready: true, images: NONE };
  return loaded?.key === key ? { ready: true, images: loaded.images } : { ready: false, images: NONE };
}
