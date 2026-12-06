// UX MOCK entry: the real Deployment page on canned data, with the proposed
// "App registrations" section. ?s= picks the state (see AppRegScreen); ?s=today
// is the page as it is. The section is mounted through the page's existing
// `deploymentPanel` slot, so no product file is changed for the mock.
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import './index.css'

const params = new URLSearchParams(location.search)
const s = params.get('s') ?? 'open'
// ?v=lean: the leaner section on the page as it is. ?v=short: also every section as a closed row
// (?o=kb|sso|audit|marketplace|told|apps opens one). Without ?v it is the audited design.
const v = params.get('v')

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
  setting('oidcIssuerUrl', 'sign-in', 'https://login.microsoftonline.com/acme/v2.0', { envVar: 'OIDC_ISSUER_URL' }),
  setting('oidcClientId', 'sign-in', '3c1f8e2a-acme-sso', { envVar: 'OIDC_CLIENT_ID' }),
  setting('oidcClientSecret', 'sign-in', undefined, { envVar: 'OIDC_CLIENT_SECRET', secret: true, configured: true, source: 'stored' }),
  setting('oidcScopes', 'sign-in', 'openid profile email', { envVar: 'OIDC_SCOPES' }),
  setting('oidcProviderLabel', 'sign-in', 'Microsoft', { envVar: 'OIDC_PROVIDER_LABEL' }),
  setting('allowedEmailDomains', 'sign-in', 'acme.com', { envVar: 'ALLOWED_EMAIL_DOMAINS', restartToApply: true }),
  setting('auditRetentionDays', 'audit', '365', { envVar: 'AUDIT_RETENTION_DAYS' }),
]

const answers: Record<string, unknown> = {
  '/api/setup/status': { complete: true, awaitingRestart: false, isAdmin: true, settings: SETTINGS, oidcVerification: 'verified' },
  '/api/agent/instructions': {
    header: 'This is the Acme knowledge base. Search it before answering from memory.',
    preamble: 'Acme Engineering: processes, runbooks and customer playbooks. Look here first for anything about how Acme works.',
    instructions: '',
    toolPrefixLine: '',
    toolPrefix: '',
    truncated: false,
    preambleChars: 114,
    toolPrefixTruncated: false,
    toolPrefixChars: 0,
    unterminatedComment: false,
  },
  '/api/github-facade/registration': { registered: true },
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

const [{ DeploymentPage }, { ConfirmProvider }, { AdminContext }, { AuthContext }, { AppRegistryContext, EMPTY_REGISTRY }, { AppRegistrationsSection }] =
  await Promise.all([
    import('../../../packages/core-frontend/src/modules/settings/components/DeploymentPage'),
    import('../../../packages/core-frontend/src/shared/components'),
    import('../../../packages/core-frontend/src/modules/admin'),
    import('../../../packages/core-frontend/src/modules/auth'),
    import('../../../packages/core-frontend/src/core/registry'),
    import('../../../packages/core-frontend/src/mock/AppRegistrationsSection'),
  ])

const user = { id: 'u1', email: 'dana.admin@acme.com', name: 'Dana Admin' }
const admin = { isAdmin: true, isAdminLoading: false, unreadCount: 0, lastSeen: null, markSeen() {}, refresh() {}, rolesBroken: false }
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const registry = s === 'today' ? EMPTY_REGISTRY : { ...EMPTY_REGISTRY, deploymentPanel: () => <AppRegistrationsSection screen={s as any} lean={v === 'lean' || v === 'short'} notice={v !== 'short'} /> }

createRoot(document.getElementById('root')!).render(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  <AuthContext.Provider value={{ user, token: 't', isLoading: false, login: async () => {}, logout() {} } as any}>
    {/* eslint-disable-next-line @typescript-eslint/no-explicit-any */}
    <AdminContext.Provider value={admin as any}>
      <AppRegistryContext.Provider value={registry}>
        <MemoryRouter>
          <ConfirmProvider>
            <div className="h-screen">
              <DeploymentPage />
            </div>
          </ConfirmProvider>
        </MemoryRouter>
      </AppRegistryContext.Provider>
    </AdminContext.Provider>
  </AuthContext.Provider>,
)

if (v === 'short') {
  const { shortDeploymentPage } = await import('../../../packages/core-frontend/src/mock/shortDeploymentPage')
  // Once the page's own sections are there.
  const wait = window.setInterval(() => {
    if (!document.querySelector('[data-testid=agent-instructions-section]') || !document.querySelector('#marketplace')) return
    window.clearInterval(wait)
    shortDeploymentPage(params.get('o'))
  }, 50)
}
