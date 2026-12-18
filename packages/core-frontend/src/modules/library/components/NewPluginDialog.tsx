import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Button, Dialog, TextField } from '../../../shared/components';
import { createPlugin } from '../services/plugins.api';
import { pathForPlugin } from '../routes/library-paths';
import { spaceLabel, spacesOfApp, useSpaces } from '../../spaces';
import { useLibraryToast } from '../state/toast.context';

export interface NewPluginDialogProps {
  /** Names already taken — readable plugins AND locked ones. */
  existing: string[];
  /**
   * Where to make the plugin: a space of Skills & Tools, or a folder of one
   * (`<Space>`, `<Space>/Teams`), as the catalogue names it. The dialog says
   * where the plugin will go. Absent: the person picks the space.
   */
  where?: string;
  onClose(): void;
  /** The catalog and the plugin index both have to hear about a new folder. */
  onCreated(): void;
}

/**
 * Make a plugin — the prototype's `newSpaceModal` (line 2769).
 *
 * A plugin IS a folder, and the folder comes from the DEDICATED provisioning
 * endpoint (`POST /api/plugins`) — the one privileged door for claiming a
 * plugin's name. The endpoint gives the creator read, write and owner on
 * the folder before answering, and a plugin that is not private is listed
 * for everyone, who may ask to join. So there is no access step in this
 * dialog: by the time the
 * response arrives, the plugin exists and it is yours.
 */
export function NewPluginDialog({ existing, where, onClose, onCreated }: NewPluginDialogProps) {
  const navigate = useNavigate();
  const toast = useLibraryToast();
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  // With no place given, the person picks one of the spaces of Skills & Tools.
  const { spaces } = useSpaces();
  const skillSpaces = spacesOfApp(spaces, 'skills');
  const [picked, setPicked] = useState<string | null>(null);
  const place = where ?? picked ?? skillSpaces[0]?.name ?? null;

  const trimmed = name.trim();
  // The index's names are identities across the whole tree, so a clash with
  // one is a clash anywhere; the server is still the judge of the folder.
  const taken = existing.some((g) => g.toLowerCase() === trimmed.toLowerCase());
  /**
   * A plugin name becomes a folder name, so the characters a path cannot carry
   * are the characters a name cannot have. Checked here rather than left to the
   * server because `Plugins/A/B` would silently create a NESTED folder — which
   * `pluginOfPath` would then read as the plugin "A", not "A/B".
   */
  const illegal = /[/\\]/.test(trimmed);
  const error = taken
    ? 'A plugin with that name already exists.'
    : illegal
      ? "A plugin name can't contain / or \\."
      : null;
  const canCreate = trimmed.length > 0 && !error && !busy && place !== null;

  async function create() {
    if (!canCreate || place === null) return;
    setBusy(true);
    try {
      // Navigate with the SERVER's identity, not the typed name — the
      // endpoint owns the identifier of what it created.
      const { name } = await createPlugin(trimmed, place);
      onCreated();
      onClose();
      navigate(pathForPlugin(name));
    } catch (err) {
      // The server's refusal names the problem (name taken, reserved
      // prefix…) — worth more than a generic apology.
      const msg = err instanceof Error ? err.message : "Couldn't create that plugin. Try again.";
      toast(msg, 'danger');
      setBusy(false);
    }
  }

  return (
    <Dialog
      open
      onClose={onClose}
      title="New plugin"
      size="md"
      busy={busy}
      footer={
        <>
          <Button variant="quiet" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" onClick={() => void create()} disabled={!canCreate}>
            {busy ? 'Creating…' : 'Create plugin'}
          </Button>
        </>
      }
    >
      <p className="text-ui text-ink-muted">
        A plugin carries skills and tools for the people in it. You run the ones you create.
        {where && (
          <>
            {' '}
            This one goes in <span className="font-mono text-detail text-ink">{where}/</span>.
          </>
        )}
      </p>

      {!where && skillSpaces.length > 1 && (
        <label className="mt-3.5 flex items-center gap-2 text-ui text-ink-muted">
          Space
          <select
            className="rounded-md border border-line bg-canvas px-2 py-1 text-ui text-ink"
            value={place ?? ''}
            onChange={(e) => setPicked(e.target.value)}
          >
            {skillSpaces.map((space) => (
              <option key={space.id} value={space.name}>
                {spaceLabel(space)}
              </option>
            ))}
          </select>
        </label>
      )}

      <TextField
        className="mt-3.5 w-full"
        autoFocus
        aria-label="Plugin name"
        placeholder="Design, Support, Leadership…"
        value={name}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') void create();
        }}
      />

      {/* Only after they have typed something: an error under an empty field
          is a complaint about a form nobody has filled in yet. */}
      {trimmed.length > 0 && error && (
        <p role="alert" className="mt-1.5 text-detail text-danger">
          {error}
        </p>
      )}

    </Dialog>
  );
}
