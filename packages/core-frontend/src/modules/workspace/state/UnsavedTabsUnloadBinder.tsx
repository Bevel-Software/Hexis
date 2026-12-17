import { useEffect } from 'react';
import { useWorkspace } from './workspace.context';

/**
 * Arms the browser's beforeunload warning while ANY open tab holds unsaved
 * edits. Mounted beside the workspace state, not with the file viewer: the
 * tab strip, and the drafts it holds, outlives the Knowledge surface — an app
 * switch or an app's own page replaces the surface whole — and a refresh or
 * close on the destination would silently discard those drafts. The viewer
 * keeps its own arming for its editor's in-flight state; this one covers the
 * workspace's, for as long as the workspace lives.
 *
 * Renders nothing. Mounted once, inside the workspace provider in the shell.
 */
export function UnsavedTabsUnloadBinder() {
  const { hasUnsavedFileChanges } = useWorkspace();
  useEffect(() => {
    if (!hasUnsavedFileChanges) return;
    const handler = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [hasUnsavedFileChanges]);
  return null;
}
