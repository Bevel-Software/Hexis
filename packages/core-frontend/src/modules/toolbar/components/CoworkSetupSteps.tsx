import { SnippetBlock } from '../../../shared/mcp';
import { marketplaceGitUrl } from '../../../shared/marketplace-url';
import { ClaudeMarketplaceCarousel } from './ClaudeMarketplaceCarousel';
import { Prose } from './setup-step-parts';
import { deploymentHost } from './deployment-address';

/**
 * How a person installs this deployment's skills as plugins in Cowork and on
 * claude.ai: the SAME tutorial for everyone, admin or not.
 *
 * Registering the deployment with a Claude organization is not a step anyone
 * takes from here: it lives in the Marketplace section of Deployment
 * configuration. Whether it happened decides only whether this tutorial is
 * offered, and that is the page's call, made from its one read of the
 * registration (`useMarketplaceRegistration`): External agent access opens
 * these steps only on a registered deployment, since on any other their first
 * screen would list no deployment.
 */
export function CoworkSetupSteps() {
  return (
    <div className="space-y-3">
      <Prose>
        Cowork and claude.ai install marketplaces only from GitHub, or from a GitHub Enterprise
        Server your Claude organization has registered. This deployment answers as one. An admin
        here registers it once. If the first step does not list this deployment, ask an admin to
        register it.
      </Prose>
      <SnippetBlock label="Marketplace URL" value={marketplaceGitUrl()} copyLabel="Copy: Marketplace URL" />
      <ClaudeMarketplaceCarousel host={deploymentHost()} />
    </div>
  );
}
