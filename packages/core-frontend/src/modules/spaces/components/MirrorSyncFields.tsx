import { useId, type ReactNode } from 'react';
import { AlertTriangle } from 'lucide-react';
import { Banner } from '../../../shared/components';
import type { SpaceCrMirror, SpaceSyncDirection } from '../services/spaces.api';
import type { MirrorSync } from '../utils/mirror-sync';

const DIRECTIONS: Record<SpaceSyncDirection, { label: string; help: string }> = {
  hexis: {
    label: 'Edited in Hexis: the repository is a backup',
    help: 'Every edit made here is pushed to the repository. Hexis does not check the repository for new commits; one made there comes in with the next edit here or with "Sync now".',
  },
  both: {
    label: 'Both ways',
    help: 'Every edit made here is pushed to the repository, and Hexis checks the repository every 5 minutes for new commits.',
  },
};

/** Each host's name, and what it calls a change request. */
const HOSTS: Record<SpaceCrMirror, { name: string; request: string }> = {
  github: { name: 'GitHub', request: 'pull request' },
  gitlab: { name: 'GitLab', request: 'merge request' },
  'azure-devops': { name: 'Azure DevOps', request: 'pull request' },
};

const NOT_MIRRORED = 'Not mirrored (recommended)';

/** The select and field-row classes the space forms share. */
const SPACE_SELECT =
  'h-8 w-full rounded-md border border-line-strong bg-surface px-2 text-ui text-ink disabled:cursor-not-allowed disabled:text-ink-faint';

/** One labelled row of a space form: the label on the left, the control and its help on the right. */
export function SpaceFieldRow({
  label,
  htmlFor,
  help,
  children,
}: {
  label: ReactNode;
  htmlFor?: string;
  help?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="mb-3.5 grid grid-cols-1 items-center gap-x-3 gap-y-1 sm:grid-cols-[150px_minmax(0,1fr)]">
      <label htmlFor={htmlFor} className="text-ui text-ink-muted">
        {label}
      </label>
      <div className="min-w-0">{children}</div>
      {help && <p className="text-detail text-ink-faint sm:col-start-2">{help}</p>}
    </div>
  );
}

/**
 * "Sync direction" and "Change requests" for a mirror.
 *
 * Change requests can be mirrored only when the repository syncs both ways,
 * because a merge on the git host has to come back into Hexis. So the second
 * field is disabled until the direction is "Both ways", and going back to
 * "Edited in Hexis" sets it to not mirrored again.
 */
export function MirrorSyncFields({
  value,
  onChange,
  disabled = false,
}: {
  value: MirrorSync;
  onChange(next: MirrorSync): void;
  disabled?: boolean;
}) {
  const directionId = useId();
  const crId = useId();
  const bothWays = value.syncDirection === 'both';
  const host = bothWays && value.crMirror ? HOSTS[value.crMirror] : null;

  return (
    <>
      <SpaceFieldRow label="Sync direction" htmlFor={directionId} help={DIRECTIONS[value.syncDirection].help}>
        <select
          id={directionId}
          className={SPACE_SELECT}
          value={value.syncDirection}
          disabled={disabled}
          onChange={(e) => {
            const syncDirection = e.target.value as SpaceSyncDirection;
            // No mirrored change requests without "Both ways".
            onChange({ syncDirection, crMirror: syncDirection === 'both' ? value.crMirror : null });
          }}
        >
          {(Object.keys(DIRECTIONS) as SpaceSyncDirection[]).map((direction) => (
            <option key={direction} value={direction}>
              {DIRECTIONS[direction].label}
            </option>
          ))}
        </select>
      </SpaceFieldRow>
      <SpaceFieldRow
        label="Change requests"
        htmlFor={crId}
        help={
          !bothWays
            ? 'Mirroring change requests needs the sync direction "Both ways", because a merge on the git host has to come back into Hexis.'
            : host
              ? `Each change request is also a ${host.request} on ${host.name}. The access token must be allowed to open ${host.request}s.`
              : 'Change requests stay in Hexis, where the access rules apply to them. The repository only receives what is merged.'
        }
      >
        <select
          id={crId}
          className={SPACE_SELECT}
          value={bothWays ? (value.crMirror ?? '') : ''}
          disabled={disabled || !bothWays}
          onChange={(e) =>
            onChange({ syncDirection: value.syncDirection, crMirror: (e.target.value || null) as SpaceCrMirror | null })
          }
        >
          <option value="">{NOT_MIRRORED}</option>
          {bothWays &&
            (Object.keys(HOSTS) as SpaceCrMirror[]).map((key) => (
              <option key={key} value={key}>
                {HOSTS[key].name}
              </option>
            ))}
        </select>
      </SpaceFieldRow>
      {host && (
        <Banner role="note" tone="wait" icon={<AlertTriangle size={14} />} className="mb-3.5">
          {`Access rules do not follow a change request to ${host.name}. Everyone who can open the repository there sees every file of a mirrored ${host.request}, including files they may not read in Hexis.`}
        </Banner>
      )}
    </>
  );
}
