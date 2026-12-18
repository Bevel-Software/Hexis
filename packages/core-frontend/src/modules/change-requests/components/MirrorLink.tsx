import { useEffect, useState } from 'react';
import { getPullRequest } from '../../git';

const HOST_NAMES: Record<string, string> = { github: 'GitHub', gitlab: 'GitLab', 'azure-devops': 'Azure DevOps' };

/**
 * Where a change request is mirrored as a pull request on its repository's
 * git host (D12): one link, once the host has opened it. Nothing for a
 * request of a repository that does not mirror them, or while it is read.
 */
export function MirrorLink({ number }: { number: number }) {
  // Kept with the request it was read for: a link of another request is not shown.
  const [mirror, setMirror] = useState<{ number: number; host: string; url: string } | null>(null);
  useEffect(() => {
    let live = true;
    getPullRequest(number).then(
      (cr) => {
        const found = (cr as { mirror?: { host: string; url: string | null } }).mirror;
        if (live && found?.url) setMirror({ number, host: found.host, url: found.url });
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [number]);
  if (!mirror || mirror.number !== number) return null;
  return (
    <>
      <span aria-hidden="true" className="text-ink-faint">·</span>
      <a href={mirror.url} target="_blank" rel="noreferrer" className="underline hover:text-ink">
        Also on {HOST_NAMES[mirror.host] ?? mirror.host}
      </a>
    </>
  );
}
