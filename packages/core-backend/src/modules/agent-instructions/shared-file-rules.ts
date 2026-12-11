/**
 * The rules that apply to MORE THAN ONE file tool, written ONCE.
 *
 * They used to be appended, in full, to every tool description that they
 * covered: the content rule rode on all twelve file tools, the agent-guide
 * reminder on all of them, the write-mode and escape-sequence
 * paragraphs on two or three apiece. A description then ran to two or three
 * thousand characters, most of it text the agent had already read on the tool
 * above — and clients cut long descriptions from the END, which is where the
 * text specific to the tool sits. Agents saw `file_stat`, `read_file`,
 * `write_file` and `write_files` arrive ending in "[truncated]".
 *
 * So the shared rules are stated in ONE place and in no description: the
 * platform's agent guide, which `get_agent_guide` returns and a `read_file`
 * of the guide's name serves (see `modules/agent-guide`), as the section
 * {@link SHARED_RULES_SECTION_ID}. A guide the agent is told to read before
 * its first action is available in every client. The MCP `instructions`
 * used to carry them too, ahead of the deployment's own description, and
 * Claude Code cuts `instructions` at a few thousand characters: the
 * description never arrived. The handshake now points at the section
 * (`SHARED_RULES_POINTER` in `compose.ts`), and each description opens
 * with the one sentence sending the agent to the guide
 * (`tool-registry/guide-first.ts`).
 *
 * Pure text, a function of the layout and the default branch: both are
 * deployment settings, so every caller passes the values in effect when it
 * composes, and nothing here may snapshot a folder name or a branch name.
 * The branch defaults to `''` (no branch named), so a caller that passes only
 * the layout gets the text it got before the branch was named.
 */

import {
  LEGACY_AGENTS_FILE,
  platformFilesByDepth,
  type KbLayout,
} from '@bevel-software/platform-shared';
import { CHAIN_FAILURES_RULE, CHAIN_LARGE_RESULTS_RULE } from '@bevel-software/platform-mcp-core';

/** The heading the rules live under, in the guide and in the handshake's pointer to them. */
export const SHARED_RULES_SECTION = 'Working with files';

/** The guide section the rules are, by the id `get_agent_guide` takes; the handshake's pointer names it. */
export const SHARED_RULES_SECTION_ID = 'working-with-files';

/**
 * The guide's name on a knowledge base seeded before it was renamed to
 * {@link LEGACY_AGENTS_FILE}, back when the guide was a file. The platform's
 * own copy is taken out at startup now (see template-files.step.ts); one that
 * stays is a file the organisation edited, so it is theirs and still named.
 */
const PRE_RENAME_AGENTS_FILE = 'CLAUDE.md';

/**
 * The ceiling on the whole section. Pinned by a test: the section is what an
 * agent reads before its first file call, and a rule moved here to shorten a
 * description has only moved the cost if the section itself grows without
 * limit. Measured against {@link sharedFileRulesSection} under the default
 * layout.
 *
 * 7,000 since two rules moved in from descriptions they took past their cap:
 * the chain's own (what a failed chain and an oversized result answer), true
 * of every call rather than of how to write one, and why large, escape-heavy
 * and binary content goes by upload, which three write tools each said in
 * full.
 *
 * 7,400 since the `__tmp__/` ref: four tools take it, so what it reaches and
 * that it is read-only is said once here rather than in each description, and
 * the section had no room left for it.
 *
 * 7,900 since the conventions rule names the default branch: the guide's start
 * names it too, but only to an agent that calls `get_agent_guide`, and the
 * sentence is ~165 characters plus the name.
 *
 * 8,400 since the measurement takes the name that RENDERS longest, not the
 * longest plain one: 255 characters (the bound `kb-fs` enforces) of
 * backticks, which the code span triples (8,317 in all, measured again on
 * 2026-12-06 with the tmp-folder rule naming the default branch's folder and
 * saved tool results). A CEILING, not a sample, so no deployment's name can
 * push the rules past it.
 */
export const SHARED_FILE_RULES_CAP = 8_400;

/** One shared rule: how the guide heads it, and the rule itself. */
export interface SharedFileRule {
  /** Stable id, so a test can name the rule that went missing. */
  id: string;
  /** The heading this rule gets in the section. */
  heading: string;
  /** The rule, as the guide states it. Markdown paragraphs, blank-line separated. */
  body: string;
}

/**
 * Every shared rule, in reading order: what to read first, what the content
 * is, what a write may do, then the two protocols that guard a destructive
 * call.
 *
 * The bodies are the sentences the descriptions used to carry, moved rather
 * than rewritten wherever the wording still reads outside its old tool — the
 * ones that said "this tool" or "this call" name the tools instead.
 */
export function sharedFileRules(layout: KbLayout, defaultBranch = ''): readonly SharedFileRule[] {
  return [
    {
      id: 'agent-guide',
      heading: "This knowledge base's own conventions",
      body: conventionsRule(defaultBranch),
    },
    {
      id: 'content-kinds',
      heading: 'Text, documents, images and other binaries',
      body:
        'read_file returns text for text files and extracted text for documents ' +
        '(.docx/.pptx/.xlsx/.odt/.odp/.ods/.pdf, .eml/.msg); write_file, write_files and edit_file accept TEXT only — ' +
        'they refuse documents, images, archives and other binary files (legacy .doc/.ppt/.xls included) with kind ' +
        "`binary_not_writable`, naming the file's kind and the tool to use instead; copy_file, move_file and delete_file " +
        'act on bytes of any kind and unzip extracts the entries of a `.zip`; new binary content arrives by upload ' +
        '(see below). file_stat reports `contentMode` ' +
        '(`text` | `document` | `binary`) so you can decide before acting.\n\n' +
        'Office and OpenDocument files (.docx/.pptx/.xlsx, .odt/.odp/.ods) and PDFs read as EXTRACTED text under an ' +
        'honest `[extracted text of …]` header, with `[slide N]`/`[sheet: Name]`/`[page N]` markers — the extraction ' +
        'is READ-ONLY (layout/images omitted; such files cannot be edited as text, only replaced by uploading a new ' +
        'version). Email files (.eml/.msg) read the same way: a `[from]`/`[to]`/`[subject]`/`[date]` header block, the ' +
        'body (plain-text part preferred; an HTML-only body is stripped to text), and an `[attachments]` name list — ' +
        'attachments are listed, never extracted. grep searches inside all of those, through the same extractions.\n\n' +
        'Images (.png/.jpg/.jpeg/.gif/.webp) read as the IMAGE ITSELF, as native MCP image content with a one-line ' +
        'text note naming the file, so you can look at the picture — up to 3.5 MB of raw image data; a larger image ' +
        'gets an honest refusal asking for a locally downscaled copy or a smaller export (`.svg` is text and reads as ' +
        'text). Images come back only on a DIRECT read_file: inside `call_tool_chain` an image read yields an ' +
        '`{ image_omitted, note }` stub instead, so read an image outside a chain when you mean to look at it. Any other ' +
        'binary file reads as a one-line description rather than raw bytes.',
    },
    {
      // What `__tmp__/` reaches and what it does not (see
      // `workspace/workspace-tmp.ts`) — four tools take the ref, so it is a
      // shared rule rather than a sentence in each description.
      id: 'workspace-tmp',
      heading: "Files staged in the workspace's tmp folder",
      body:
        "`__tmp__/<path>` names ONE file YOU staged in the branch workspace's `tmp/` folder, or the default branch's (chat attachments and saved tool results land " +
        'there; nobody else\'s staged files are reachable). read_file, file_stat, grep (`path`) and copy_file (`src`) ' +
        'read it as a repository file; it is read-only and never listed — copy_file it to a repository path to keep ' +
        'it. An entry stays up to seven days.',
    },
    {
      id: 'write-mode',
      heading: 'What a write may do at a path',
      body:
        'On write_file and write_files, `mode` decides what may happen at a path and DEFAULTS TO `create`: `create` ' +
        'writes a new file and refuses a path that already exists (`exists`, with the path — pass `mode: overwrite` to ' +
        'replace it), `overwrite` replaces what is there (creating it if there is nothing), `update` replaces an ' +
        'existing file and refuses a path that does not exist (`missing`). A refused path is left exactly as it was.',
    },
    {
      id: 'images-in-pages',
      heading: 'Where the images a page uses go',
      body:
        'Keep them in an `assets/` folder next to the page that uses them and link them with a relative path, e.g. ' +
        '`![Approval screen](./assets/approval-screen.png)`; the page renders them inline.',
    },
    {
      id: 'escape-sequences',
      heading: 'Escape sequences in content you send',
      body:
        'On write_file, write_files and edit_file, which take content as a JSON string: some clients decode escape ' +
        'sequences in arguments before sending, so content meant to CONTAIN an escape rather than what it stands for ' +
        '(the six characters backslash, `u`, `0`, `0`, `4`, `1`, say, rather than the letter `A`) can reach the tool ' +
        'already decoded — what arrives is stored byte for byte, so when that distinction matters, verify what landed ' +
        '(`read_file`, or a hash) and send such content by upload (see below), which lands it unchanged.',
    },
    {
      // The reason the upload route exists, said once. Each of the three tools
      // that take content as a JSON string names the route in one sentence of
      // its own; WHY a file should go that way, and how, is here.
      id: 'upload-route',
      heading: 'Large, escape-heavy and binary content: upload in, download out',
      body:
        'write_file, write_files and edit_file take content as a JSON string you type out in full, so a long file ' +
        'is cut off mid-answer, a file full of backslashes or `\\u` escapes fails to parse as a parameter, and an ' +
        'image, a PDF or a zip cannot be sent at all. For those, call `request_file_upload`, POST the file (or one ' +
        'zip of many) with any HTTP client (`curl -X POST --data-binary @<file> ' +
        '"<uploadUrl>?filename=<name>"`), then `apply_file_upload` lands it in one commit. To take copies OUT, ' +
        '`request_file_download` answers a one-time link per file and a zip per folder (`curl -o <name> ' +
        '"<downloadUrl>"`). Either way no bytes pass through the conversation.',
    },
    {
      id: 'dry-run-confirm',
      heading: 'Dry-run before a move, a copy or a folder delete',
      body:
        'move_file, copy_file and delete_folder take `dryRun: true`: it changes nothing and answers the impact — ' +
        'what the call would touch, `allowed`, and `reason` when it may not run. A non-empty folder is deleted, and a ' +
        'move that changes anyone\'s access runs, only with `confirm: true`; without it the call changes nothing and ' +
        'returns the same impact with `confirmationRequired: true`. Do NOT set `confirm: true` on your first call — ' +
        'dry-run, check the impact, then confirm. delete_file takes neither: check it first with file_stat ' +
        '(`deletable`). delete_branch has its own `dryRun`.',
    },
    {
      id: 'managed-items',
      heading: 'What these tools never move or delete',
      body:
        `A platform file (${platformFileList(layout)}) is never moved: "<name> is a platform file and stays in its folder." ` +
        'A folder moved or deleted takes its own along, in one change. delete_file deletes a nested `access.md` for ' +
        "whoever may write it (its folder then follows its parent's rules) and refuses `.bevelignore`; the repository " +
        "root's `access.md` and `roles.yaml` are deleted by nobody: \"<name> is the repository's own file and cannot be " +
        'deleted." A platform folder (the root, or a reserved one like ' +
        `\`${layout.knowledgeBaseDir}/\`), git metadata, and making a platform file or folder at a destination are ` +
        'refused; so is a path that is or crosses a symlink: links are never followed or removed. On a protected ' +
        'branch you must be able to write all a call touches — for a folder, every file under it, at its old and new ' +
        'path. file_stat reports `managed`, `movable` and `deletable` up front.',
    },
    {
      id: 'refused-for-permissions',
      heading: 'When a write is refused for permissions',
      body:
        'The `write-denied` error says whether you may propose the ' +
        'change instead (create a branch from this one, repeat the call on it, then `open_change_request` into this ' +
        'branch) and lists those steps.',
    },
    {
      // What a chain DOES, as opposed to how to write one — which stays in
      // `call_tool_chain`'s own description. The sentences are `mcp-core`'s,
      // the same ones a surface with no shared rules puts in the description
      // itself, so the rule reads the same wherever an agent finds it. What a
      // chained read does to an image is in the content rule above.
      id: 'tool-chain',
      heading: 'When several calls run as one chain',
      body: `On call_tool_chain: ${CHAIN_FAILURES_RULE}\n\n${CHAIN_LARGE_RESULTS_RULE}`,
    },
  ];
}

/**
 * The platform files as the rules list them — from the one function that knows
 * which they are, so the list cannot drift from what actually refuses a move.
 *
 * WITH THE DEPTH each name counts at, because the name alone is half the rule:
 * `access.md` governs the folder it sits in and `.bevelignore` layers, so both
 * are platform files wherever they are; `roles.yaml` is read from the
 * repository root only, so a nested copy is ordinary content that moves and
 * deletes like any page. An agent told only the names refuses a rename it may
 * make, and trusts a nested `access.md` it may not.
 */
function platformFileList(layout: KbLayout): string {
  const { anyDepth, rootOnly } = platformFilesByDepth(layout);
  const quoted = (names: readonly string[]): string => names.map((name) => `\`${name}\``).join(' or ');
  return `${quoted(anyDepth)} in any folder, ${quoted(rootOnly)} at the repository root`;
}

/**
 * The conventions reminder — where the platform's guide is, that the
 * organisation's own conventions file comes with it, and to read both first.
 *
 * The guide's start is read by name at the repository root, where coding
 * agents look for an `AGENTS.md` by convention, and `get_agent_guide` returns
 * it or any one section.
 * One name on every deployment, so the rule takes no layout. `CLAUDE.md` is
 * named as a fallback because a knowledge base seeded before the rename may
 * still carry one its people edited.
 */
function conventionsRule(defaultBranch: string): string {
  const guide =
    "Before your first read or change in a workspace, call `get_agent_guide`: it answers the guide's start, " +
    "which names the default branch and the section for each question. " +
    `read_file on \`${LEGACY_AGENTS_FILE}\` at the KB root answers with ` +
    "that start, after the organisation's own conventions file of that name when it has one: follow both. A " +
    `\`${PRE_RENAME_AGENTS_FILE}\` at the KB root is the organisation's own too; read it if it exists.`;
  const branch = defaultBranchSentence(defaultBranch);
  return branch ? `${guide}\n\n${branch}` : guide;
}

/**
 * The one sentence naming the deployment's default branch. The guide's start
 * names it too, but only once an agent calls `get_agent_guide`; every file
 * tool asks for "the branch you are working on", and an agent left to guess
 * guesses `main`, which on a deployment whose default is another branch
 * writes where nobody reads. So the guide's rules and the handshake's
 * opening (`platformInstructions` in `compose.ts`) both name it, with this
 * one sentence.
 *
 * Empty while the deployment has no branch model (`KbContext.defaultBranch` is
 * `''` until setup is answered): there is no name to give yet.
 */
export function defaultBranchSentence(defaultBranch: string): string {
  const name = defaultBranch.trim();
  if (!name) return '';
  return (
    `This knowledge base's default branch is ${markdownCodeSpan(name)}: the branch people read and the usual target of a ` +
    'change request; pass it as `branch` unless you are working on a draft.'
  );
}

/**
 * `text` as one Markdown code span whatever it contains: a fence one backtick
 * longer than the longest run inside it, padded with a space where the text
 * starts or ends with a backtick (CommonMark strips one such space). A branch
 * name may hold a backtick, and a plain `` `name` `` would end the span early
 * and leave the rest of the sentence naming half a branch.
 */
function markdownCodeSpan(text: string): string {
  const longestRun = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = '`'.repeat(longestRun + 1);
  const padded = text.startsWith('`') || text.endsWith('`') ? ` ${text} ` : text;
  return `${fence}${padded}${fence}`;
}

/**
 * The shared rules as ONE markdown section, the string the guide carries as
 * {@link SHARED_RULES_SECTION_ID}. A `##` section so it drops into the
 * managed guide at that level.
 */
export function sharedFileRulesSection(layout: KbLayout, defaultBranch = ''): string {
  const body = sharedFileRules(layout, defaultBranch)
    .map((rule) => `### ${rule.heading}\n\n${rule.body}`)
    .join('\n\n');
  return `## ${SHARED_RULES_SECTION}\n\n${body}`;
}


