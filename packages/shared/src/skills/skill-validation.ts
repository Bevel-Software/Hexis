/**
 * THE Agent Skills validator: one in-house, browser-safe check of a SKILL.md
 * against the Agent Skills specification (https://agentskills.io/specification).
 * The backend and the browser both call this one implementation, so the same
 * content always draws the same rule codes, fields, and limits.
 *
 * It answers for ONE decoded text plus the folder name the file sits in, and
 * it is stateless. It contains blocking errors only: no warning channel, no
 * grace period. Author/version conventions, unresolved tool names, recommended
 * body size, and accepted extension fields are deliberately NOT rules here:
 * they are not Agent Skills failures.
 *
 * Frontmatter is parsed with the `yaml` package (`parseDocument`, node types,
 * source positions), never with `String(value)` coercion: a plain `123` is a
 * number, not the string "123", and a YAML sequence is not an `allowed-tools`
 * string. Counts are Unicode code points. Names are compared NFKC-normalized.
 * Nothing here rewrites stored text.
 */

/**
 * THE fence rule and the ONE `---` splitter, reused so this validator can
 * never judge a fence differently from the access model and the catalog.
 */
import { extractFrontmatter, isFrontmatterFence } from '../workspace/frontmatter.js';
import { isAlias, isMap, isScalar, isSeq, parseDocument, type Scalar } from 'yaml';

/** The standard `name` limit, in Unicode code points. */
export const SKILL_NAME_MAX_LENGTH = 64;
/** The standard `description` limit, in Unicode code points. */
export const SKILL_DESCRIPTION_MAX_LENGTH = 1024;
/** The standard `compatibility` limit, in Unicode code points. */
export const SKILL_COMPATIBILITY_MAX_LENGTH = 500;

/** One blocking skill-validation error. */
export interface SkillValidationDiagnostic {
  /**
   * The file the error is about, when the caller knows one. The validator
   * fills it only from the input's `path`.
   */
  readonly path?: string;
  /** The frontmatter field (`name`, `description`, …) or `frontmatter` for structure errors. */
  readonly field: string;
  /** The stable rule code, e.g. `description.length`: the same code in the browser and the backend. */
  readonly code: string;
  /** The failed rule, in plain language, with safe actual values or counts. */
  readonly message: string;
  /** A concrete correction the author can apply. */
  readonly correction: string;
  /** The safe actual value or count, when one applies. */
  readonly actual?: string;
  /** The permitted maximum, for length errors. */
  readonly maximum?: number;
  /** 1-based line of the offense in the SKILL.md text, when known. */
  readonly line?: number;
  /** 1-based column of the offense in the SKILL.md text, when known. */
  readonly column?: number;
}

/** The decoded standard frontmatter values of a SKILL.md. */
export interface SkillStandardValues {
  name?: string;
  description?: string;
  license?: string;
  compatibility?: string;
  /** The `metadata` mapping, when it is a mapping of string keys to string values. */
  metadata?: Record<string, string>;
  /** The `allowed-tools` value as the skill declares it: one space-separated string. */
  allowedTools?: string;
}

export interface SkillValidationResult {
  /** True when no blocking error applies. */
  readonly valid: boolean;
  /** Every blocking error, all independently checkable ones included. */
  readonly errors: readonly SkillValidationDiagnostic[];
  /**
   * The decoded standard values, when the frontmatter parsed well enough to
   * read fields. Null when the frontmatter is missing, unclosed, malformed,
   * has duplicate keys, or is not one mapping: a partially valid answer
   * would dress an unparseable skill as a readable one.
   */
  readonly values: SkillStandardValues | null;
}

export interface SkillValidationInput {
  /** The decoded UTF-8 text of the whole SKILL.md. */
  readonly text: string;
  /**
   * The folder name the SKILL.md sits in, for the name-matching rule. Omit or
   * pass null when the destination folder is not known (a proposal not yet
   * placed); the mismatch rule is skipped then, not relaxed.
   */
  readonly expectedDirectoryName?: string | null;
  /** The file path named in every diagnostic. */
  readonly path?: string;
}

/** The stable rule codes a skill can fail. One spelling per concept. */
export const SkillErrorCode = {
  frontmatterMissing: 'frontmatter.missing',
  frontmatterUnclosed: 'frontmatter.unclosed',
  frontmatterUtf8: 'frontmatter.utf8',
  frontmatterMapping: 'frontmatter.mapping',
  yamlParse: 'yaml.parse',
  yamlDuplicateKey: 'yaml.duplicate-key',
  inputSafety: 'input-safety',
  /** A candidate could not be READ at all (I/O, permission, not-a-file): an operational failure, distinct from invalid content. */
  operationalReadFailed: 'operational.read-failed',
  nameRequired: 'name.required',
  nameType: 'name.type',
  nameLength: 'name.length',
  namePattern: 'name.pattern',
  nameDirectoryMismatch: 'name.directory-mismatch',
  descriptionRequired: 'description.required',
  descriptionType: 'description.type',
  descriptionWhitespace: 'description.whitespace',
  descriptionLength: 'description.length',
  licenseType: 'license.type',
  compatibilityType: 'compatibility.type',
  compatibilityWhitespace: 'compatibility.whitespace',
  compatibilityLength: 'compatibility.length',
  metadataType: 'metadata.type',
  metadataKeyType: 'metadata.key-type',
  metadataValueType: 'metadata.value-type',
  allowedToolsType: 'allowed-tools.type',
} as const;

/**
 * The lowercase Unicode letters and numbers a standard name may use. The
 * written specification's name-field section permits Unicode lowercase
 * alphanumeric characters; this follows that sentence. The pattern also
 * carries the no-leading, no-trailing, no-consecutive-hyphen rule.
 */
const NAME_PATTERN = /^[\p{Ll}\p{Lo}\p{Nd}]+(-[\p{Ll}\p{Lo}\p{Nd}]+)*$/u;

/** Characters of `s`, counted as Unicode code points, not UTF-16 units. */
export function skillCodePointCount(s: string): number {
  let n = 0;
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  for (const _ of s) n += 1;
  return n;
}

/**
 * Decode skill bytes as UTF-8, refusing anything UTF-8 cannot read. The byte
 * adapter of the text validator: an upload or an archive entry that is not
 * valid UTF-8 cannot be a valid SKILL.md, and decoding it leniently would
 * validate a different text than the one on disk.
 */
export function decodeSkillText(
  bytes: Uint8Array,
  path?: string,
): { ok: true; text: string } | { ok: false; error: SkillValidationDiagnostic } {
  try {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes);
    return { ok: true, text };
  } catch {
    return {
      ok: false,
      error: {
        ...(path !== undefined ? { path } : {}),
        field: 'frontmatter',
        code: SkillErrorCode.frontmatterUtf8,
        message: 'The file is not valid UTF-8 text, so it cannot be a SKILL.md.',
        correction: 'Save the file as UTF-8 text and upload it again.',
      },
    };
  }
}

/**
 * Validate one SKILL.md. Blocking errors only; `valid` is false when `errors`
 * is not empty. Never throws on content: malformed YAML, duplicate keys,
 * hostile aliases, and unreadable bytes are diagnostics, not crashes.
 */
export function validateSkillMarkdown(input: SkillValidationInput): SkillValidationResult {
  const { text } = input;
  const withPath = (): Pick<SkillValidationDiagnostic, 'path'> =>
    input.path === undefined ? {} : { path: input.path };
  // Every offset the parser reports is relative to the frontmatter slice;
  // adding the offset after the opening fence line puts it in the file.
  const sliceBase = text.indexOf('\n') + 1;
  const at = (sliceOffset: number | undefined): { line?: number; column?: number } => {
    if (sliceOffset === undefined) return {};
    const offset = sliceBase + sliceOffset;
    if (sliceOffset < 0 || offset > text.length) return {};
    let line = 1;
    let lineStart = 0;
    for (let i = 0; i < offset; i++) {
      if (text[i] === '\n') {
        line += 1;
        lineStart = i + 1;
      }
    }
    return { line, column: offset - lineStart + 1 };
  };
  const errors: SkillValidationDiagnostic[] = [];

  const split = extractFrontmatter(text);
  if (split === null) {
    const firstLineEnd = text.indexOf('\n');
    const firstLine = text.slice(0, firstLineEnd === -1 ? text.length : firstLineEnd).replace(/\r$/, '');
    const missing = !isFrontmatterFence(firstLine);
    errors.push({
      ...withPath(),
      field: 'frontmatter',
      code: missing ? SkillErrorCode.frontmatterMissing : SkillErrorCode.frontmatterUnclosed,
      message: missing
        ? 'A SKILL.md must start with a YAML frontmatter block.'
        : 'The frontmatter block is not closed, so no frontmatter can be read.',
      correction: missing
        ? "Start the file with '---', write the frontmatter below it, and close it with another '---' line."
        : "Close the frontmatter with a line that contains only '---'.",
    });
    return { valid: false, errors, values: null };
  }

  const doc = parseDocument(split.frontmatter);
  // The parser is the authority on duplicate keys: it checks uniqueness
  // while composing, at every depth and inside sequences. The node walk only
  // NAMES the repeated keys; a parser-seen duplicate the bounded walk cannot
  // reach is reported from the parser instead, never skipped.
  const duplicateErrors = doc.errors.filter((e) => e.code === 'DUPLICATE_KEY');
  for (const e of doc.errors) {
    if (e.code === 'DUPLICATE_KEY') continue;
    errors.push({
      ...withPath(),
      ...at(e.pos?.[0]),
      field: 'frontmatter',
      code: SkillErrorCode.yamlParse,
      message: `The frontmatter is not valid YAML: ${firstLineOf(e.message)}`,
      correction: "Fix the YAML syntax at the named line. Write every field as a 'key: value' line.",
    });
  }

  const content = doc.contents;
  const notAMapping = !isMap(content);
  const duplicates = notAMapping ? [] : duplicateKeys(content);
  for (const e of duplicateErrors.slice(duplicates.length)) {
    errors.push({
      ...withPath(),
      ...at(e.pos?.[0]),
      field: 'frontmatter',
      code: SkillErrorCode.yamlDuplicateKey,
      message: 'A key is repeated in the frontmatter, deeper than the walk that names keys reaches.',
      correction: 'Keep one entry per key in the frontmatter.',
    });
  }
  if (doc.errors.length > 0 || notAMapping || duplicates.length > 0) {
    if (!notAMapping && isMap(content)) {
      for (const d of duplicates) {
        errors.push({
          ...withPath(),
          ...at(d.offset),
          field: 'frontmatter',
          code: SkillErrorCode.yamlDuplicateKey,
          message: `The key '${d.key}' appears more than once in the frontmatter.`,
          correction: `Keep one '${d.key}' entry and delete the others.`,
        });
      }
    }
    if (notAMapping && doc.errors.length === 0) {
      errors.push({
        ...withPath(),
        field: 'frontmatter',
        code: SkillErrorCode.frontmatterMapping,
        message: content === null || content === undefined
          ? 'The frontmatter is empty, so it is not a mapping of skill fields.'
          : 'The frontmatter must be one YAML mapping.',
        correction: "Write the fields as 'key: value' lines between the '---' fences.",
      });
    }
    return { valid: false, errors, values: null };
  }

  // The node walk: type checks with source positions. An alias is resolved
  // once, to the node it names: resolution returns the anchor node without
  // copying, so an alias bomb expands nothing; the type checks refuse
  // anything that is not a string scalar.
  const values: SkillStandardValues = {};
  const fieldError = (
    field: string,
    code: string,
    message: string,
    correction: string,
    sliceOffset: number | undefined,
    extra?: { actual?: string; maximum?: number },
  ): void => {
    errors.push({
      ...withPath(),
      ...at(sliceOffset),
      field,
      code,
      message,
      correction,
      ...(extra ?? {}),
    });
  };

  /**
   * The node a field holds, with one alias resolved to the node it names.
   * Undefined when the alias names nothing: an input-safety diagnostic, not
   * a type error.
   */
  const resolveNode = (node: unknown): { node: unknown; aliasSource?: string } | undefined => {
    if (!isAlias(node)) return { node };
    try {
      const resolved = node.resolve(doc);
      return resolved === undefined || resolved === null ? undefined : { node: resolved, aliasSource: node.source };
    } catch {
      return undefined;
    }
  };

  /**
   * The string value a standard field holds, or why it holds none. An alias
   * that names nothing is reported HERE, as input-safety, so every field
   * answers it with the same code. A null value counts as absent only when
   * `nullIsType` is false: for required fields, where an empty value means
   * the field was never written; optional fields must carry their type when
   * present, so `license: null` is a type error, not a missing license.
   */
  const stringScalar = (
    node: unknown,
    field: string,
    nullIsType = false,
  ): { node: Scalar; value: string } | 'absent' | 'not-string' | 'alias-unresolved' => {
    let resolved: unknown = node;
    if (isAlias(node)) {
      const target = resolveNode(node);
      if (target === undefined) {
        fieldError(field, SkillErrorCode.inputSafety,
          `The field '${field}' uses the alias '${node.source}' that does not resolve.`,
          'Write the value out directly instead of an alias.',
          rangeStart(node));
        return 'alias-unresolved';
      }
      resolved = target.node;
    }
    if (resolved === null || resolved === undefined) return nullIsType ? 'not-string' : 'absent';
    if (isScalar(resolved) && (resolved.value === null || resolved.value === undefined))
      return nullIsType ? 'not-string' : 'absent';
    if (!isScalar(resolved) || typeof resolved.value !== 'string') return 'not-string';
    return { node: resolved, value: resolved.value };
  };

  for (const item of content.items) {
    if (!isScalar(item.key) || typeof item.key.value !== 'string') continue;
    const key: string = item.key.value;
    switch (key) {
      case 'name': {
        const scalar = stringScalar(item.value, 'name');
        if (scalar === 'not-string') {
          fieldError('name', SkillErrorCode.nameType,
            "The 'name' field must be a string.",
            "Write the name as plain text, for example 'name: weekly-report'.",
            rangeStart(item.value));
          break;
        }
        if (scalar === 'absent') {
          fieldError('name', SkillErrorCode.nameRequired,
            "The 'name' field is required.",
            "Add a 'name' written as plain text, for example 'name: weekly-report'.",
            rangeStart(item.value));
          break;
        }
        if (scalar === 'alias-unresolved') break;
        values.name = scalar.value;
        const normalized = scalar.value.normalize('NFKC');
        if (skillCodePointCount(normalized) > SKILL_NAME_MAX_LENGTH) {
          fieldError('name', SkillErrorCode.nameLength,
            `The 'name' must be at most ${SKILL_NAME_MAX_LENGTH} characters.`,
            `Shorten the name to ${SKILL_NAME_MAX_LENGTH} characters or fewer.`,
            rangeStart(scalar.node),
            { actual: String(skillCodePointCount(normalized)), maximum: SKILL_NAME_MAX_LENGTH });
        }
        if (!NAME_PATTERN.test(normalized)) {
          fieldError('name', SkillErrorCode.namePattern,
            "The 'name' may use only lowercase letters, numbers, and hyphens, with no hyphen at either end and no repeated hyphen.",
            'Write the name in lowercase letters and numbers, joined by single hyphens.',
            rangeStart(scalar.node),
            { actual: scalar.value });
        }
        const expected = input.expectedDirectoryName;
        if (expected !== undefined && expected !== null && normalized !== expected.normalize('NFKC')) {
          fieldError('name', SkillErrorCode.nameDirectoryMismatch,
            `The name '${scalar.value}' does not match the folder '${expected}'.`,
            `Set 'name' to '${expected}', or move the skill into a folder named '${scalar.value}'.`,
            rangeStart(scalar.node),
            { actual: scalar.value });
        }
        break;
      }
      case 'description': {
        const scalar = stringScalar(item.value, 'description');
        if (scalar === 'not-string') {
          fieldError('description', SkillErrorCode.descriptionType,
            "The 'description' field must be a string.",
            'Write the description as plain or quoted text.',
            rangeStart(item.value));
          break;
        }
        if (scalar === 'absent') {
          fieldError('description', SkillErrorCode.descriptionRequired,
            "The 'description' field is required.",
            'Add a description that says what the skill does and when an agent should use it.',
            rangeStart(item.value));
          break;
        }
        if (scalar === 'alias-unresolved') break;
        values.description = scalar.value;
        if (scalar.value.trim().length === 0) {
          fieldError('description', SkillErrorCode.descriptionWhitespace,
            "The 'description' must not be empty or only whitespace.",
            'Write a description that says what the skill does and when an agent should use it.',
            rangeStart(scalar.node));
          break;
        }
        const count = skillCodePointCount(scalar.value);
        if (count > SKILL_DESCRIPTION_MAX_LENGTH) {
          fieldError('description', SkillErrorCode.descriptionLength,
            `The 'description' must be at most ${SKILL_DESCRIPTION_MAX_LENGTH} characters. It has ${count}.`,
            `Remove at least ${count - SKILL_DESCRIPTION_MAX_LENGTH} characters, or move detailed instructions into the body.`,
            rangeStart(scalar.node),
            { actual: String(count), maximum: SKILL_DESCRIPTION_MAX_LENGTH });
        }
        break;
      }
      case 'license': {
        const scalar = stringScalar(item.value, 'license', true);
        if (scalar === 'absent' || scalar === 'alias-unresolved') break; // no license is none
        if (scalar === 'not-string') {
          fieldError('license', SkillErrorCode.licenseType,
            "The 'license' field must be a string.",
            "Write the license as text, for example 'license: MIT'.",
            rangeStart(item.value));
          break;
        }
        values.license = scalar.value;
        break;
      }
      case 'compatibility': {
        const scalar = stringScalar(item.value, 'compatibility', true);
        if (scalar === 'absent' || scalar === 'alias-unresolved') break; // no compatibility is none
        if (scalar === 'not-string') {
          fieldError('compatibility', SkillErrorCode.compatibilityType,
            "The 'compatibility' field must be a string.",
            'Write the compatibility note as plain or quoted text.',
            rangeStart(item.value));
          break;
        }
        values.compatibility = scalar.value;
        if (scalar.value.trim().length === 0) {
          fieldError('compatibility', SkillErrorCode.compatibilityWhitespace,
            "The 'compatibility' value must not be empty or only whitespace.",
            'Name the tools or versions the skill needs, or remove the field.',
            rangeStart(scalar.node));
          break;
        }
        const count = skillCodePointCount(scalar.value);
        if (count > SKILL_COMPATIBILITY_MAX_LENGTH) {
          fieldError('compatibility', SkillErrorCode.compatibilityLength,
            `The 'compatibility' value must be at most ${SKILL_COMPATIBILITY_MAX_LENGTH} characters. It has ${count}.`,
            `Remove at least ${count - SKILL_COMPATIBILITY_MAX_LENGTH} characters, or move details into the body.`,
            rangeStart(scalar.node),
            { actual: String(count), maximum: SKILL_COMPATIBILITY_MAX_LENGTH });
        }
        break;
      }
      case 'metadata': {
        const resolved = resolveNode(item.value);
        if (resolved === undefined) {
          fieldError('metadata', SkillErrorCode.inputSafety,
            `The field 'metadata' uses the alias '${(item.value as { source: string }).source}' that does not resolve.`,
            'Write the value out directly instead of an alias.',
            rangeStart(item.value));
          break;
        }
        if (!isMap(resolved.node)) {
          // A null, a scalar, or a sequence: none of them is the mapping the
          // field must be when it is present.
          fieldError('metadata', SkillErrorCode.metadataType,
            "The 'metadata' field must be a mapping of string keys to string values.",
            "Write metadata entries as indented 'key: value' lines under 'metadata:'.",
            rangeStart(item.value));
          break;
        }
        // Built through pairs + `Object.fromEntries` (a define, not an
        // assignment): a plain record would silently drop a key named
        // `__proto__`, and the export must keep every key the author wrote.
        const pairs: [string, string][] = [];
        for (const entry of resolved.node.items) {
          // An alias key resolves like a value does: `*k: v` with an anchor
          // naming a string is a string key, not a type error.
          const keyNode = isAlias(entry.key) ? resolveNode(entry.key)?.node : entry.key;
          if (!isScalar(keyNode) || typeof keyNode.value !== 'string') {
            fieldError('metadata', SkillErrorCode.metadataKeyType,
              'Every metadata key must be a string.',
              'Quote the key so YAML reads it as text.',
              rangeStart(entry.key));
            continue;
          }
          const value = stringScalar(entry.value, `metadata.${keyNode.value}`, true);
          if (value === 'absent') {
            fieldError('metadata', SkillErrorCode.metadataValueType,
              `The metadata value of '${keyNode.value}' is empty. Every metadata value must be a string.`,
              `Write a value for '${keyNode.value}', or remove the entry.`,
              rangeStart(entry.value));
            continue;
          }
          if (value === 'not-string' || value === 'alias-unresolved') {
            if (value === 'not-string') {
              fieldError('metadata', SkillErrorCode.metadataValueType,
                `The metadata value of '${keyNode.value}' must be a string.`,
                `Quote the value, for example '${keyNode.value}: "text"'.`,
                rangeStart(entry.value));
            }
            continue;
          }
          pairs.push([keyNode.value, value.value]);
        }
        values.metadata = Object.fromEntries(pairs);
        break;
      }
      case 'allowed-tools': {
        const scalar = stringScalar(item.value, 'allowed-tools', true);
        if (scalar !== 'alias-unresolved' && scalar !== 'not-string' && scalar !== 'absent') {
          values.allowedTools = scalar.value;
          break;
        }
        if (scalar === 'alias-unresolved') break;
        fieldError('allowed-tools', SkillErrorCode.allowedToolsType,
          "The 'allowed-tools' field must be one space-separated string of tool names.",
          "Write the tool names on one line, for example 'allowed-tools: tool_a tool_b'.",
          rangeStart(item.value));
        break;
      }
      default:
        break; // accepted extension field: no error, no warning
    }
  }

  // The required fields are checked for ABSENCE after the walk: a field the
  // mapping never mentions must fail with the same code as one that is null.
  if (values.name === undefined && !errors.some((e) => e.field === 'name')) {
    fieldError('name', SkillErrorCode.nameRequired,
      "The 'name' field is required.",
      "Add a 'name' written as plain text, for example 'name: weekly-report'.",
      undefined);
  }
  if (values.description === undefined && !errors.some((e) => e.field === 'description')) {
    fieldError('description', SkillErrorCode.descriptionRequired,
      "The 'description' field is required.",
      'Add a description that says what the skill does and when an agent should use it.',
      undefined);
  }

  return { valid: errors.length === 0, errors, values };
}

/**
 * The standard frontmatter fields, serialized in a fixed order, without
 * fences. For portable exports: the caller splices this over the stored
 * block and validates the result again with the exported directory name.
 */
export function skillStandardFrontmatter(values: SkillStandardValues): string {
  const lines: string[] = [];
  const emit = (key: string, value: string | undefined): void => {
    if (value === undefined) return;
    lines.push(`${key}: ${JSON.stringify(value)}`);
  };
  emit('name', values.name);
  emit('description', values.description);
  emit('license', values.license);
  emit('compatibility', values.compatibility);
  emit('allowed-tools', values.allowedTools);
  if (values.metadata !== undefined && Object.keys(values.metadata).length > 0) {
    lines.push('metadata:');
    for (const [k, v] of Object.entries(values.metadata)) lines.push(`  ${JSON.stringify(k)}: ${JSON.stringify(v)}`);
  }
  return `${lines.join('\n')}\n`;
}

// --- helpers ------------------------------------------------------------------

/** First offset of the node's source range, inside the frontmatter slice. */
function rangeStart(node: unknown): number | undefined {
  const range = (node as { range?: unknown } | null | undefined)?.range;
  return Array.isArray(range) && typeof range[0] === 'number' ? range[0] : undefined;
}

function firstLineOf(message: string): string {
  const line = message.split('\n', 1)[0] ?? message;
  return line.endsWith(':') ? line.slice(0, -1) : line;
}

interface DuplicateKey {
  key: string;
  /** Offset of the repeated occurrence, inside the frontmatter slice. */
  offset: number;
}

/**
 * Keys that appear more than once in one mapping, at any depth: mappings
 * nested directly and mappings inside sequences. A walk that exceeds the
 * depth bound stops, but that never hides an error: the parser's own
 * duplicate-key errors already block the document.
 */
function duplicateKeys(map: unknown, depth = 0): DuplicateKey[] {
  const out: DuplicateKey[] = [];
  walkDuplicates(map, out, depth);
  return out;
}

const MAX_DUPLICATE_WALK_DEPTH = 8;

function walkDuplicates(node: unknown, out: DuplicateKey[], depth: number): void {
  if (depth > MAX_DUPLICATE_WALK_DEPTH) return;
  if (isMap(node)) {
    const seen = new Set<string>();
    for (const item of node.items) {
      if (isScalar(item.key) && typeof item.key.value === 'string') {
        const key = item.key.value;
        if (seen.has(key)) {
          const start = rangeStart(item.key);
          if (start !== undefined) out.push({ key, offset: start });
          continue;
        }
        seen.add(key);
      }
      walkDuplicates(item.value, out, depth + 1);
    }
  } else if (isSeq(node)) {
    for (const item of node.items) walkDuplicates(item, out, depth + 1);
  }
}
