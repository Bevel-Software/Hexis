import type { AddressInfo } from 'node:net';
import type { Server as HttpServer } from 'node:http';
import { DEFAULT_KB_LAYOUT, PREAMBLE_CAP } from '@bevel-software/platform-shared';
import express from 'express';
import { describe, expect, it } from 'vitest';
import { composeAgentGuide } from '../../agent-guide/index.js';
import { createAgentInstructionsRoutes } from '../agent-instructions.routes.js';
import {
  GUIDE_FIRST_LINE,
  INSTRUCTIONS_CAP,
  PLATFORM_HEADER,
  PREAMBLE_TRUNCATION_MARKER,
  composeAgentInstructions,
  platformInstructions,
} from '../compose.js';
import {
  SHARED_FILE_RULES_CAP,
  SHARED_RULES_SECTION,
  sharedFileRules,
  sharedFileRulesSection,
} from '../shared-file-rules.js';

/**
 * The rules every file tool shares are stated in TWO places — the handshake
 * `instructions` and the platform's agent guide — and in neither tool
 * description. These tests are what makes "stated once" true: the two places
 * carry the SAME string, built from one text, so a rule cannot be changed in one
 * and left stale in the other.
 */

describe('the shared file rules are one text, in two places', () => {
  it('puts the identical section in the handshake instructions and in the agent guide', async () => {
    const section = sharedFileRulesSection(DEFAULT_KB_LAYOUT, '');
    expect(section.startsWith(`## ${SHARED_RULES_SECTION}\n\n`)).toBe(true);

    const instructions = composeAgentInstructions(null).instructions;
    expect(instructions).toContain(section);

    const guide = await composeAgentGuide(DEFAULT_KB_LAYOUT);
    expect(guide).toContain(section);

    // Byte-for-byte the same text in both, which is the whole point: neither is
    // a hand-written copy that could be edited on its own.
    const inGuide = guide.slice(guide.indexOf(section), guide.indexOf(section) + section.length);
    const inInstructions = instructions.slice(
      instructions.indexOf(section),
      instructions.indexOf(section) + section.length,
    );
    expect(inGuide).toBe(inInstructions);
  });

  it('states every rule in both places, and the content rule exactly once in each', async () => {
    const instructions = composeAgentInstructions(null).instructions;
    const guide = await composeAgentGuide(DEFAULT_KB_LAYOUT);
    const rules = sharedFileRules(DEFAULT_KB_LAYOUT, '');
    expect(rules.map((r) => r.id)).toEqual([
      'agent-guide',
      'content-kinds',
      'workspace-tmp',
      'write-mode',
      'images-in-pages',
      'escape-sequences',
      'upload-route',
      'dry-run-confirm',
      'managed-items',
      'refused-for-permissions',
      'tool-chain',
    ]);
    for (const rule of rules) {
      expect(instructions, rule.id).toContain(rule.body);
      expect(guide, rule.id).toContain(rule.body);
    }
    // Once in each, not twice: the rule used to arrive on a dozen tools at a time.
    const contentRule = rules.find((r) => r.id === 'content-kinds')!.body.split('\n\n')[0];
    expect(instructions.split(contentRule)).toHaveLength(2);
    expect(guide.split(contentRule)).toHaveLength(2);
  });

  it('carries the whole content rule — the refused families, the byte tools and the upload path', async () => {
    for (const text of [composeAgentInstructions(null).instructions, await composeAgentGuide(DEFAULT_KB_LAYOUT)]) {
      expect(text).toContain('`binary_not_writable`');
      expect(text).toContain('copy_file, move_file and delete_file act on bytes of any kind');
      expect(text).toContain('unzip extracts the entries of a `.zip`');
      // The upload path by the names of the tools this deployment serves.
      expect(text).toContain('call `request_file_upload`');
      expect(text).toContain('then `apply_file_upload`');
      expect(text).not.toContain('request_upload_token');
      expect(text).toContain('`contentMode`');
      expect(text).toContain('.docx/.pptx/.xlsx/.odt/.odp/.ods/.pdf');
      expect(text).toContain('.eml/.msg');
      expect(text).toContain('.doc/.ppt/.xls');
    }
  });

  /**
   * The guide is no file: it is reached by one name at the KB root and by one
   * tool, on every deployment. The first rule says so, and names the
   * organisation's own conventions file beside it — which is what a
   * `read_file` of that name serves first.
   */
  it('tells an agent to call get_agent_guide first, and that AGENTS.md answers with that start after the organisation\'s own', () => {
    const rule = sharedFileRules(DEFAULT_KB_LAYOUT).find((r) => r.id === 'agent-guide')!.body;
    expect(rule).toContain("call `get_agent_guide`: it answers the guide's start, which names the default branch");
    expect(rule).toContain('read_file on `AGENTS.md` at the KB root answers with that start');
    expect(rule).toContain("after the organisation's own conventions file of that name");
    // The pre-rename name is still offered, for a knowledge base that kept one.
    expect(rule).toContain('`CLAUDE.md`');
  });

  it('names one guide on every deployment, whatever name a deployment once saved for the written one', () => {
    const layout = { ...DEFAULT_KB_LAYOUT, agentsFile: 'HEXIS.md' };
    const section = sharedFileRulesSection(layout, '');
    expect(section).toBe(sharedFileRulesSection(DEFAULT_KB_LAYOUT, ''));
    expect(section).not.toContain('HEXIS.md');
    expect(composeAgentInstructions(null, layout).instructions).toContain(section);
    // The guide is not a platform file under any name: the list a move
    // refuses does not carry it.
    expect(section).toContain('A platform file (`.bevelignore` in any folder) is never moved');
    expect(section).not.toContain('roles.yaml');
  });

});

/**
 * The guide's start names the deployment's default branch, but only to an
 * agent that calls `get_agent_guide`; an agent left to guess guesses `main`,
 * and on a deployment whose default is another branch writes where nobody
 * reads. The conventions rule names it, on every channel the shared rules ride.
 */
describe('the default branch is named', () => {
  const SENTENCE =
    "This knowledge base's default branch is `target-company-state`: the branch people read and the usual target of a " +
    'change request; pass it as `branch` unless you are working on a draft.';

  /** The text under the "own conventions" heading, up to the next rule's heading. */
  const conventions = (text: string): string => {
    const start = text.indexOf("### This knowledge base's own conventions\n\n");
    expect(start).toBeGreaterThanOrEqual(0);
    const end = text.indexOf('\n### ', start + 1);
    return text.slice(start, end);
  };

  it('says the name in one sentence under "This knowledge base\'s own conventions"', () => {
    const section = sharedFileRulesSection(DEFAULT_KB_LAYOUT, 'target-company-state');
    expect(conventions(section)).toContain(SENTENCE);
    expect(section.split(SENTENCE)).toHaveLength(2);
    expect(section).not.toContain('`main`');
  });

  it('says whatever the name is — `main` on a deployment that uses it', () => {
    const rule = sharedFileRules(DEFAULT_KB_LAYOUT, 'main').find((r) => r.id === 'agent-guide')!.body;
    expect(rule).toContain(SENTENCE.replace('target-company-state', 'main'));
  });

  it('names no branch while the deployment has none', () => {
    const rule = sharedFileRules(DEFAULT_KB_LAYOUT, '').find((r) => r.id === 'agent-guide')!.body;
    expect(rule).not.toContain('default branch is');
  });

  it('keeps a name holding a backtick inside one code span', () => {
    // A valid ref name may carry a backtick; a plain span would end at it.
    const rule = sharedFileRules(DEFAULT_KB_LAYOUT, 'release`candidate').find((r) => r.id === 'agent-guide')!.body;
    expect(rule).toContain("default branch is ``release`candidate``: the branch");
    const edge = sharedFileRules(DEFAULT_KB_LAYOUT, '`main`').find((r) => r.id === 'agent-guide')!.body;
    expect(edge).toContain('default branch is `` `main` ``: the branch');
  });

  it('fits the caps with the longest branch name the platform accepts, so the caps are ceilings and not samples', () => {
    // kb-fs refuses a branch name over 255 characters; the caps are measured
    // with one of exactly that length, not with a typical name.
    const longest = 'b'.repeat(255);
    expect(sharedFileRulesSection(DEFAULT_KB_LAYOUT, longest).length).toBeLessThanOrEqual(SHARED_FILE_RULES_CAP);
    expect(composeAgentInstructions('x'.repeat(PREAMBLE_CAP * 2), DEFAULT_KB_LAYOUT, longest).instructions.length).toBeLessThanOrEqual(
      INSTRUCTIONS_CAP,
    );
  });

  it('keeps a call that passes no branch working, naming none', () => {
    // The helpers are exported: a caller written before the branch was named
    // gets the text it got then, not a throw on an undefined name.
    expect(sharedFileRules(DEFAULT_KB_LAYOUT)).toEqual(sharedFileRules(DEFAULT_KB_LAYOUT, ''));
    expect(sharedFileRulesSection(DEFAULT_KB_LAYOUT)).toBe(sharedFileRulesSection(DEFAULT_KB_LAYOUT, ''));
    expect(platformInstructions(DEFAULT_KB_LAYOUT)).toBe(platformInstructions(DEFAULT_KB_LAYOUT, ''));
  });

  it('carries the same sentence in the handshake instructions and in the managed guide', async () => {
    const instructions = composeAgentInstructions(null, DEFAULT_KB_LAYOUT, 'target-company-state').instructions;
    const guide = await composeAgentGuide(DEFAULT_KB_LAYOUT, undefined, { defaultBranch: 'target-company-state' });
    expect(conventions(instructions)).toContain(SENTENCE);
    expect(conventions(guide)).toContain(SENTENCE);
    expect(instructions).toContain(sharedFileRulesSection(DEFAULT_KB_LAYOUT, 'target-company-state'));
    expect(guide).toContain(sharedFileRulesSection(DEFAULT_KB_LAYOUT, 'target-company-state'));
  });

  it('names the renamed branch, and nothing else changes', async () => {
    const before = composeAgentInstructions(null, DEFAULT_KB_LAYOUT, 'target-company-state').instructions;
    const after = composeAgentInstructions(null, DEFAULT_KB_LAYOUT, 'company-state').instructions;
    expect(after).toContain(SENTENCE.replace('target-company-state', 'company-state'));
    expect(after).toBe(before.replaceAll('target-company-state', 'company-state'));
  });

  it('names the branch in effect on GET /agent/instructions, read per request', async () => {
    let branch = 'target-company-state';
    // Who may read the route is its own suite's question; here every caller passes.
    const app = express();
    app.use('/api', createAgentInstructionsRoutes((_req, _res, next) => next(), async () => null, undefined, () => branch));
    const server = await new Promise<HttpServer>((resolve) => {
      const s = app.listen(0, () => resolve(s));
    });
    try {
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/agent/instructions`;
      const read = async () => ((await (await fetch(url)).json()) as { instructions: string }).instructions;
      const before = await read();
      expect(before).toBe(platformInstructions(DEFAULT_KB_LAYOUT, 'target-company-state'));
      expect(conventions(before)).toContain(SENTENCE);
      branch = 'company-state';
      expect(await read()).toBe(before.replaceAll('target-company-state', 'company-state'));
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});

describe('the delete rule for platform files', () => {
  const managedItems = (): string => sharedFileRules(DEFAULT_KB_LAYOUT, '').find((r) => r.id === 'managed-items')!.body;

  it('says an access.md is written by Hexis and changed by no tool, and that a draft does not move what has rules', async () => {
    const body = managedItems();
    expect(body).toContain('An `access.md` is written by Hexis: no tool writes, moves or deletes one');
    expect(body).toContain('an archive lands without it');
    expect(body).toContain('Change access in the Share dialog.');
    expect(body).toContain('On a draft, what has access rules of its own, or holds something that has, is not moved or renamed: move it on the default branch.');
    // Nothing tells an agent to edit the file.
    expect(body).not.toMatch(/delete_file deletes a nested `access\.md`/);
    expect(await composeAgentGuide(DEFAULT_KB_LAYOUT)).toContain(body);
  });
});

describe('the handshake text stays inside the length it pins', () => {
  it('holds the shared section under its own cap', () => {
    // With a default branch named, as on every deployment past setup — the
    // sentence naming it counts against the cap like any rule.
    const section = sharedFileRulesSection(DEFAULT_KB_LAYOUT, 'target-company-state');
    expect(
      section.length,
      `the shared rules are ${section.length} characters (cap ${SHARED_FILE_RULES_CAP})`,
    ).toBeLessThanOrEqual(SHARED_FILE_RULES_CAP);
  });

  it('holds the worst-case instructions under the cap the caps add up to', () => {
    // The guide-first line + header + the shared rules at their cap + a
    // preamble at ITS cap + the marker a cut appends + the three blank lines
    // between the four parts.
    const worstCase = GUIDE_FIRST_LINE.length + 2 + PLATFORM_HEADER.length + 2 + SHARED_FILE_RULES_CAP + 2 + PREAMBLE_CAP + 1 + PREAMBLE_TRUNCATION_MARKER.length;
    expect(worstCase).toBeLessThanOrEqual(INSTRUCTIONS_CAP);
    // And what an actual over-long preamble produces is under it too.
    const composed = composeAgentInstructions('x'.repeat(PREAMBLE_CAP * 2));
    expect(composed.truncated).toBe(true);
    expect(composed.instructions.length).toBeLessThanOrEqual(INSTRUCTIONS_CAP);
  });

  it('hands the platform-owned text back as `header`, apart from the admin preamble', () => {
    const out = composeAgentInstructions('We sell permits.');
    expect(out.header).toBe(platformInstructions(DEFAULT_KB_LAYOUT, ''));
    expect(out.header).toContain(PLATFORM_HEADER);
    expect(out.header).toContain(`## ${SHARED_RULES_SECTION}`);
    expect(out.preamble).toBe('We sell permits.');
    expect(out.instructions).toBe(`${out.header}\n\nWe sell permits.`);
  });
});
