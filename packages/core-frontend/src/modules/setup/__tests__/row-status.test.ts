import { describe, expect, it } from 'vitest';
import {
  auditStatus,
  knowledgeStatus,
  notSavedNote,
  retentionInForce,
  signOnStatus,
  unsavedStatus,
} from '../utils/row-status';

/** Every line of the Specification's status table, in its words. */
describe('the status of a closed row', () => {
  it('Knowledge, skills & tools: the host and path of the repository, without scheme or .git', () => {
    expect(knowledgeStatus({ address: 'https://github.com/acme/knowledge-base.git' })).toEqual({
      text: 'Connected to github.com/acme/knowledge-base',
    });
    expect(knowledgeStatus({ address: 'https://x-access-token@git.example.com:8443/acme/kb/' }).text).toBe(
      'Connected to git.example.com:8443/acme/kb',
    );
    expect(knowledgeStatus({ address: 'git@gitlab.com:acme/kb.git' }).text).toBe('Connected to gitlab.com/acme/kb');
    expect(knowledgeStatus({ githubRepository: 'acme/kb', address: '' }).text).toBe('Connected to github.com/acme/kb');
    expect(knowledgeStatus({ managed: true }).waits).toBeFalsy();
  });

  it('never names a credential written into the address', () => {
    const shown = (address: string) => knowledgeStatus({ address }).text;
    expect(shown('https://user:s3cret@git.example.com/acme/kb.git')).toBe('Connected to git.example.com/acme/kb');
    // An address no URL parser takes still never shows what precedes its `@`.
    expect(shown('https://user:s3cret@')).not.toContain('s3cret');
    expect(shown('https://user:s3cret@ bad host/acme/kb')).not.toContain('s3cret');
    // One written without a scheme parses as a URL with no host: read the same way.
    expect(shown('user:s3cret@git.example.com/acme/kb.git')).toBe('Connected to git.example.com/acme/kb');
  });

  it('Single sign-on: verified, waiting for a first sign-in, or not set up', () => {
    expect(signOnStatus('verified', 'Okta')).toEqual({ text: 'Okta, verified' });
    expect(signOnStatus('unverified', 'Okta')).toEqual({ text: 'Okta, sign in once to verify', waits: true });
    expect(signOnStatus('not-configured', 'Okta')).toEqual({ text: 'Optional, not set up' });
    expect(signOnStatus(undefined, undefined)).toEqual({ text: 'Optional, not set up' });
  });

  it('Single sign-on: set up, but the server cannot record a proof', () => {
    expect(signOnStatus('unrecordable', 'Okta')).toEqual({ text: 'Okta, verification not recorded', waits: true });
  });

  it('Single sign-on: a provider without a label is called "Single sign-on"', () => {
    expect(signOnStatus('verified', '')).toEqual({ text: 'Single sign-on, verified' });
    expect(signOnStatus('unverified', '  ').text).toBe('Single sign-on, sign in once to verify');
  });

  it('Audit log: the days kept, or the default of forever for blank or 0', () => {
    expect(auditStatus('365')).toEqual({ text: 'Records kept 365 days' });
    expect(auditStatus('90').text).toBe('Records kept 90 days');
    expect(auditStatus('').text).toBe('Default, records kept forever');
    expect(auditStatus('0').text).toBe('Default, records kept forever');
    expect(auditStatus(undefined).text).toBe('Default, records kept forever');
  });

  it('Audit log: a value the audit runtime does not read as whole days is kept forever, as it is there', () => {
    for (const raw of ['1e2', '0x10', '30.0', '-5', ' 7 days', '100000001', '9'.repeat(400)]) {
      expect(auditStatus(raw).text).toBe('Default, records kept forever');
    }
    expect(auditStatus(' 30 ').text).toBe('Records kept 30 days');
  });

  it('a row closed with an edit: a dot, and what is saved with its first letter in lower case', () => {
    expect(unsavedStatus(auditStatus('365'))).toEqual({
      text: 'Unsaved changes. Saved: records kept 365 days',
      waits: true,
    });
    expect(unsavedStatus(signOnStatus('not-configured', undefined)).text).toBe(
      'Unsaved changes. Saved: optional, not set up',
    );
  });
});

describe('what the Save bar says is not saved', () => {
  it('in a row with one field, the value still in force', () => {
    expect(notSavedNote(['Keep events for'], { inForce: retentionInForce('365') })).toBe('Not saved, still 365 days');
    expect(notSavedNote(['Keep events for'], { inForce: retentionInForce('') })).toBe('Not saved, still kept forever');
  });

  it('in a row with several, the edited field, and how many more', () => {
    expect(notSavedNote(['Access token'], null)).toBe('Not saved: "Access token"');
    expect(notSavedNote(['Access token', 'Main branch', 'Folder name'], null)).toBe(
      'Not saved: "Access token" and 2 more',
    );
  });
});
