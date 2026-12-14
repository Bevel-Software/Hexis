import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { configureOtherRepositoryDefaults } from '@bevel-software/platform-shared';
import { listSpaces, type SpaceSummary } from '../services/spaces.api';
import { SpacesContext, type SpacesState } from '../state/spaces-context';
import { configureSpaceAddresses } from '../utils/space-address';
import { isReachable, type ReachableSpace } from '../utils/space-location';

interface Loaded {
  spaces: ReachableSpace[];
  personal: SpaceSummary[];
  mayManage: boolean;
}

const NOTHING: Loaded = { spaces: [], personal: [], mayManage: false };

/** A personal space: the server lists one only for its owner. */
const isPersonal = (space: SpaceSummary): boolean => space.kind === 'personal' && space.source === 'database';

/**
 * Loads the deployment's spaces once, for both apps, and again after a
 * change (`refresh`) and when the person comes back to the tab. No timer.
 *
 * A list that cannot be read is an empty list: the surfaces then draw what
 * they drew before spaces existed. A later read that fails keeps the last
 * good list, so a short outage does not rearrange the sidebar.
 */
export function SpacesProvider({ children }: { children: ReactNode }) {
  const [loaded, setLoaded] = useState<Loaded>(NOTHING);
  const [loading, setLoading] = useState(true);
  const [known, setKnown] = useState(false);
  // The newest request wins: an older answer that lands late is dropped.
  const latest = useRef(0);

  const refresh = useCallback((): Promise<void> => {
    const mine = ++latest.current;
    return listSpaces()
      .then((list) => {
        if (mine !== latest.current) return;
        const all = list.spaces ?? [];
        setLoaded({ spaces: all.filter(isReachable), personal: all.filter(isPersonal), mayManage: list.mayManage === true });
        setKnown(true);
      })
      .catch(() => {
        // Keep what is on screen. Before the first answer that is nothing.
      })
      .finally(() => {
        if (mine === latest.current) setLoading(false);
      });
  }, []);

  useEffect(() => {
    void refresh();
    const onVisible = () => {
      if (document.visibilityState === 'visible') void refresh();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      // An answer that lands after this is nobody's.
      latest.current += 1;
    };
  }, [refresh]);

  const put = useCallback((space: SpaceSummary) => {
    setLoaded((prev) => {
      if (isPersonal(space)) return { ...prev, personal: [...prev.personal.filter((s) => s.id !== space.id), space] };
      const without = prev.spaces.filter((s) => s.id !== space.id);
      if (!isReachable(space)) return { ...prev, spaces: without };
      const known = prev.spaces.some((s) => s.id === space.id);
      return {
        ...prev,
        spaces: known ? prev.spaces.map((s) => (s.id === space.id ? space : s)) : [...without, space],
      };
    });
  }, []);

  // The default branch of a space's own repository is protected like the
  // deployment's default branch: said to the branch model before the
  // children draw with this list, so every "is this a draft?" agrees.
  useMemo(() => {
    configureOtherRepositoryDefaults(loaded.spaces.map((space) => space.defaultBranch ?? ''));
    // And which spaces there are, for every address built or read below and
    // for where a catalogue path is kept: one list for both.
    configureSpaceAddresses({ spaces: loaded.spaces, personal: loaded.personal });
  }, [loaded.spaces, loaded.personal]);

  const value = useMemo<SpacesState>(
    () => ({ spaces: loaded.spaces, personal: loaded.personal, mayManage: loaded.mayManage, loading, known, refresh, put }),
    [loaded, loading, known, refresh, put],
  );
  return <SpacesContext.Provider value={value}>{children}</SpacesContext.Provider>;
}
