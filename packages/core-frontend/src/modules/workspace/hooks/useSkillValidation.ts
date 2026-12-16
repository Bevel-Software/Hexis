import { useEffect, useMemo, useState } from 'react';
import type { SkillValidationDiagnostic } from '@bevel-software/platform-shared';
import {
  isGovernedSkillPath,
  skillCounters,
  validateSkillFile,
  type SkillFieldCount,
} from '../utils/skill-validation';

/** What live skill validation holds for one edited file. */
export interface LiveSkillValidation {
  /** False while any blocking error applies: it is the save condition. */
  valid: boolean;
  errors: readonly SkillValidationDiagnostic[];
  /** Decoded counters for the bounded fields the frontmatter declares. */
  counters: SkillFieldCount[];
  /**
   * True while the text has moved and the debounce has not re-validated yet.
   * A save must wait for this to settle: judging the keystroke before the
   * parser saw it could enable a save on content nobody validated.
   */
  pending: boolean;
}

/** How long typing settles before the validator runs again. */
const VALIDATION_DEBOUNCE_MS = 300;

/**
 * Live skill validation for one edited file, on a short typing delay:
 * feedback, never an interruption: it holds no cursor, rewrites no text, and
 * clears nothing. Null when the file is not a governed SKILL.md and no skill
 * rule applies to it (`repoRelativePath` is repo-relative, kb dir stripped).
 */
export function useSkillValidation(
  repoRelativePath: string | null,
  text: string | null,
): LiveSkillValidation | null {
  const governed = repoRelativePath !== null && isGovernedSkillPath(repoRelativePath);
  // The text the validator last saw. A file that is not a skill never waits:
  // there is nothing to debounce, so its timer fires immediately.
  const [validated, setValidated] = useState(text);
  useEffect(() => {
    const timer = window.setTimeout(
      () => setValidated(text),
      governed ? VALIDATION_DEBOUNCE_MS : 0,
    );
    return () => window.clearTimeout(timer);
  }, [text, governed]);

  // The parsed verdict is memoized on the SETTLED text only: a keystroke
  // must not re-run the parser, that is what the debounce is for. `pending`
  // is derived from the live text separately, so the returned object still
  // follows every keystroke.
  const settled = useMemo(() => {
    if (!governed || repoRelativePath === null) return null;
    const result = validateSkillFile(repoRelativePath, validated ?? '');
    if (!result) return null;
    return {
      valid: result.valid,
      errors: result.errors,
      counters: skillCounters(result.values),
    };
  }, [governed, repoRelativePath, validated]);

  if (!governed || repoRelativePath === null || text === null) return null;
  return settled === null ? null : { ...settled, pending: validated !== text };
}
