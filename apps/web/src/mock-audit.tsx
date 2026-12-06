// UX MOCK entry: the real Audit log page on canned data, with the proposed
// "Admin actions" row placed above its list for admins. No product file is changed.
//
//   ?s=  today | closed | closed-empty | open | empty | error | many | member
import { createPortal } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { useEffect, useState } from 'react'
import { MemoryRouter } from 'react-router-dom'
import './index.css'

const params = new URLSearchParams(location.search)
const s = params.get('s') ?? 'closed'
const member = s === 'member'

const now = Date.now()
const H = 3600_000
const D = 24 * H
const person = (id: string, name: string) => ({ id, email: `${name.toLowerCase().replace(' ', '.')}@acme.com`, name })
const dana = person('u1', 'Dana Admin')
const sam = person('u2', 'Sam Ops')
const kim = person('u3', 'Kim Sales')
const principals = [
  { kind: 'agent', id: 'a1', label: 'Claude', createdAt: now - 40 * D, lastUsedAt: now - 20 * 60_000, revokedAt: null, revokedBy: null, eventCount: 1284, user: dana },
  { kind: 'key', id: 'k1', label: 'CI pipeline', keyKind: 'key', createdAt: now - 70 * D, lastUsedAt: now - 5 * H, revokedAt: null, revokedBy: null, eventCount: 312, user: dana },
  { kind: 'agent', id: 'a2', label: 'Acme Copilot', createdAt: now - 12 * D, lastUsedAt: now - 2 * H, revokedAt: null, revokedBy: null, eventCount: 96, user: sam },
  { kind: 'agent', id: 'a3', label: 'Claude', createdAt: now - 25 * D, lastUsedAt: now - 1 * D, revokedAt: null, revokedBy: null, eventCount: 540, user: sam },
  { kind: 'agent', id: 'a4', label: 'Acme Copilot', createdAt: now - 11 * D, lastUsedAt: now - 3 * H, revokedAt: null, revokedBy: null, eventCount: 41, user: kim },
  { kind: 'page', id: 'p1', label: 'Dashboards/Pipeline.html', createdAt: now - 6 * D, lastUsedAt: now - 2 * D, revokedAt: null, revokedBy: null, eventCount: 18, user: kim },
]

const realFetch = window.fetch.bind(window)
window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input), location.origin)
  if (url.pathname === '/api/audit/principals') {
    const mine = member ? principals.filter((p) => p.user.id === kim.id) : principals
    return new Response(JSON.stringify({ principals: mine }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  if (url.pathname.startsWith('/api/')) return new Response('{}', { status: 404, headers: { 'content-type': 'application/json' } })
  return realFetch(input, init)
}

const [{ AuditLogPage }, { AdminContext }, { AuthContext }, { AdminActionsRow }] = await Promise.all([
  import('../../../packages/core-frontend/src/modules/audit/components/AuditLogPage'),
  import('../../../packages/core-frontend/src/modules/admin'),
  import('../../../packages/core-frontend/src/modules/auth'),
  import('../../../packages/core-frontend/src/mock/AdminActionsRow'),
])

const user = member ? kim : dana
const admin = { isAdmin: !member, isAdminLoading: false, unreadCount: 0, lastSeen: null, markSeen() {}, refresh() {}, rolesBroken: false }

// The row sits right under the page's opening line, above the counts and the list.
function Placed() {
  const [slot, setSlot] = useState<HTMLElement | null>(null)
  useEffect(() => {
    const timer = window.setInterval(() => {
      const intro = document.querySelector('.space-y-4 > p')
      if (!intro) return
      window.clearInterval(timer)
      const node = document.createElement('div')
      intro.after(node)
      setSlot(node)
    }, 50)
    return () => window.clearInterval(timer)
  }, [])
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return slot ? createPortal(<AdminActionsRow screen={s as any} />, slot) : null
}

createRoot(document.getElementById('root')!).render(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  <AuthContext.Provider value={{ user, token: 't', isLoading: false, login: async () => {}, logout() {} } as any}>
    {/* eslint-disable-next-line @typescript-eslint/no-explicit-any */}
    <AdminContext.Provider value={admin as any}>
      <MemoryRouter>
        <div className="h-screen">
          <AuditLogPage />
        </div>
        {s !== 'today' && !member && <Placed />}
      </MemoryRouter>
    </AdminContext.Provider>
  </AuthContext.Provider>,
)
