import { DEFAULT_BRANCH, type PullRequestSummary } from '@bevel-software/platform-shared';
import { authFetch } from '../../../lib/api';
import { handleApiResponse, createBranch } from '../../git';
import {
  deleteFile,
  getOrCreateWorkspace,
  writeFile,
  type SkillToolWarning,
} from '../../workspace';
import { openChangeRequest, updateChangeRequest } from '../../pr';
import { branchSegment } from '../../change-requests';
import type { AccessRequestRow } from '../../access';
import {
  cataloguePlaceOf,
  ensurePersonalSpace,
  personalCataloguePlaceOf,
  personalSpaceAddress,
  readPersonalFile,
  removePersonalEntry,
  savePersonalFile,
  siblingBranch,
} from '../../spaces';

/**
 * Library data access. Skills come from the browser skill routes
 * (`GET /api/skills`, `GET /api/skills/:name[?file=…]`) — the same
 * default-branch, per-user-`canRead`-filtered catalog the agent sees.
 * Change requests come from the version-control module's `/api/workflow`
 * routes, which the pr module already talks to. Integration (tool) data is NOT here — the Library reuses
 * `secrets-vault/services/tool-secrets.api.ts` directly.
 */

/** The default-branch workspace id — derivable client-side (id = encodeURIComponent(branch)). */
/**
 * The default branch's workspace id. A FUNCTION because the branch model is
 * applied during boot from `/api/config`: a module-scope constant would capture
 * the empty string that exists before it, and being exported would spread that
 * snapshot to every importer.
 */
export const defaultWorkspaceId = () => encodeURIComponent(DEFAULT_BRANCH);

/**
 * One plugin a skill belongs to — inside the plugin folder (`linked: false`)
 * or linked from the plugin's manifest (`linked: true`). `granted` is the
 * link's health: whether the skill's own access rules still name the plugin's
 * `plugin/<Name>/read` principal. Mirrors the backend contract.
 */
export interface PluginMembership {
  name: string;
  linked: boolean;
  granted: boolean;
}

export interface LibrarySkillSummary {
  /** Canonical id = the skill's folder name (e.g. `rfi`). */
  name: string;
  description: string;
  version?: string;
  /** Repo-root-relative skill folder, e.g. `Plugins/Everyone/rfi`. */
  path: string;
  /** Every plugin holding this skill. Absent from an older server. */
  plugins?: PluginMembership[];
}

/** The pending write-access requests on a skill — `[]` to anyone but its editors. */
export async function listSkillAccessRequests(name: string): Promise<AccessRequestRow[]> {
  const data = await handleApiResponse<{ requests: AccessRequestRow[] }>(
    await authFetch(`/api/skills/${encodeURIComponent(name)}/access-requests`),
  );
  return data.requests;
}

/** Approve or decline one pending request on a skill. Either applies at once. */
export async function answerSkillAccessRequest(
  name: string,
  requestId: string,
  answer: 'approve' | 'decline',
): Promise<void> {
  await handleApiResponse(
    await authFetch(
      `/api/skills/${encodeURIComponent(name)}/access-requests/${encodeURIComponent(requestId)}/${answer}`,
      { method: 'POST' },
    ),
  );
}

/**
 * Ask the skill's editors for write on it, exactly like asking to join a
 * plugin. Idempotent: a second ask answers with the pending request.
 */
export async function requestSkillAccess(name: string): Promise<{ id: string }> {
  const res = await authFetch(`/api/skills/${encodeURIComponent(name)}/access-request`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ verb: 'write' }),
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error ?? "Couldn't request access.");
  }
  return (await res.json()) as { id: string };
}

export interface LibrarySkill extends LibrarySkillSummary {
  /** The SKILL.md markdown body. */
  body: string;
  allowedTools?: string[];
  /** Repo-root-relative bundled file paths (SKILL.md itself is not listed). */
  files: string[];
  /**
   * `allowed-tools` entries that look like platform tools but name none the
   * caller can see. Advisory, and about the skill as it reads NOW — so the page
   * can say so on open, before anyone saves. Absent from a backend built before
   * the check existed.
   */
  warnings?: SkillToolWarning[];
}

/**
 * A skill that exists only on an open change request's branch — proposed, and
 * waiting on somebody to approve it. Separate from `LibrarySkillSummary`
 * because it is not in the catalog: nothing loads it, nothing runs it, and it
 * is visible only to its author and to whoever could approve it.
 */
export interface PendingSkillSummary extends LibrarySkillSummary {
  changeRequestNumber: number;
  branch: string;
  authorName: string;
  createdAt: string;
  /** True when the caller proposed it themselves. */
  isAuthor: boolean;
}

interface SkillFilePayload {
  name: string;
  file: string;
  path: string;
  content: string;
}

type GetSkillPayload =
  | { ok: true; kind: 'skill'; skill: LibrarySkill; warnings?: SkillToolWarning[] }
  | { ok: true; kind: 'file'; file: SkillFilePayload }
  | { ok: false; error: 'not_found' | 'forbidden' | 'invalid_file' };

export async function listSkills(): Promise<LibrarySkillSummary[]> {
  const data = await handleApiResponse<{ skills: LibrarySkillSummary[] }>(
    await authFetch('/api/skills'),
  );
  return data.skills;
}

export async function getSkill(name: string): Promise<LibrarySkill> {
  const data = await handleApiResponse<GetSkillPayload>(
    await authFetch(`/api/skills/${encodeURIComponent(name)}`),
  );
  if (!data.ok || data.kind !== 'skill') throw new Error("Couldn't load this skill.");
  // The warnings ride beside the skill on the wire (as `get_skill` returns
  // them); the page reads one object, so they are folded onto it here.
  return Array.isArray(data.warnings) ? { ...data.skill, warnings: data.warnings } : data.skill;
}

/**
 * Skills awaiting approval that the caller may see. The backend does the
 * filtering — author or possible approver — so this is a plain read.
 */
export async function listPendingSkills(): Promise<PendingSkillSummary[]> {
  const data = await handleApiResponse<{ skills: PendingSkillSummary[] }>(
    await authFetch('/api/skills/pending'),
  );
  // Guarded, not trusted: a backend BUILT BEFORE this route existed answers
  // through `/skills/:name` with `{ok:false}` — a 200 whose shape is not this
  // one. The review shelf degrading to empty is the right failure; `undefined`
  // reaching the item mapper took the whole library down (blank page).
  return Array.isArray(data.skills) ? data.skills : [];
}

/** Content of a bundled skill file. `file` is relative to the skill folder. */
export async function getSkillFile(name: string, file: string): Promise<string> {
  const data = await handleApiResponse<GetSkillPayload>(
    await authFetch(`/api/skills/${encodeURIComponent(name)}?file=${encodeURIComponent(file)}`),
  );
  if (!data.ok || data.kind !== 'file') throw new Error("Couldn't load this file.");
  return data.file.content;
}

// The cross-surface change-request reads (listOpenChangeRequests,
// listMyChangeRequests, readFileOnBranch) and the Knowledge propose flow
// live in `modules/change-requests/services/` now — this file keeps only
// what is specific to the Library's catalog and the per-skill propose flow.

/** The one suggestion branch per user per skill (see mocks/README.md — suggestions are git). */
export function suggestionBranchFor(userEmail: string, skillName: string): string {
  return `suggestions/${branchSegment(userEmail.split('@')[0])}/${branchSegment(skillName)}`;
}

export interface ProposeChangeInput {
  skillName: string;
  /** Repo-root-relative path of the file being proposed on. */
  repoRelativePath: string;
  /** The file's full new text — what the author typed in the editor. */
  content: string;
  /** Optional "why" — lands in the change-request description (appended on a later round). */
  note?: string;
  userEmail: string;
  userName: string;
  /** The caller's open change request for this skill, if any. */
  existingCr?: PullRequestSummary | null;
  /** The default branch of the repository the file is kept in: what the proposal starts from and is proposed into. */
  homeBranch?: string;
}

/**
 * Propose a change: commit the new text to the author's suggestion branch
 * (`suggestions/<user>/<skill>`, forked from the default branch) and make sure
 * an open change request against the default branch exists for it.
 *
 * Save = share: `writeFile` on the branch workspace auto-commits and pushes, so
 * the proposal is durable the moment this resolves — there is no local-only
 * state that could be lost between here and the owner reading it.
 *
 * One branch and one change request PER PERSON PER SKILL, not per file: a
 * proposal that rewrites a step and its example touches two files and is one
 * decision, so it has to arrive as one thing to approve.
 */
export async function proposeChange(
  input: ProposeChangeInput,
): Promise<{ branch: string; kbDirName: string; warnings?: SkillToolWarning[] }> {
  const home = input.homeBranch ?? DEFAULT_BRANCH;
  // The suggestion branch is made in the repository that keeps the file.
  const branch = input.existingCr?.branch ?? siblingBranch(home, suggestionBranchFor(input.userEmail, input.skillName));

  if (!input.existingCr) {
    try {
      await createBranch(encodeURIComponent(home), branch, home);
    } catch {
      // Branch may already exist from an earlier (merged/cancelled) round —
      // reuse it; the change request below is what makes it reviewable again.
    }
  }

  const { workspace } = await getOrCreateWorkspace(branch);
  const saved = await writeFile(
    workspace.id,
    `${workspace.kbDirName}/${input.repoRelativePath}`,
    input.content,
  );

  if (input.existingCr) {
    // A later round's "why" joins the request's description, after what is
    // already there — the author may edit their own request, and the
    // description is what the reviewer reads. The server appends to the text
    // as it holds it at the write, so a note or edit landing meanwhile stays.
    if (input.note) {
      await updateChangeRequest(input.existingCr.number, { appendDescription: input.note });
    }
  } else {
    await openChangeRequest({
      sourceBranch: branch,
      targetBranch: home,
      title: `Changes from ${input.userName}. ${input.skillName}`,
      description: input.note || undefined,
    });
  }
  return { branch, kbDirName: workspace.kbDirName, ...(saved?.warnings ? { warnings: saved.warnings } : {}) };
}

/**
 * What a brand-new SKILL.md contains: the Agent Skills frontmatter — the
 * skill's `name`, an empty `description` to fill in, and a first
 * `metadata.version` — and nothing else.
 *
 * Not zero bytes, and the difference matters. The catalog reads a skill's
 * description and version straight out of this frontmatter (`skills.service.ts`
 * `parseSkillFrontmatter`), so a file with no fence at all lists as a card with
 * a blank subtitle and no visible hint that a description is a thing it could
 * have. The fence is the shape of the thing; the emptiness of `description` is
 * the point. `name` is the folder's name, which is what the catalog would fall
 * back to anyway — written out because the Agent Skills format expects it, and
 * so a copy of the file carried elsewhere still says what it is. `version`
 * starts at `1.0.0`: `get_skill` can load a skill by version, and a skill
 * that never declared one has no history to load by.
 */
export function newSkillMarkdown(name: string): string {
  // Quoted: a folder name is free text short of `/` and `\`, and a bare
  // `#draft` or `a: b` would parse as a comment or a nested mapping.
  return `---\nname: ${JSON.stringify(name)}\ndescription:\nmetadata:\n  version: "1.0.0"\n---\n\n`;
}

export type CreateSkillInput = {
  /** The skill's name, which becomes its folder name. */
  name: string;
  userEmail: string;
  userName: string;
} & (
  | {
      /** The folder the skill lands in, as the catalogue names it: `<Space>/<folder>`. */
      parentPath: string;
      /** False (or unknown) routes the new file through a change request instead. */
      canWrite: boolean;
    }
  | {
      /**
       * The skill is the caller's own: it lands in their personal Skills &
       * Tools space (D121), which is made when they have none. Always a
       * direct write: the space is theirs alone.
       */
      personal: true;
    }
);

export interface CreatedSkill {
  /** Repo-root-relative path of the new `SKILL.md`; for a personal skill, its path inside the personal space. */
  repoRelativePath: string;
  /** Workspace-relative path — what the file route wants. Empty for a personal skill, which is in no workspace. */
  workspacePath: string;
  /** Where it landed: the default branch, or the author's suggestion branch. Empty for a personal skill, which is on no branch. */
  branch: string;
  /** True when it went in directly; false when it arrived as a change request. */
  direct: boolean;
  /** For a personal skill: the address of its page. Every other skill is opened by its workspace path and branch. */
  address?: string;
}

/** The person's own skill, written into their personal Skills & Tools space. */
async function createPersonalSkill(name: string): Promise<CreatedSkill> {
  const space = await ensurePersonalSpace('skills');
  const path = `${name}/SKILL.md`;
  // The panel's collision check runs against a list that can be stale, and a
  // save replaces what is there: asked first, so a skill of that name is not emptied.
  const taken = await readPersonalFile(space.id, path).then(
    () => true,
    () => false,
  );
  if (taken) throw new Error(`You already have a skill named ${name}.`);
  await savePersonalFile(space.id, path, newSkillMarkdown(name));
  return { repoRelativePath: path, workspacePath: '', branch: '', direct: true, address: personalSpaceAddress('skills', path) };
}

/**
 * Make a new, empty skill: `<parentPath>/<name>/SKILL.md`.
 *
 * The folder is not created separately — `writeFile` mkdir's the parents — so
 * this is one round trip, and there is no window in which an empty skill folder
 * exists without the file that makes it a skill.
 *
 * Where it lands depends on whether the caller may write the destination, which
 * is the same fork the "add" dialogs already describe in words: an owner's skill
 * goes straight onto the default branch, and everyone else's arrives on their
 * suggestion branch with a change request open against it. Callers get `direct`
 * back so they can say which of the two happened rather than guess.
 */
export async function createEmptySkill(input: CreateSkillInput): Promise<CreatedSkill> {
  if ('personal' in input) return createPersonalSkill(input.name);
  const parentPath = input.parentPath;
  // Kept where its folder's space is: that space's default branch, at the path from its repository's root.
  const place = cataloguePlaceOf(parentPath);
  if (!place) throw new Error(`${parentPath} is in no space.`);
  const repoRelativePath = `${place.path}/${input.name}/SKILL.md`;
  const content = newSkillMarkdown(input.name);

  if (!input.canWrite) {
    const { branch, kbDirName } = await proposeChange({
      skillName: input.name,
      repoRelativePath,
      content,
      userEmail: input.userEmail,
      userName: input.userName,
      homeBranch: place.branch,
    });
    return {
      repoRelativePath,
      workspacePath: `${kbDirName}/${repoRelativePath}`,
      branch,
      direct: false,
    };
  }

  const { workspace } = await getOrCreateWorkspace(place.branch);
  const workspacePath = `${workspace.kbDirName}/${repoRelativePath}`;
  // Exclusive create: the panel's collision check runs against a skill list
  // that can be stale, so the backend must be the one to refuse a name that
  // was claimed since — a plain write here would silently empty the existing
  // SKILL.md. The 409 surfaces through the panel's normal error toast.
  await writeFile(workspace.id, workspacePath, content, { ifAbsent: true });
  return { repoRelativePath, workspacePath, branch: place.branch, direct: true };
}

/**
 * Delete a skill folder or tool file, named by its catalogue path, from its
 * space's default branch — the plugin manager's "remove from plugin". One
 * call for both shapes: the backend's delete route recurses a folder into
 * per-file lock+commit cycles, and every one of those locks runs the
 * per-path ACL gate, so a caller who does not manage the plugin is refused
 * by the same rule that governs editing it.
 */
export async function removeLibraryItem(cataloguePath: string): Promise<void> {
  // An item of the person's own space is removed there: it is on no branch.
  const own = personalCataloguePlaceOf(cataloguePath);
  if (own) return removePersonalEntry(own.spaceId, own.inside);
  const place = cataloguePlaceOf(cataloguePath);
  if (!place) throw new Error(`${cataloguePath} is in no space.`);
  const { workspace } = await getOrCreateWorkspace(place.branch);
  await deleteFile(workspace.id, `${workspace.kbDirName}/${place.path}`);
}
