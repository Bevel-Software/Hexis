import { useNavigate } from 'react-router-dom';
import { cn } from '../../../lib/utils';
import { DOCUMENT_COLUMN, documentGutters } from '../../../shared/theme/measure';
import { HEADER_COLUMN_TOP } from '../../../shared/theme/header';
import { useSidebar } from '../../layout';
import { useSpaceSettingsLink } from '../hooks/useSpaceSettingsLink';
import { SpaceSettingsPage } from './SpaceSettingsPage';

/**
 * The settings of the space the address names (`?space-settings=<id>`), or
 * nothing when it names none. Both apps mount it in place of their page.
 *
 * `home` is where to go when the space is removed: the page behind the
 * settings may have been inside it. `framed` adds the scrolling document
 * column, for a host that gives the page the whole pane (Knowledge). The
 * Library's layout brings its own.
 */
export function SpaceSettingsRoute({ home, framed = false }: { home: string; framed?: boolean }) {
  const { openId, close } = useSpaceSettingsLink();
  const navigate = useNavigate();
  const { collapsed } = useSidebar();
  if (openId === null) return null;
  const page = <SpaceSettingsPage spaceId={openId} onClose={close} onRemoved={() => navigate(home, { replace: true })} />;
  if (!framed) return page;
  return (
    <div className="h-full min-w-0 overflow-y-auto bg-canvas text-ink">
      <div className={cn(DOCUMENT_COLUMN, documentGutters(collapsed), HEADER_COLUMN_TOP)}>{page}</div>
    </div>
  );
}
