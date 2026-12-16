import { describe, it, expect, vi, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useSkillValidation } from '../useSkillValidation';

/**
 * Count the parser's runs without replacing its verdicts: the shared
 * validator is wrapped, not stubbed, so what passes here is what the app
 * judges with.
 */
const parserRuns = vi.hoisted(() => ({ count: 0 }));
vi.mock('@bevel-software/platform-shared', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@bevel-software/platform-shared')>();
  return {
    ...actual,
    validateSkillMarkdown: (
      input: Parameters<typeof actual.validateSkillMarkdown>[0],
    ) => {
      parserRuns.count += 1;
      return actual.validateSkillMarkdown(input);
    },
  };
});

const VALID_SKILL = [
  '---',
  'name: newsletter',
  'description: Drafts the Friday newsletter for review.',
  '---',
  '# Newsletter drafter',
].join('\n');

afterEach(() => {
  vi.useRealTimers();
  parserRuns.count = 0;
  vi.restoreAllMocks();
});

describe('useSkillValidation', () => {
  it('parses the settled text, not every keystroke', async () => {
    vi.useFakeTimers();
    const invalid = VALID_SKILL.replace(
      'description: Drafts the Friday newsletter for review.\n',
      '',
    );
    const { result, rerender } = renderHook(
      ({ text }) => useSkillValidation('Skills/newsletter/SKILL.md', text),
      { initialProps: { text: VALID_SKILL } },
    );
    // Mount: the first text is settled from the start, one parse.
    expect(parserRuns.count).toBe(1);
    expect(result.current?.valid).toBe(true);

    // An edit moves the live text to a skill that breaks the rules: the
    // verdict goes stale (pending) but the parser must NOT run again until
    // the typing settles.
    rerender({ text: invalid });
    expect(parserRuns.count).toBe(1);
    expect(result.current?.pending).toBe(true);

    // The debounce settles: one further parse, of the settled text, and the
    // verdict must follow the edited buffer, not the one from mount.
    await act(async () => {
      vi.advanceTimersByTime(300);
    });
    expect(parserRuns.count).toBe(2);
    expect(result.current?.pending).toBe(false);
    expect(result.current?.valid).toBe(false);
    expect(result.current?.errors.some((d) => d.field === 'description')).toBe(true);
  });

  it('returns nothing for a file the skill validator does not govern', () => {
    const { result } = renderHook(() => useSkillValidation('Knowledge/Foo.md', '# notes'));
    expect(result.current).toBeNull();
  });

  it('refuses an invalid skill once the check settles', async () => {
    vi.useFakeTimers();
    const invalid = VALID_SKILL.replace('description: Drafts the Friday newsletter for review.\n', '');
    const { result } = renderHook(() =>
      useSkillValidation('Skills/newsletter/SKILL.md', invalid),
    );
    await act(async () => {
      vi.advanceTimersByTime(300);
    });
    expect(result.current?.valid).toBe(false);
    expect(result.current?.errors.some((d) => d.field === 'description')).toBe(true);
  });
});
