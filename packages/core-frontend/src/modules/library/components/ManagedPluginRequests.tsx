import { useMemo, useState } from 'react';
import { useLibrary } from '../state/library-data';
import { useWorkspace } from '../../workspace';
import { catalogueFileOf } from '../../spaces';
import { ManageAccessDialog } from '../../access/components/ManageAccessDialog';
import { PluginJoinRequests } from './PluginJoinRequests';

/**
 * Every pending join request the CALLER can answer, one banner per plugin they
 * manage.
 *
 * It belongs on whatever page the Library opens on — nobody visits a plugin to
 * find out that somebody wants into it, so the landing view is the one place a
 * request is guaranteed to be seen. That page is the all-plugins index now; it
 * was the Everything gallery before, and this component exists so the surface
 * could move without being rebuilt. The plugin's own page carries the identical
 * banner for the person who is already there.
 *
 * It fetches per plugin and renders nothing for a plugin with nothing pending, so
 * mounting it on a page is not a promise that anything will appear.
 */
export function ManagedPluginRequests() {
  const { pluginSummaries, reload, reloadPlugins } = useLibrary();
  const { kbDirName } = useWorkspace();
  /** The folder the Manage-access dialog is on, by its catalogue path. */
  const [manageFolder, setManageFolder] = useState<string | null>(null);
  const manageFile = manageFolder && kbDirName ? catalogueFileOf(manageFolder, kbDirName) : null;
  /** Bumped when an access edit lands, so the request surfaces refetch. */
  const [accessRevision, setAccessRevision] = useState(0);

  const managed = useMemo(
    () =>
      pluginSummaries
        .filter((g) => g.canWrite)
        .slice()
        .sort((a, b) => a.name.localeCompare(b.name)),
    [pluginSummaries],
  );

  return (
    <>
      {managed.map((g) => (
        <PluginJoinRequests
          key={g.name}
          plugin={g.name}
          folders={g.folders}
          onManage={setManageFolder}
          reloadSignal={accessRevision}
        />
      ))}

      {/* The folder is named by its catalogue path, and its rules are
          edited on the default branch of the space that keeps it. */}
      {manageFile && manageFolder && (
        <ManageAccessDialog
          workspaceId={manageFile.workspaceId}
          entry={{
            name: manageFolder.split('/').pop() ?? manageFolder,
            relativePath: manageFile.workspacePath,
            type: 'directory',
          }}
          onClose={() => {
            setManageFolder(null);
            reloadPlugins();
            reload();
            setAccessRevision((r) => r + 1);
          }}
        />
      )}
    </>
  );
}
