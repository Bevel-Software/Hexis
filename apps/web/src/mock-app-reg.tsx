// UX MOCK entry: the real External agent access page on canned data.
// ?s=today | member | closed | closed-ok | closed-error | open | open-no-expiry | long | other | menu | extending |
//   extend-failed | extended | confirm-secret | confirm-remove | values | registering | register-failed | reveal |
//   reveal-values | reveal-other | registered | empty | error
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import './index.css'

const s = new URLSearchParams(location.search).get('s') ?? 'open'
const member = s === 'member'
if (s !== 'today' && !member) (window as unknown as { __APP_REG__: string }).__APP_REG__ = s

const HOUR = 3600_000
const now = Date.now()
const answers: Record<string, unknown> = {
  '/api/mcp/external-api-keys': [
    { id: 'k1', label: 'Nightly pipeline', kind: 'key', createdAt: now - 40 * 24 * HOUR, lastUsedAt: now - 3 * HOUR, revokedAt: null, revokedBy: null, agentPath: null },
  ],
  '/api/mcp/agent-choices': { agents: [] },
  '/api/onboarding/agent-connection': { connected: true, at: new Date(now - 2 * HOUR).toISOString(), client: 'Claude', kind: 'agent' },
  '/api/github-facade/registration': { registered: false },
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

const [{ ExternalAgentAccessPage }, { ConfirmProvider }, { AdminContext }, { AuthContext }, mcp] = await Promise.all([
  import('../../../packages/core-frontend/src/modules/toolbar/components/ExternalAgentAccessPage'),
  import('../../../packages/core-frontend/src/shared/components'),
  import('../../../packages/core-frontend/src/modules/admin'),
  import('../../../packages/core-frontend/src/modules/auth'),
  import('../../../packages/core-frontend/src/shared/mcp'),
])
mcp.configureMcpUrl('https://acme.hexis.software/api/mcp')

const user = { id: 'u1', email: 'dana.admin@acme.com', name: 'Dana Admin' }
const admin = { isAdmin: !member, isAdminLoading: false, unreadCount: 0, lastSeen: null, markSeen() {}, refresh() {}, rolesBroken: false }

createRoot(document.getElementById('root')!).render(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  <AuthContext.Provider value={{ user, token: 't', isLoading: false, login: async () => {}, logout() {} } as any}>
    {/* eslint-disable-next-line @typescript-eslint/no-explicit-any */}
    <AdminContext.Provider value={admin as any}>
      <MemoryRouter>
        <ConfirmProvider>
          <div className="h-screen">
            <ExternalAgentAccessPage />
          </div>
        </ConfirmProvider>
      </MemoryRouter>
    </AdminContext.Provider>
  </AuthContext.Provider>,
)
