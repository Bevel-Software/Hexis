import { describe, test, expect } from 'vitest';
import {
  SKILL_COMPATIBILITY_MAX_LENGTH,
  SKILL_DESCRIPTION_MAX_LENGTH,
  SKILL_NAME_MAX_LENGTH,
  SkillErrorCode,
  decodeSkillText,
  skillStandardFrontmatter,
  skillCodePointCount,
  validateSkillMarkdown,
  type SkillValidationDiagnostic,
} from '@bevel-software/platform-shared';

const skill = (frontmatter: string, body = 'body'): string => `---\n${frontmatter}---\n${body}\n`;

const validate = (frontmatter: string, expectedDirectoryName?: string) =>
  validateSkillMarkdown({ text: skill(frontmatter), expectedDirectoryName });

const codes = (
  x: ReturnType<typeof validateSkillMarkdown> | readonly SkillValidationDiagnostic[],
): string[] => (Array.isArray(x) ? x : x.errors).map((e) => e.code);

const VALID = 'name: my-skill\ndescription: Does one thing well.\n';

describe('validateSkillMarkdown : structure', () => {
  test('accepts a standard-valid skill with a body', () => {
    const r = validate(VALID);
    expect(r.valid).toBe(true);
    expect(r.values).toEqual({ name: 'my-skill', description: 'Does one thing well.' });
  });

  test('accepts an empty Markdown body', () => {
    const r = validateSkillMarkdown({ text: `---\n${VALID}---\n` });
    expect(r.valid).toBe(true);
  });

  test('rejects a file with no frontmatter fence', () => {
    const r = validateSkillMarkdown({ text: '# just prose\n' });
    expect(r.valid).toBe(false);
    expect(codes(r.errors)).toEqual([SkillErrorCode.frontmatterMissing]);
    expect(r.values).toBeNull();
  });

  test('rejects an unclosed frontmatter block', () => {
    const r = validateSkillMarkdown({ text: '---\nname: a\n' });
    expect(codes(r.errors)).toEqual([SkillErrorCode.frontmatterUnclosed]);
  });

  test('rejects an empty frontmatter instead of a fallback empty mapping', () => {
    const r = validateSkillMarkdown({ text: '---\n---\nbody\n' });
    expect(r.valid).toBe(false);
    expect(codes(r.errors)).toEqual([SkillErrorCode.frontmatterMapping]);
    expect(r.values).toBeNull();
  });

  test('rejects malformed YAML with a source location', () => {
    const r = validate('name: [unclosed\ndescription: x\n');
    expect(codes(r.errors)).toEqual([SkillErrorCode.yamlParse]);
    expect(r.errors[0]?.line).toBeGreaterThan(1);
    expect(r.values).toBeNull();
  });

  test('rejects duplicate keys at the top level, naming the key', () => {
    const r = validate(`${VALID}name: again\n`);
    expect(r.valid).toBe(false);
    expect(codes(r.errors)).toEqual([SkillErrorCode.yamlDuplicateKey]);
    expect(r.errors[0]?.message).toContain("'name'");
    expect(r.values).toBeNull();
  });

  test('rejects duplicate keys inside metadata', () => {
    const r = validate(`${VALID}metadata:\n  version: "1.0.0"\n  version: "2.0.0"\n`);
    expect(codes(r.errors)).toEqual([SkillErrorCode.yamlDuplicateKey]);
  });

  test('names the file when the caller passes a path', () => {
    const r = validateSkillMarkdown({ text: skill('name: a\n'), path: 'Skills/x/SKILL.md' });
    expect(r.errors[0]?.path).toBe('Skills/x/SKILL.md');
  });
});

describe('validateSkillMarkdown : name', () => {
  test('requires a name', () => {
    expect(codes(validate('description: x\n'))).toContain(SkillErrorCode.nameRequired);
  });

  test('rejects a numeric name without coercion', () => {
    expect(codes(validate('name: 42\ndescription: x\n'))).toEqual([SkillErrorCode.nameType]);
  });

  test('rejects a null name', () => {
    expect(codes(validate('name:\ndescription: x\n'))).toEqual([SkillErrorCode.nameRequired]);
  });

  test('accepts a 64-character name and rejects 65', () => {
    expect(validate(`name: ${'a'.repeat(64)}\ndescription: x\n`).valid).toBe(true);
    const r65 = validate(`name: ${'a'.repeat(65)}\ndescription: x\n`);
    expect(codes(r65.errors)).toContain(SkillErrorCode.nameLength);
    expect(r65.errors.find((e) => e.code === SkillErrorCode.nameLength)?.maximum).toBe(SKILL_NAME_MAX_LENGTH);
  });

  test('rejects uppercase letters in the name', () => {
    expect(codes(validate('name: My-Skill\ndescription: x\n'))).toContain(SkillErrorCode.namePattern);
  });

  test('rejects whitespace in the name', () => {
    expect(codes(validate('name: my skill\ndescription: x\n'))).toContain(SkillErrorCode.namePattern);
  });

  test('rejects an underscore in the name', () => {
    expect(codes(validate('name: my_skill\ndescription: x\n'))).toContain(SkillErrorCode.namePattern);
  });

  test('rejects consecutive, leading, and trailing hyphens', () => {
    for (const name of ['-a', 'a-', 'a--b']) {
      expect(codes(validate(`name: ${name}\ndescription: x\n`))).toContain(SkillErrorCode.namePattern);
    }
  });

  test('requires the name to match the parent directory', () => {
    const r = validateSkillMarkdown({ text: skill(VALID), expectedDirectoryName: 'other-folder' });
    expect(codes(r.errors)).toEqual([SkillErrorCode.nameDirectoryMismatch]);
    expect(r.errors[0]?.message).toContain("'my-skill'");
    expect(r.errors[0]?.message).toContain("'other-folder'");
  });

  test('matches the directory NFKC-normalized', () => {
    // U+FB01 ﬁ ligature normalizes to "fi".
    const r = validateSkillMarkdown({
      text: skill('name: file-note\ndescription: x\n'),
      expectedDirectoryName: '\uFB01le-note',
    });
    expect(r.valid).toBe(true);
  });

  test('counts the name length on the NFKC-normalized value', () => {
    // U+FB01 expands to 2 code points under NFKC: 31 ligatures plus 'xy' is
    // 64 normalized code points from 33 raw characters.
    const raw = `${'\uFB01'.repeat(31)}xy`;
    const r = validateSkillMarkdown({ text: skill(`name: ${raw}\ndescription: x\n`) });
    expect(r.valid).toBe(true);
    const oneMore = `${raw}x`; // 65 normalized code points, 34 raw
    const r65 = validateSkillMarkdown({ text: skill(`name: ${oneMore}\ndescription: x\n`) });
    expect(codes(r65.errors)).toContain(SkillErrorCode.nameLength);
  });

  test('skips the directory match when no folder is known', () => {
    const r = validateSkillMarkdown({ text: skill(VALID) });
    expect(r.valid).toBe(true);
  });
});

describe('validateSkillMarkdown : description', () => {
  test('requires a description', () => {
    expect(codes(validate('name: a\n'))).toEqual([SkillErrorCode.descriptionRequired]);
  });

  test('rejects a null description without coercion', () => {
    expect(codes(validate('name: a\ndescription:\n'))).toEqual([SkillErrorCode.descriptionRequired]);
  });

  test('rejects a numeric description without coercion', () => {
    expect(codes(validate('name: a\ndescription: 42\n'))).toEqual([SkillErrorCode.descriptionType]);
  });

  test('rejects a whitespace-only description', () => {
    expect(codes(validate('name: a\ndescription: "   "\n'))).toEqual([SkillErrorCode.descriptionWhitespace]);
  });

  test('accepts 1,024 code points and rejects 1,025', () => {
    expect(validate(`name: a\ndescription: ${JSON.stringify('x'.repeat(SKILL_DESCRIPTION_MAX_LENGTH))}\n`).valid).toBe(true);
    const r = validate(`name: a\ndescription: ${JSON.stringify('x'.repeat(SKILL_DESCRIPTION_MAX_LENGTH + 1))}\n`);
    expect(codes(r.errors)).toEqual([SkillErrorCode.descriptionLength]);
    const e = r.errors[0]!;
    expect(e.actual).toBe(String(SKILL_DESCRIPTION_MAX_LENGTH + 1));
    expect(e.maximum).toBe(SKILL_DESCRIPTION_MAX_LENGTH);
    expect(e.correction).toContain('Remove at least 1 character');
  });

  test('counts supplementary-plane characters as one code point each', () => {
    // 1,024 emoji are 1,024 code points but 2,048 UTF-16 units.
    const emoji = '🎉'.repeat(SKILL_DESCRIPTION_MAX_LENGTH);
    expect(skillCodePointCount(emoji)).toBe(SKILL_DESCRIPTION_MAX_LENGTH);
    expect(validate(`name: a\ndescription: ${JSON.stringify(emoji)}\n`).valid).toBe(true);
    const over = validate(`name: a\ndescription: ${JSON.stringify(`${emoji}x`)}\n`);
    expect(over.errors[0]?.actual).toBe(String(SKILL_DESCRIPTION_MAX_LENGTH + 1));
  });

  test('counts the decoded value, not the source bytes', () => {
    // A block scalar's decoded value includes the line break of each line.
    const r = validateSkillMarkdown({ text: skill('name: a\ndescription: |\n  one\n  two\n') });
    expect(r.values?.description).toBe('one\ntwo\n');
    expect(r.valid).toBe(true);
  });
});

describe('validateSkillMarkdown : other standard fields', () => {
  test('accepts a long license with no invented limit', () => {
    expect(validate(`name: a\ndescription: x\nlicense: ${JSON.stringify('L'.repeat(5000))}\n`).valid).toBe(true);
  });

  test('rejects a non-string license', () => {
    expect(codes(validate('name: a\ndescription: x\nlicense: 42\n'))).toEqual([SkillErrorCode.licenseType]);
  });

  test('rejects an explicit null license, compatibility, and allowed-tools', () => {
    expect(codes(validate('name: a\ndescription: x\nlicense: null\n'))).toEqual([SkillErrorCode.licenseType]);
    expect(codes(validate('name: a\ndescription: x\ncompatibility: ~\n'))).toEqual([
      SkillErrorCode.compatibilityType,
    ]);
    expect(codes(validate('name: a\ndescription: x\nallowed-tools:\n'))).toEqual([SkillErrorCode.allowedToolsType]);
  });

  test('rejects an explicit null metadata instead of reading no metadata', () => {
    expect(codes(validate('name: a\ndescription: x\nmetadata: null\n'))).toEqual([SkillErrorCode.metadataType]);
    expect(codes(validate('name: a\ndescription: x\nmetadata:\n'))).toEqual([SkillErrorCode.metadataType]);
  });

  test('accepts an alias key that resolves to a string', () => {
    // The field values resolve aliases; a key is a value too. `*k` below
    // resolves to the anchored `my-key` before the type check.
    const r = validate(
      'name: a\ndescription: x\nanchors:\n  k: &metakey my-key\nmetadata:\n  *metakey : "1.0.0"\n',
    );
    expect(r.valid).toBe(true);
    expect(r.values?.metadata).toEqual({ 'my-key': '1.0.0' });
  });

  test('accepts a 500-character compatibility and rejects 501', () => {
    expect(validate(`name: a\ndescription: x\ncompatibility: ${JSON.stringify('c'.repeat(500))}\n`).valid).toBe(true);
    const r = validate(`name: a\ndescription: x\ncompatibility: ${JSON.stringify('c'.repeat(501))}\n`);
    expect(codes(r.errors)).toEqual([SkillErrorCode.compatibilityLength]);
    expect(r.errors[0]?.maximum).toBe(SKILL_COMPATIBILITY_MAX_LENGTH);
  });

  test('rejects a whitespace-only compatibility value', () => {
    expect(codes(validate('name: a\ndescription: x\ncompatibility: "  "\n'))).toEqual([
      SkillErrorCode.compatibilityWhitespace,
    ]);
  });

  test('keeps a metadata key named __proto__ in the decoded values and the export', () => {
    const r = validate('name: a\ndescription: x\nmetadata:\n  __proto__: "safe"\n  version: "1.0.0"\n');
    expect(r.valid).toBe(true);
    const metadata = r.values?.metadata ?? {};
    expect(metadata.version).toBe('1.0.0');
    expect(Object.getOwnPropertyDescriptor(metadata, '__proto__')?.value).toBe('safe');
    const out = skillStandardFrontmatter({
      name: 'a',
      description: 'x',
      // Built without prototype syntax: `{ __proto__: ... }` sets a prototype,
      // it never creates the key the export must keep.
      metadata: Object.assign(Object.create(null), { version: '1.0.0', ['__proto__']: 'safe' }),
    });
    expect(out).toContain('"__proto__": "safe"');
    const roundTrip = validateSkillMarkdown({ text: `---\n${out}---\nbody\n`, expectedDirectoryName: 'a' });
    expect(roundTrip.valid).toBe(true);
    expect(roundTrip.values?.metadata?.__proto__).toBe('safe');
  });

  test('rejects numeric metadata values without coercion', () => {
    const r = validate('name: a\ndescription: x\nmetadata:\n  version: 1.2\n');
    expect(codes(r.errors)).toEqual([SkillErrorCode.metadataValueType]);
  });

  test('rejects boolean metadata keys and values', () => {
    const r = validate('name: a\ndescription: x\nmetadata:\n  true: yes\n');
    expect(codes(r.errors)).toEqual([SkillErrorCode.metadataKeyType]);
  });

  test('rejects an empty metadata value', () => {
    const r = validate('name: a\ndescription: x\nmetadata:\n  author:\n');
    expect(codes(r.errors)).toEqual([SkillErrorCode.metadataValueType]);
  });

  test('rejects a metadata mapping with a nested mapping value', () => {
    const r = validate('name: a\ndescription: x\nmetadata:\n  nested:\n    deep: "x"\n');
    expect(codes(r.errors)).toEqual([SkillErrorCode.metadataValueType]);
  });

  test('rejects an allowed-tools YAML sequence', () => {
    const r = validate('name: a\ndescription: x\nallowed-tools:\n  - Bash\n');
    expect(codes(r.errors)).toEqual([SkillErrorCode.allowedToolsType]);
  });

  test('accepts an allowed-tools space-separated string', () => {
    const r = validate('name: a\ndescription: x\nallowed-tools: Bash Read\n');
    expect(r.valid).toBe(true);
    expect(r.values?.allowedTools).toBe('Bash Read');
  });

  test('rejects a non-string allowed-tools', () => {
    expect(codes(validate('name: a\ndescription: x\nallowed-tools: 42\n'))).toEqual([SkillErrorCode.allowedToolsType]);
  });
});

describe('validateSkillMarkdown : decoded values', () => {
  test('decodes folded and literal block scalars', () => {
    const folded = validate('name: a\ndescription: >\n  folded text\n  across lines\n');
    expect(folded.values?.description).toBe('folded text across lines\n');
    const literal = validate('name: a\ndescription: |\n  line one\n  line two\n');
    expect(literal.values?.description).toBe('line one\nline two\n');
  });

  test('decodes double-quoted escapes', () => {
    const r = validate('name: a\ndescription: "line\\nbreak"\n');
    expect(r.values?.description).toBe('line\nbreak');
  });

  test('validates the whole SKILL.md with CRLF line endings', () => {
    const r = validateSkillMarkdown({
      text: `---\r\nname: a\r\ndescription: ok\r\ncompatibility: ${JSON.stringify('c'.repeat(501))}\r\n---\r\nbody\r\n`,
    });
    expect(codes(r.errors)).toEqual([SkillErrorCode.compatibilityLength]);
    expect(r.errors[0]?.line).toBe(4);
  });
});

describe('validateSkillMarkdown : safety and extensions', () => {
  test('reports an unresolvable alias as an input-safety error, not a limit', () => {
    const r = validate(`${VALID}metadata: *missing\n`);
    expect(codes(r.errors)).toEqual([SkillErrorCode.inputSafety]);
  });

  test('keeps alias expansion bounded for an alias bomb under an unknown field', () => {
    const bomb = [
      'a: &a [1,1,1,1,1,1,1,1,1,1]',
      'b: &b [*a,*a,*a,*a,*a,*a,*a,*a,*a,*a]',
      'c: &c [*b,*b,*b,*b,*b,*b,*b,*b,*b,*b]',
      'd: &d [*c,*c,*c,*c,*c,*c,*c,*c,*c,*c]',
      'e: &e [*d,*d,*d,*d,*d,*d,*d,*d,*d,*d]',
      'f: &f [*e,*e,*e,*e,*e,*e,*e,*e,*e,*e]',
      'g: &g [*f,*f,*f,*f,*f,*f,*f,*f,*f,*f]',
      'h: [*g,*g,*g,*g,*g,*g,*g,*g,*g,*g]',
    ].join('\n');
    const r = validate(`${VALID}${bomb}\n`);
    // The bomb sits under an unknown extension field: accepted, never expanded.
    expect(r.valid).toBe(true);
  });

  test('rejects an alias bomb held by a standard field without expanding it', () => {
    const bomb = [
      'a: &a [1,1,1,1,1,1,1,1,1,1]',
      'b: &b [*a,*a,*a,*a,*a,*a,*a,*a,*a,*a]',
      'c: &c [*b,*b,*b,*b,*b,*b,*b,*b,*b,*b]',
      'd: &d [*c,*c,*c,*c,*c,*c,*c,*c,*c,*c]',
      'e: &e [*d,*d,*d,*d,*d,*d,*d,*d,*d,*d]',
      'f: &f [*e,*e,*e,*e,*e,*e,*e,*e,*e,*e]',
      'g: &g [*f,*f,*f,*f,*f,*f,*f,*f,*f,*f]',
    ].join('\n');
    const r = validate(`${VALID}${bomb}\nmetadata: *g\n`);
    expect(r.valid).toBe(false);
    // The alias resolves to a sequence, so the field fails its type rule.
    // The check reads the alias target only: nothing is expanded to answer it.
    expect(codes(r.errors)).toEqual([SkillErrorCode.metadataType]);
  });

  test('rejects duplicate keys inside a mapping held by a sequence', () => {
    const r = validate(`${VALID}extensions:\n  - x: 1\n    x: 2\n`);
    expect(r.valid).toBe(false);
    expect(r.values).toBeNull();
    expect(codes(r.errors)).toEqual([SkillErrorCode.yamlDuplicateKey]);
    expect(r.errors[0]?.message).toContain("'x'");
  });

  test('blocks a duplicate key nested deeper than the naming walk reaches', () => {
    // One mapping deeper than the walk's bound: the walk finds nothing, and
    // the parser's own duplicate-key error reports the fallback sentence.
    const deep = [
      'a:', ' b:', '  c:', '   d:', '    e:', '     f:', '      g:', '       h:', '        i:', '         j: 1', '         j: 2',
    ].join('\n');
    const r = validate(`${VALID}${deep}\n`);
    expect(r.valid).toBe(false);
    expect(r.values).toBeNull();
    expect(codes(r.errors)).toContain(SkillErrorCode.yamlDuplicateKey);
    expect(r.errors[0]?.message).toContain('deeper than the walk that names keys reaches');
  });

  test('accepts Hexis access declarations and unknown extension fields unchanged', () => {
    const r = validate(
      `${VALID}access:\n  read:\n    - everyone\nid: lookup-alias\ncom.example.custom: arbitrary\n`,
    );
    expect(r.valid).toBe(true);
    expect(r.errors).toEqual([]);
  });

  test('emits no errors or warnings for missing author or version conventions', () => {
    const r = validate(VALID);
    expect(r.valid).toBe(true);
    expect(r.errors).toEqual([]);
  });
});

describe('decodeSkillText : the byte adapter', () => {
  test('decodes valid UTF-8 bytes', () => {
    const bytes = new TextEncoder().encode(skill(VALID));
    const r = decodeSkillText(bytes);
    expect(r.ok).toBe(true);
    if (r.ok) expect(validateSkillMarkdown({ text: r.text }).valid).toBe(true);
  });

  test('refuses malformed UTF-8 instead of decoding lossily', () => {
    const bytes = new Uint8Array([0x2d, 0x2d, 0x2d, 0x0a, 0xff, 0xfe, 0x0a]);
    const r = decodeSkillText(bytes, 'Skills/x/SKILL.md');
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.path).toBe('Skills/x/SKILL.md');
      expect(r.error.correction).toContain('UTF-8');
    }
  });

  test('refuses a lone truncated multi-byte sequence', () => {
    const bytes = new Uint8Array([0x61, 0xc3]); // "a" + a broken é
    expect(decodeSkillText(bytes).ok).toBe(false);
  });
});

describe('skillStandardFrontmatter : the portable serialization', () => {
  test('emits the standard fields in a fixed order and omits the absent ones', () => {
    const out = skillStandardFrontmatter({ name: 'my-skill', description: 'Does one thing well.', metadata: { version: '1.0.0' } });
    expect(out).toBe('name: "my-skill"\ndescription: "Does one thing well."\nmetadata:\n  "version": "1.0.0"\n');
  });

  test('round-trips through the validator with the exported directory name', () => {
    const out = skillStandardFrontmatter({ name: 'my-skill', description: 'Does one thing well.' });
    const r = validateSkillMarkdown({ text: `---\n${out}---\nbody\n`, expectedDirectoryName: 'my-skill' });
    expect(r.valid).toBe(true);
  });
});
