import { ExternalLink } from 'lucide-react';
import { buttonClasses } from '../../../shared/components';
import { canDeepLink, chatgptInstallUrl } from '../../../shared/mcp';

/**
 * The ChatGPT counterpart of `ClaudeInstallLink`, with one honest
 * difference. Claude's link PREFILLS the connector; ChatGPT publishes no
 * such link, so this one only opens ChatGPT's settings. The person still
 * opens Plugins, turns on Developer Mode, presses Create, types the name and
 * pastes the URL. It is a shortcut through a menu nobody finds on the first
 * try, not a grant of anything, which is why it carries no warning.
 *
 * `AgentClientPicker` is its one surface: it renders the link after the
 * address to paste, and the name to type is in that option's "Step by step"
 * row.
 *
 * Same gate as the Claude link: ChatGPT fetches the server from OpenAI's
 * infrastructure, so an endpoint Anthropic could not reach (plain http,
 * localhost, private ranges, see `canDeepLink`) is one OpenAI cannot reach
 * either, and a button that opens a dialog you cannot complete is worse than
 * none. Where it renders nothing, the picker says in one line why.
 */
export function ChatGptInstallLink({
  mcpUrl,
  className,
}: {
  mcpUrl: string;
  /** Spacing belongs to the caller, ON the element — see `ClaudeInstallLink`. */
  className?: string;
}) {
  if (!canDeepLink(mcpUrl)) return null;

  return (
    <a
      href={chatgptInstallUrl()}
      target="_blank"
      rel="noopener noreferrer"
      className={buttonClasses({ variant: 'outline', size: 'sm', className })}
    >
      Open ChatGPT
      {/* Decoration: the link's own text is its accessible name. */}
      <ExternalLink size={12} className="opacity-70" aria-hidden="true" />
    </a>
  );
}
