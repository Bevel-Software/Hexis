import { ExternalLink } from 'lucide-react';
import { buttonClasses } from '../../../shared/components';
import { canDeepLink, claudeInstallUrl, connectorName } from '../../../shared/mcp';

/**
 * One click instead of "copy this, open claude.ai, find Settings, find
 * Connectors, find Add custom connector, paste".
 *
 * Anthropic publishes an install link that opens the add-custom-connector
 * dialog with the name and URL prefilled. It only PREFILLS — the person still
 * reviews and confirms, and Claude marks the values as having come from an
 * external link. So this is a shortcut through a menu, not a grant of
 * anything, which is why it needs no warning of its own.
 *
 * It renders nothing when the endpoint cannot possibly be reached from
 * Anthropic's side (see `canDeepLink` — plain http, localhost, private
 * ranges). That is the default configuration, not an edge case, and a bright
 * button that always fails is worse on a first-run screen than no button. The
 * surface that shows it says in its own words why there is none.
 */
export function ClaudeInstallLink({
  mcpUrl,
  className,
}: {
  mcpUrl: string;
  /**
   * Spacing belongs to the caller, ON the element — a wrapping `<div>` with a
   * margin would leave a gap behind on the surface where this renders
   * nothing.
   */
  className?: string;
}) {
  if (!canDeepLink(mcpUrl)) return null;

  return (
    <a
      href={claudeInstallUrl(mcpUrl, connectorName(mcpUrl))}
      target="_blank"
      rel="noopener noreferrer"
      className={buttonClasses({ variant: 'primary', size: 'sm', className })}
    >
      Add to Claude
      {/* Decoration: the link's own text is its accessible name, and a second
          reading of "external link" adds nothing for a screen reader. */}
      <ExternalLink size={12} className="opacity-70" aria-hidden="true" />
    </a>
  );
}
