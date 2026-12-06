// UX MOCK entry: the real Deployment page on canned data, with the proposed
// "App registrations" section. The section is mounted through the page's existing
// `deploymentPanel` slot, so no product file is changed for the mock.
//
//   ?s=       the section's state (see AppRegScreen); ?s=today is the page as it ships.
//   ?v=short  the chosen design and the default: every section a closed row, the leaner section.
//   ?o=       the row that starts open: kb, sso, audit, marketplace, told or apps. A link ending #marketplace or
//             #app-registrations opens that row too.
//   ?u=       a row drawn with an edit that is not saved: audit or kb. &save=saving|saved|restart|failed is where its Save stands.
//   ?d=fresh  a deployment where little is set yet; ?d=unverified  sign-on not verified yet.
//   ?v=long   the first audited design (long page, line at the top), kept for comparison.
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import './index.css'

const params = new URLSearchParams(location.search)
const s = params.get('s') ?? 'open'
const v = params.get('v') ?? 'short'
const d = params.get('d')
const fresh = d === 'fresh'

const KB = 'knowledge-base'
const setting = (key: string, section: string, value: string | undefined, extra: Record<string, unknown> = {}) => ({
  key,
  section,
  source: value === undefined || value === '' ? 'unset' : 'stored',
  value,
  configured: value !== undefined && value !== '',
  secret: false,
  restartToApply: false,
  ...extra,
})
const SETTINGS = [
  setting('kbRepoUrl', KB, 'https://git.acme.com/acme/knowledge.git', { envVar: 'KB_REPO_URL' }),
  setting('gitToken', KB, undefined, { envVar: 'GIT_TOKEN', secret: true, configured: true, source: 'stored' }),
  setting('gitUsername', KB, 'acme-bot', { envVar: 'GIT_USERNAME' }),
  setting('kbDirName', KB, 'knowledge', { envVar: 'KB_DIR_NAME', restartToApply: true }),
  setting('knowledgeBaseDir', KB, 'KnowledgeBase', { restartToApply: true }),
  setting('skillsDir', KB, 'Skills', { restartToApply: true }),
  setting('pluginsDir', KB, 'Plugins', { restartToApply: true }),
  setting('defaultBranch', KB, 'main', { envVar: 'DEFAULT_BRANCH', restartToApply: true }),
  setting('protectedBranches', KB, 'main', { envVar: 'PROTECTED_BRANCHES', restartToApply: true }),
  setting('retireMergedBranches', KB, 'true', { envVar: 'RETIRE_MERGED_BRANCHES' }),
  setting('oidcIssuerUrl', 'sign-in', fresh ? '' : 'https://login.microsoftonline.com/acme/v2.0', { envVar: 'OIDC_ISSUER_URL' }),
  setting('oidcClientId', 'sign-in', fresh ? '' : '3c1f8e2a-acme-sso', { envVar: 'OIDC_CLIENT_ID' }),
  setting('oidcClientSecret', 'sign-in', undefined, { envVar: 'OIDC_CLIENT_SECRET', secret: true, configured: !fresh, source: fresh ? 'unset' : 'stored' }),
  setting('oidcScopes', 'sign-in', 'openid profile email', { envVar: 'OIDC_SCOPES' }),
  setting('oidcProviderLabel', 'sign-in', fresh ? '' : 'Microsoft', { envVar: 'OIDC_PROVIDER_LABEL' }),
  setting('allowedEmailDomains', 'sign-in', fresh ? '' : 'acme.com', { envVar: 'ALLOWED_EMAIL_DOMAINS', restartToApply: true }),
  setting('auditRetentionDays', 'audit', fresh ? '' : '365', { envVar: 'AUDIT_RETENTION_DAYS' }),
]

const answers: Record<string, unknown> = {
  '/api/setup/status': { complete: true, awaitingRestart: false, isAdmin: true, settings: SETTINGS, oidcVerification: fresh ? 'not-configured' : d === 'unverified' ? 'unverified' : 'verified' },
  '/api/agent/instructions': {
    header: 'This is the Acme knowledge base. Search it before answering from memory.',
    preamble: fresh ? '' : 'Acme Engineering: processes, runbooks and customer playbooks. Look here first for anything about how Acme works.',
    instructions: '',
    toolPrefixLine: '',
    toolPrefix: '',
    truncated: false,
    preambleChars: fresh ? 0 : 114,
    toolPrefixTruncated: false,
    toolPrefixChars: 0,
    unterminatedComment: false,
  },
  '/api/github-facade/registration': { registered: !fresh },
}
const realFetch = window.fetch.bind(window)
window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input), location.origin)
  if (url.pathname.startsWith('/api/')) {
    const body = answers[url.pathname]
    return new Response(JSON.stringify(body ?? {}), { status: body ? 200 : 404, headers: { 'content-type': 'application/json' } })
  }
  return realFetch(input, init)
}

const [{ DeploymentPage }, { ConfirmProvider }, { AdminContext }, { AuthContext }, { AppRegistryContext, EMPTY_REGISTRY }, { AppRegistrationsSection }, { WorkspaceContext }] =
  await Promise.all([
    import('../../../packages/core-frontend/src/modules/settings/components/DeploymentPage'),
    import('../../../packages/core-frontend/src/shared/components'),
    import('../../../packages/core-frontend/src/modules/admin'),
    import('../../../packages/core-frontend/src/modules/auth'),
    import('../../../packages/core-frontend/src/core/registry'),
    import('../../../packages/core-frontend/src/mock/AppRegistrationsSection'),
    import('../../../packages/core-frontend/src/modules/workspace'),
  ])

const user = { id: 'u1', email: 'dana.admin@acme.com', name: 'Dana Admin' }
const admin = { isAdmin: true, isAdminLoading: false, unreadCount: 0, lastSeen: null, markSeen() {}, refresh() {}, rolesBroken: false }
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const registry = s === 'today' ? EMPTY_REGISTRY : { ...EMPTY_REGISTRY, deploymentPanel: () => <AppRegistrationsSection screen={s as any} lean={v === 'short'} notice={v !== 'short'} /> }

createRoot(document.getElementById('root')!).render(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  <AuthContext.Provider value={{ user, token: 't', isLoading: false, login: async () => {}, logout() {} } as any}>
    {/* eslint-disable-next-line @typescript-eslint/no-explicit-any */}
    <AdminContext.Provider value={admin as any}>
      <AppRegistryContext.Provider value={registry}>
        <MemoryRouter>
          <ConfirmProvider>
            {/* The workspace's folder name is what lets an admin edit the description, as in the product. */}
            {/* eslint-disable-next-line @typescript-eslint/no-explicit-any */}
            <WorkspaceContext.Provider value={{ workspaceId: 'main', kbDirName: 'knowledge', fileTree: null } as any}>
              <div className="h-screen">
                <DeploymentPage />
              </div>
            </WorkspaceContext.Provider>
          </ConfirmProvider>
        </MemoryRouter>
      </AppRegistryContext.Provider>
    </AdminContext.Provider>
  </AuthContext.Provider>,
)

if (v === 'short' && s !== 'today') {
  const { shortDeploymentPage } = await import('../../../packages/core-frontend/src/mock/shortDeploymentPage')
  // What each existing section says when closed: its value, or what needs the admin.
  const save = (params.get('save') ?? undefined) as 'saving' | 'saved' | 'restart' | 'failed' | undefined
  // Each status starts with its state. What can wait says so, on every row alike.
  const statuses = {
    kb: 'Connected to git.acme.com/acme/knowledge',
    sso: fresh ? 'Optional, not set up' : d === 'unverified' ? { text: 'Microsoft, sign in once to verify', tone: 'wait' as const } : 'Microsoft, verified',
    audit: fresh ? 'Default, records kept forever' : save === 'saved' ? 'Records kept 90 days' : 'Records kept 365 days',
    marketplace: fresh ? 'Optional, off' : 'On',
    told: fresh ? 'Optional, no description of the knowledge base' : 'Includes your description of the knowledge base',
  }
  const list = (name: string) => (params.get(name) ?? '').split(',').filter(Boolean)
  // Once the page's own sections are there.
  const wait = window.setInterval(() => {
    if (!document.querySelector('[data-testid=agent-instructions-section]') || !document.querySelector('#marketplace')) return
    window.clearInterval(wait)
    // An edit that is not saved: said first, then the value still in force.
    const unsavedStatuses = {
      audit: 'Unsaved changes. Saved: records kept 365 days',
      kb: 'Unsaved changes. Saved: connected',
    }
    shortDeploymentPage({ open: list('o')[0], unsaved: list('u'), save, statuses, unsavedStatuses })
  }, 50)
}
