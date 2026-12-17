import { Banner, Button } from '../../../shared/components';
import { cn } from '../../../lib/utils';
import type { AccessRequestRow } from '../requests.api';

/**
 * Somebody asked for access to this item — the manager's side of a request
 * for access, wherever the item lives: a plugin's page, a skill's page, or
 * the Manage access dialog of any file or folder.
 *
 * One line per request: who asks, and for what. Accept gives that person that
 * level at once; Decline closes the request.
 *
 * Naming the level is not pedantry: a request may ask for `write` or `owner`
 * rather than `read`, and "asked for access to" would hide that. It is said in
 * the caller's vocabulary, since a dialog that calls it "Can edit" everywhere
 * else must not suddenly say "write" here.
 *
 * Manage access is the third path — a manager who wants to give something
 * other than what was asked opens the dialog. Inside that dialog there is
 * nothing to link to, so `folders` is empty there and the link does not
 * render.
 */

export interface AccessRequestsBannerProps {
  /** What the item is called on the line: a plugin, a skill, a file, a folder. */
  itemName: string;
  /** Repo-relative folders for `Manage access`. Empty ⇒ no link (the dialog). */
  folders: string[];
  requests: AccessRequestRow[];
  onManage(folder: string): void;
  onAccept(request: AccessRequestRow): void;
  onDecline(request: AccessRequestRow): void;
  /** How to spell a level. Defaults to the level itself (the Library's wording). */
  verbLabel?(verb: AccessRequestRow['level']): string;
  /** What went wrong answering this request, shown on its own line. */
  errorFor?(request: AccessRequestRow): string | null | undefined;
  /** Requests being answered right now — their buttons wait. */
  busyFor?(request: AccessRequestRow): boolean;
  className?: string;
}

export function AccessRequestsBanner({
  itemName,
  folders,
  requests,
  onManage,
  onAccept,
  onDecline,
  verbLabel = (verb) => verb,
  errorFor,
  busyFor,
  className,
}: AccessRequestsBannerProps) {
  if (requests.length === 0) return null;

  return (
    <Banner role="status" tone="wait" className={cn('mb-4', className)}>
      <div className="flex flex-col gap-1.5">
        {requests.map((request, i) => {
          const note = request.note?.trim();
          const failure = errorFor?.(request);
          const busy = busyFor?.(request) ?? false;
          return (
            <div key={request.id} className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="min-w-0 flex-1">
                {`${request.requesterName} asked for access to ${itemName}: `}
                <span className="font-semibold">{verbLabel(request.level)}</span>
                {/* The requester's own words, under the line they belong to and
                    as plain text — it is someone else's writing, not markup. */}
                {note && (
                  <span className="mt-0.5 block whitespace-pre-line text-detail text-ink-muted">
                    {note}
                  </span>
                )}
                {/* A refusal belongs to the request it refused, never only to a
                    toast: this banner lives inside a dialog that has no toast
                    host, and an error shown there would simply vanish. */}
                {failure && (
                  <span role="alert" className="mt-0.5 block text-detail text-danger">
                    {failure}
                  </span>
                )}
              </span>
              <span className="flex shrink-0 items-center gap-1.5">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  aria-label={`Grant ${verbLabel(request.level)} to ${request.requesterName}`}
                  onClick={() => onAccept(request)}
                >
                  Accept
                </Button>
                <Button
                  variant="quiet"
                  size="sm"
                  disabled={busy}
                  aria-label={`Decline the request from ${request.requesterName}`}
                  onClick={() => onDecline(request)}
                >
                  Decline
                </Button>
                {/* The third path, said as a link rather than a button of its
                    own: the manager who wants something other than what was
                    asked. It closes the banner's last line. */}
                {i === requests.length - 1 &&
                  folders.map((folder) => (
                    <button
                      key={folder}
                      type="button"
                      className="ml-1 rounded-xs text-detail text-ink-muted underline underline-offset-2 hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink-muted"
                      onClick={() => onManage(folder)}
                    >
                      Manage access
                    </button>
                  ))}
              </span>
            </div>
          );
        })}
      </div>
    </Banner>
  );
}
