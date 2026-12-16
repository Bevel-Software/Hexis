import {
  SKILL_COMPATIBILITY_MAX_LENGTH,
  SKILL_DESCRIPTION_MAX_LENGTH,
  SKILL_NAME_MAX_LENGTH,
  currentKbLayout,
  decodeSkillText,
  skillCodePointCount,
  validateSkillMarkdown,
  type SkillStandardValues,
  type SkillValidationDiagnostic,
  type SkillValidationResult,
} from '@bevel-software/platform-shared';

/**
 * The browser's one door into THE shared skill validator
 * (`validateSkillMarkdown`): which files it governs on this side, what the
 * decoded counters are, and how its diagnostics read as one refusal text.
 *
 * Governance mirrors the backend's skill write gate exactly: a file named
 * `SKILL.md` under the skills root (`Skills/…`) is a skill file; the plugins
 * root holds no skills, and files outside the knowledge base are nobody's
 * skill. The same content must draw the same rule codes, fields, and limits
 * in the browser and the backend, so this module adds no rule of its own.
 */

/** Whether a repo-relative path is a SKILL.md the skill validator governs. */
export function isGovernedSkillPath(repoRelativePath: string): boolean {
  const skillsDir = currentKbLayout().skillsDir;
  return repoRelativePath.startsWith(`${skillsDir}/`) && repoRelativePath.endsWith('/SKILL.md');
}

/** The folder a governed SKILL.md sits in, the name its `name` field must match. */
export function skillFolderOf(repoRelativePath: string): string {
  const folder = repoRelativePath.slice(0, repoRelativePath.length - '/SKILL.md'.length);
  return folder.slice(folder.lastIndexOf('/') + 1);
}

/**
 * Validate one file's text, or null when the file is not a governed SKILL.md
 * and no skill rule applies to it. `expectedDirectoryName` is the folder the
 * file sits in, the same input the backend gate passes.
 */
export function validateSkillFile(repoRelativePath: string, text: string): SkillValidationResult | null {
  if (!isGovernedSkillPath(repoRelativePath)) return null;
  return validateSkillMarkdown({
    text,
    expectedDirectoryName: skillFolderOf(repoRelativePath),
    path: repoRelativePath,
  });
}

/** One bounded field's decoded length against its standard limit. */
export interface SkillFieldCount {
  field: 'name' | 'description' | 'compatibility';
  label: string;
  /** Unicode code points of the decoded value, counted without trimming. */
  count: number;
  maximum: number;
}

/**
 * The decoded character counters a parsed frontmatter shows: name,
 * description, and compatibility, the three fields the standard bounds.
 * Counts are code points, and the name is counted NFKC-normalized, the same
 * way the validator judges it. `values: null` (unparseable frontmatter)
 * counts nothing: there are no decoded values to count.
 */
export function skillCounters(values: SkillStandardValues | null): SkillFieldCount[] {
  if (!values) return [];
  const counts: SkillFieldCount[] = [];
  if (values.name !== undefined) {
    counts.push({
      field: 'name',
      label: 'name',
      count: skillCodePointCount(values.name.normalize('NFKC')),
      maximum: SKILL_NAME_MAX_LENGTH,
    });
  }
  if (values.description !== undefined) {
    counts.push({
      field: 'description',
      label: 'description',
      count: skillCodePointCount(values.description),
      maximum: SKILL_DESCRIPTION_MAX_LENGTH,
    });
  }
  if (values.compatibility !== undefined) {
    counts.push({
      field: 'compatibility',
      label: 'compatibility',
      count: skillCodePointCount(values.compatibility),
      maximum: SKILL_COMPATIBILITY_MAX_LENGTH,
    });
  }
  return counts;
}

/**
 * Every error as one refusal text: the failed rule and its concrete
 * correction, per line, then the outcome. The lines name safe values and
 * counts only, never file content the reader may not see; the validator's
 * diagnostics carry no content by contract.
 */
export function describeSkillErrors(
  errors: readonly SkillValidationDiagnostic[],
  outcome: string,
): string {
  const lines = errors.map((e) => [e.message, e.correction].filter(Boolean).join(' '));
  return [...lines, outcome].join('\n');
}

/**
 * Read a skill file's bytes the way the upload will arrive: strictly UTF-8,
 * then through the shared validator with the destination folder. Early
 * feedback only, the backend always validates independently, so a pass here
 * promises nothing about the upload's outcome.
 */
export async function preflightSkillUpload(
  file: File,
  repoRelativePath: string,
): Promise<SkillValidationResult> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const decoded = decodeSkillText(bytes, repoRelativePath);
  if (!decoded.ok) return { valid: false, errors: [decoded.error], values: null };
  return validateSkillMarkdown({
    text: decoded.text,
    expectedDirectoryName: skillFolderOf(repoRelativePath),
    path: repoRelativePath,
  });
}
