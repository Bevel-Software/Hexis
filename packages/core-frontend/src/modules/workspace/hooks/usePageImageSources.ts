import { useEffect, useState } from 'react';
import { fetchPageImageSources } from '../services/workspace.api';
import { isPageImageSource } from '../components/renderers/htmlSandbox';

/** What the server said, once it has: a fact of the deployment, asked once per load of the app. */
let known: readonly string[] | null = null;
let asking: Promise<readonly string[]> | null = null;

/**
 * The addresses an HTML page's images may load from: what every link of
 * `request_file_download` starts with, as the server says it. Null until
 * they are known, so a page's frame is built once, with them. When the
 * server cannot be asked the answer is none: the page still shows, and its
 * image files do not.
 */
export function usePageImageSources(wanted: boolean): readonly string[] | null {
  const [sources, setSources] = useState(known);
  useEffect(() => {
    if (!wanted || known !== null) return;
    let live = true;
    asking ??= fetchPageImageSources()
      .then((said) => {
        known = said.filter(isPageImageSource);
        return known;
      })
      .catch(() => [])
      .finally(() => {
        asking = null;
      });
    void asking.then((now) => {
      if (live) setSources(now);
    });
    return () => {
      live = false;
    };
  }, [wanted]);
  return wanted ? (known ?? sources) : null;
}
