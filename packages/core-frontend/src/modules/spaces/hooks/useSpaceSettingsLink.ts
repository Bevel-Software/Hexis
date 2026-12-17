import { useCallback } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';

/**
 * The space whose settings are open, in the address: `?space-settings=<id>`
 * on whatever page the person was on. The page behind stays in the address,
 * so closing the settings returns to it, and a reload opens them again.
 */
export const SPACE_SETTINGS_PARAM = 'space-settings';

/** The id of the space whose settings the address asks for, or null. */
export function spaceSettingsIdOf(search: string): string | null {
  return new URLSearchParams(search).get(SPACE_SETTINGS_PARAM) || null;
}

export interface SpaceSettingsLink {
  /** The space whose settings are open, or null. */
  openId: string | null;
  open(spaceId: string): void;
  close(): void;
}

export function useSpaceSettingsLink(): SpaceSettingsLink {
  const location = useLocation();
  const navigate = useNavigate();
  const openId = spaceSettingsIdOf(location.search);
  const go = useCallback(
    (spaceId: string | null) => {
      const params = new URLSearchParams(location.search);
      if (spaceId === null) params.delete(SPACE_SETTINGS_PARAM);
      else params.set(SPACE_SETTINGS_PARAM, spaceId);
      const search = params.toString();
      navigate({ pathname: location.pathname, search: search ? `?${search}` : '', hash: location.hash });
    },
    [location.pathname, location.search, location.hash, navigate],
  );
  const open = useCallback((spaceId: string) => go(spaceId), [go]);
  const close = useCallback(() => go(null), [go]);
  return { openId, open, close };
}
