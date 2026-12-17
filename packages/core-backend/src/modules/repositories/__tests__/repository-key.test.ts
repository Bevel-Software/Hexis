import { describe, expect, it } from 'vitest';
import { RepositoryRefusedError, assertRepositoryKey } from '../index.js';

describe('assertRepositoryKey', () => {
  it('takes lowercase letters, digits and inner hyphens', () => {
    for (const key of ['primary', 'a', 'team-docs', 'r2', 'a'.repeat(40)]) {
      expect(() => assertRepositoryKey(key)).not.toThrow();
    }
  });

  it('refuses anything a workspace id could not carry', () => {
    for (const key of ['', 'Docs', 'team_docs', '-docs', 'docs-', 'a b', 'a/b', 'a~b', 'a'.repeat(41)]) {
      expect(() => assertRepositoryKey(key), key).toThrow(RepositoryRefusedError);
    }
  });

  it('says which rule refused', () => {
    try {
      assertRepositoryKey('Bad Key');
      expect.unreachable();
    } catch (err) {
      expect(err).toMatchObject({ status: 400, payload: { kind: 'repository-key-invalid' } });
    }
  });
});
