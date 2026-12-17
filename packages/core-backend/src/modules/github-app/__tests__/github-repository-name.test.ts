import { describe, expect, it } from 'vitest';
import { githubRepositoryNameOf } from '../index.js';

describe('the GitHub repository an address names', () => {
  it('is owner and name, however the address was typed', () => {
    expect(githubRepositoryNameOf('https://github.com/acme/docs.git')).toBe('acme/docs');
    expect(githubRepositoryNameOf(' https://GitHub.com/acme/docs/ ')).toBe('acme/docs');
    expect(githubRepositoryNameOf('https://github.com/acme/docs')).toBe('acme/docs');
  });

  it('is nothing for another host, another scheme, or an address that is not a repository', () => {
    expect(githubRepositoryNameOf('https://gitlab.com/acme/docs.git')).toBeNull();
    // A host that only starts or ends like GitHub's is another host.
    expect(githubRepositoryNameOf('https://github.com.evil.example/acme/docs.git')).toBeNull();
    expect(githubRepositoryNameOf('https://notgithub.com/acme/docs.git')).toBeNull();
    expect(githubRepositoryNameOf('http://github.com/acme/docs.git')).toBeNull();
    expect(githubRepositoryNameOf('git@github.com:acme/docs.git')).toBeNull();
    expect(githubRepositoryNameOf('https://github.com/acme')).toBeNull();
    expect(githubRepositoryNameOf('https://github.com/acme/docs/tree/main')).toBeNull();
    expect(githubRepositoryNameOf('')).toBeNull();
  });
});
