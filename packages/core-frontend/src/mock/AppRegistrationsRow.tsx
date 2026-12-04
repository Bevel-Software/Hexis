import { useId, useState } from 'react';
import { Banner, Button, IconButton, MenuItem, MenuPanel, TextField } from '../shared/components';
import { Dialog } from '../shared/components/Dialog';
import { MoreRow, SnippetBlock } from '../shared/mcp';
import { SegmentedChoice } from '../modules/onboarding/components/SegmentedChoice';

/**
 * UX MOCK, not product code: the "App registrations" row proposed for the
 * External agent access page (admins only). Static data, no API calls. The
 * screen to show comes from `window.__APP_REG__`.
 */

export type AppRegScreen =
  | 'closed'
  | 'closed-ok'
  | 'open'
  | 'other'
  | 'menu'
  | 'extended'
  | 'reveal'
  | 'empty'
  | 'error';

type SecretState = 'ok' | 'soon' | 'expired';

interface Registration {
  id: string;
  name: string;
  registered: string;
  people: string;
  lastUsed: string;
  secret: SecretState;
  /** What the row says about its secret, in words. */
  secretLine: string;
}

const SAMPLE: Registration[] = [
  {
    id: 'a',
    name: 'Acme Copilot',
    registered: '30 Oct',
    people: '14 people signed in',
    lastUsed: 'Last used 24 Nov',
    secret: 'expired',
    secretLine: 'Secret expired 29 Nov, sign-ins fail',
  },
  {
    id: 'b',
    name: 'Copilot for Sales (test)',
    registered: '16 Nov',
    people: '2 people signed in',
    lastUsed: 'Last used 2h ago',
    secret: 'soon',
    secretLine: 'Secret expires in 12 days',
  },
  {
    id: 'c',
    name: 'Langdock',
    registered: '2 Sep',
    people: '31 people signed in',
    lastUsed: 'Last used 5 min ago',
    secret: 'ok',
    secretLine: 'Secret expires 2 Sep 2027',
  },
];

const HINT = 'text-detail leading-normal text-ink-muted';
const SECRET_TONE: Record<SecretState, string> = {
  ok: '',
  soon: 'font-medium text-wait',
  expired: 'font-medium text-danger',
};

type Kind = 'copilot' | 'other';

export function AppRegistrationsRow({ screen }: { screen: AppRegScreen }) {
  const titleId = useId();
  const [kind, setKind] = useState<Kind>(screen === 'other' ? 'other' : 'copilot');
  const [name, setName] = useState('');

  const rows: Registration[] =
    screen === 'empty' || screen === 'error'
      ? []
      : screen === 'extended'
        ? SAMPLE.map((r) =>
            r.id === 'a' ? { ...r, secret: 'ok' as const, secretLine: 'Secret expires 4 Dec 2027' } : r,
          )
        : screen === 'closed-ok'
          ? SAMPLE.map((r) => ({ ...r, secret: 'ok' as const, secretLine: 'Secret expires 2 Sep 2027' }))
          : SAMPLE;

  const expired = rows.filter((r) => r.secret === 'expired').length;
  const soon = rows.filter((r) => r.secret === 'soon').length;
  // The closed row already says when something needs the admin: the worst state wins.
  const status =
    screen === 'error' ? (
      'Could not load'
    ) : expired > 0 ? (
      <span className="font-medium text-danger">
        {expired} secret{expired > 1 ? 's' : ''} expired
      </span>
    ) : soon > 0 ? (
      <span className="font-medium text-wait">
        {soon} secret{soon > 1 ? 's' : ''} expire{soon > 1 ? '' : 's'} soon
      </span>
    ) : (
      rows.length > 0 && `${rows.length} active`
    );

  const open = screen !== 'closed' && screen !== 'closed-ok';

  return (
    <>
      <MoreRow
        variant="card"
        group="access-rows"
        className="mt-3"
        data-testid="app-registrations-row"
        aria-labelledby={titleId}
        open={open}
        summary={
          <>
            <span id={titleId}>App registrations</span>
            <span className="ml-auto text-meta font-normal text-ink-muted">{status}</span>
          </>
        }
      >
        <p className={HINT}>For agents that ask for a client ID and secret, such as Microsoft Copilot.</p>

        <SegmentedChoice
          label="Which agent the registration is for"
          className="mt-3"
          options={[
            { id: 'copilot', label: 'Microsoft Copilot' },
            { id: 'other', label: 'Another agent' },
          ]}
          value={kind}
          onChange={setKind}
        />
        <div className="mt-3 flex items-center gap-2">
          <TextField
            aria-label="Name of the new registration"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Name, e.g. Acme Copilot"
            className="py-[7px]"
          />
          {/* Only another agent needs it said: Copilot's redirect address is always the same. */}
          {kind === 'other' && (
            <TextField
              aria-label="Redirect address of the agent"
              placeholder="Redirect address, https://…"
              className="py-[7px]"
              defaultValue=""
            />
          )}
          <Button className="flex-none">Register</Button>
        </div>

        {screen === 'error' && (
          <Banner tone="danger" role="alert" className="mt-3">
            <div className="flex items-center justify-between gap-3">
              <span>Could not load the app registrations.</span>
              <Button size="tiny" className="flex-none">
                Retry
              </Button>
            </div>
          </Banner>
        )}

        {rows.length > 0 && (
          <ul className="mt-3 divide-y divide-line rounded-md border border-line" aria-label="App registrations">
            {rows.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5">
                {/* On a phone the actions drop under the text, so a name is never cut for a button. */}
                <div className="min-w-0 flex-1 basis-[220px]">
                  <div className="text-ui font-medium text-ink">
                    {r.name}
                  </div>
                  <div className="text-meta text-ink-muted">
                    <span className={SECRET_TONE[r.secret]}>{r.secretLine}</span> · {r.people} · {r.lastUsed}
                  </div>
                </div>
                {/* One fix where a secret is running out or has run out; everything else is in the menu. */}
                <div className="ml-auto flex flex-none items-center gap-3">
                {r.secret !== 'ok' && <Button size="sm">Extend 1 year</Button>}
                <div className="relative flex-none">
                  <IconButton
                    aria-label={`More actions for ${r.name}`}
                    aria-haspopup="menu"
                    aria-expanded={screen === 'menu' && r.id === 'b'}
                    active={screen === 'menu' && r.id === 'b'}
                  >
                    <span aria-hidden className="text-strong leading-none">
                      ⋯
                    </span>
                  </IconButton>
                  {screen === 'menu' && r.id === 'b' && (
                    <div className="absolute right-0 top-[calc(100%+5px)] z-40">
                      <MenuPanel role="menu" aria-label={`More actions for ${r.name}`} className="min-w-[188px]">
                        <MenuItem role="menuitem">New secret…</MenuItem>
                        <MenuItem role="menuitem">Show setup values</MenuItem>
                        <MenuItem role="menuitem" tone="danger">
                          Remove…
                        </MenuItem>
                      </MenuPanel>
                    </div>
                  )}
                </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </MoreRow>

      <Dialog
        open={screen === 'reveal'}
        onClose={() => {}}
        title="Save this secret now"
        size="xl"
        busy
        hideClose
        footer={<Button variant="primary">Done: I’ve saved it</Button>}
      >
        <div className="space-y-3">
          <p className={HINT}>The secret is shown only now. Paste these into Copilot’s OAuth settings.</p>
          <SnippetBlock label="Client ID" value="7f3a2c1e-58b4-4d0a-9c6e-2b1f0e9d4a77" copyLabel="Copy client ID" rows={1} />
          <SnippetBlock
            label="Client secret"
            value="hxs_Qm9yZy1hY21lLWNvcGlsb3Q4ZjFjOWUwMmFi"
            copyLabel="Copy client secret"
            rows={1}
          />
          <SnippetBlock
            label="Authorization URL"
            value="https://acme.hexis.software/authorize"
            copyLabel="Copy authorization URL"
            rows={1}
          />
          <SnippetBlock
            label="Token URL and refresh URL"
            value="https://acme.hexis.software/token"
            copyLabel="Copy token URL"
            rows={1}
          />
          <SnippetBlock label="Scope" value="mcp" copyLabel="Copy scope" rows={1} />
        </div>
      </Dialog>
    </>
  );
}
