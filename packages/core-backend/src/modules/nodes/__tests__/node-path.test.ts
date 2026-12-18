import { describe, expect, it } from 'vitest';
import { NodeRefusedError, assertNodePath, nodePathProblem } from '../index.js';

describe('nodePathProblem', () => {
  it('takes a path as git names a file in a tree', () => {
    for (const path of ['Plan.md', 'a/b/c.md', '.hidden/x', 'with space/ü.md', 'a..b/c']) {
      expect(nodePathProblem(path), path).toBeNull();
    }
  });

  it('says what is wrong with anything else', () => {
    expect(nodePathProblem('')).toMatch(/empty/);
    expect(nodePathProblem('/abs.md')).toMatch(/starts with a slash/);
    expect(nodePathProblem('dir/')).toMatch(/ends with a slash/);
    expect(nodePathProblem('a\\b.md')).toMatch(/backslash/);
    for (const path of ['a//b', 'a/./b', 'a/../b', '..', '.']) expect(nodePathProblem(path), path).toMatch(/part/);
  });
});

describe('assertNodePath', () => {
  it('throws a refusal a route can answer with', () => {
    expect(() => assertNodePath('ok/file.md')).not.toThrow();
    try {
      assertNodePath('../escape');
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(NodeRefusedError);
      expect(err).toMatchObject({ status: 400, payload: { kind: 'node-path-invalid' } });
    }
  });
});
