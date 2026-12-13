import { useId, type ReactNode } from 'react';
import { AlertTriangle } from 'lucide-react';
import { Banner } from '../../../shared/components';
import { cn } from '../../../lib/utils';
import type { SpaceCrMirror, SpaceSyncDirection } from '../services/spaces.api';
import type { MirrorSync } from '../utils/mirror-sync';

const DIRECTIONS: Record<SpaceSyncDirection, { label: string; help: string }> = {
  hexis: {
    label: 'Edited in Hexis: the repository is a backup',
    help: 'Every edit made here is pushed to the repository. Commits made in the repository itself are not brought in.',
  },
  both: {
    label: 'Both ways: edits made in the repository come in too',
    help: 'Every edit made here is pushed to the repository, and Hexis looks at the repository every 5 minutes and brings in new commits. Nothing to set up in the repository.',
  },
};

/** Each host's name, and what it calls a change request. */
const HOSTS: Record<SpaceCrMirror, { name: string; request: string }> = {
  github: { name: 'GitHub', request: 'pull request' },
  gitlab: { name: 'GitLab', request: 'merge request' },
  'azure-devops': { name: 'Azure DevOps', request: 'pull request' },
};

const NOT_MIRRORED = 'Not mirrored (recommended)';

/** The select of a space form: the height and edge of its text fields. */
export const SPACE_SELECT =
  'h-8 w-full rounded-md border border-line-strong bg-surface px-2 text-ui text-ink disabled:cursor-not-allowed disabled:text-ink-faint';

/** The text field of a space form: one height with the selects beside it. */
export const SPACE_INPUT = 'h-8 w-full py-0';

/** "optional", said after a field's name. */
export function Optional() {
  return <span className="text-ink-faint"> optional</span>;
}

/**
 * One labelled row of a space form: the label on the left, the control and
 * its help on the right. `bad` turns the label and the help to the danger
 * colour: the field is what has to be corrected.
 */
export function SpaceFieldRow({
  label,
  htmlFor,
  help,
  bad = false,
  children,
}: {
  label: ReactNode;
  htmlFor?: string;
  help?: ReactNode;
  bad?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="mb-3.5 grid grid-cols-1 items-center gap-x-3 gap-y-1 sm:grid-cols-[150px_minmax(0,1fr)]">
      <label htmlFor={htmlFor} className={cn('text-ui', bad ? 'text-danger' : 'text-ink-muted')}>
        {label}
      </label>
      <div className="min-w-0">{children}</div>
      {help && <p className={cn('text-meta sm:col-start-2', bad ? 'text-danger' : 'text-ink-faint')}>{help}</p>}
    </div>
  );
}

/** "Sync direction": which way edits travel between Hexis and the repository. */
export function SyncDirectionField({
  value,
  onChange,
  disabled = false,
}: {
  value: SpaceSyncDirection;
  onChange(next: SpaceSyncDirection): void;
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <SpaceFieldRow label="Sync direction" htmlFor={id} help={DIRECTIONS[value].help}>
      <select
        id={id}
        className={SPACE_SELECT}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value as SpaceSyncDirection)}
      >
        {(Object.keys(DIRECTIONS) as SpaceSyncDirection[]).map((direction) => (
          <option key={direction} value={direction}>
            {DIRECTIONS[direction].label}
          </option>
        ))}
      </select>
    </SpaceFieldRow>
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
  const crId = useId();
  const bothWays = value.syncDirection === 'both';
  const host = bothWays && value.crMirror ? HOSTS[value.crMirror] : null;

  return (
    <>
      <SyncDirectionField
        value={value.syncDirection}
        disabled={disabled}
        // No mirrored change requests without "Both ways".
        onChange={(syncDirection) => onChange({ syncDirection, crMirror: syncDirection === 'both' ? value.crMirror : null })}
      />
      <SpaceFieldRow
        label="Change requests"
        htmlFor={crId}
        help={
          !bothWays
            ? 'Mirroring change requests needs the sync direction "Both ways", because a merge on the git host has to come back into Hexis.'
            : host
              ? `Each change request is also a ${host.request} on ${host.name}, one to one: same title, same text, same branch names, same state. A ${host.request} merged on ${host.name} closes the change request here as merged. The access token must be allowed to open ${host.request}s.`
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
                {`Mirrored to ${HOSTS[key].name}`}
              </option>
            ))}
        </select>
      </SpaceFieldRow>
      {host && (
        <Banner
          role="note"
          tone="wait"
          icon={<AlertTriangle size={14} className="mt-0.5 text-urgent" />}
          className="mb-3.5 px-3 py-2 text-detail sm:ml-[162px]"
        >
          {`Access rules do not follow a change request to ${host.name}. Everyone who can open the repository there sees every file of a mirrored ${host.request}, including files they may not read in Hexis.`}
        </Banner>
      )}
    </>
  );
}
