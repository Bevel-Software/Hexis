import { useEffect, useState } from 'react';
import { Navigate, useParams } from 'react-router-dom';
import { Banner } from '../../../shared/components';
import { ensurePersonalSpace, type SpaceApp } from '../services/spaces.api';
import { useSpaces } from '../state/spaces-context';
import { addressInSpace } from '../utils/space-address';
import { isReachable } from '../utils/space-location';

/** `/personal/<app>`: make the person's own space of the app when they have none, and go to it. */
export function PersonalSpaceRoute() {
  const app: SpaceApp = useParams().app === 'skills' ? 'skills' : 'knowledge';
  const { put } = useSpaces();
  const [to, setTo] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  useEffect(() => {
    let gone = false;
    ensurePersonalSpace(app).then(
      (space) => {
        // Into the list first: the address is only a place once the list has the space.
        put(space);
        if (!gone && isReachable(space)) setTo(addressInSpace(space));
      },
      (err: unknown) => {
        if (!gone) setFailed(err instanceof Error ? err.message : 'Your personal space could not be opened. Try again.');
      },
    );
    return () => {
      gone = true;
    };
  }, [app, put]);
  if (to) return <Navigate to={to} replace />;
  return <div className="p-6">{failed ? <Banner role="alert" tone="danger">{failed}</Banner> : <p className="text-ui text-ink-faint">Opening your space…</p>}</div>;
}
