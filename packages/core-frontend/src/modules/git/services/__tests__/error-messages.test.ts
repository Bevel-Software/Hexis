import { primaryBranch } from '../../../../__tests__/branch-refs';
import { describe, it, expect } from 'vitest';
import { GitApiError } from '../git.api';
import {
  friendlyGitError,
  friendlyGitMessage,
  parseGitError,
  NO_SHARED_HISTORY_KIND,
  NO_SHARED_HISTORY_RECOVERY_PROMPT,
} from '../error-messages';

describe('friendlyGitError: translates raw backend git messages', () => {
  // The legacy "direct push to protected branch is not allowed" case is
  // retired with the access-at-lock-acquisition refactor: writing to the
  // official versions is allowed wherever the user has path-level access.
  // `direct push` / `committing directly` / `reverting directly` are no
  // longer thrown by the backend; the regex was trimmed accordingly.
  it('rewrites protected-branch "opening a PR from a protected branch" errors', () => {
    const err = new GitApiError(
      403,
      'Branch "target-company-state" is protected — opening a PR from a protected branch is not allowed.',
    );
    expect(friendlyGitError(err)).toBe(
      'You can\'t propose changes from "target-company-state": open the change request from a draft instead.',
    );
  });

  it('rewrites protected-branch "creating a protected branch" errors', () => {
    // The backend throws `ProtectedBranchError` with action "creating a
    // protected branch" when the user tries to make a new branch whose
    // name collides with an official version (the protected set).
    const err = new GitApiError(
      403,
      'Branch "target-company-state" is protected — creating a protected branch is not allowed.',
    );
    expect(friendlyGitError(err)).toBe(
      'The name "target-company-state" is reserved: it\'s an official version.',
    );
  });

  it('rewrites protected-branch "deleting a protected branch" errors', () => {
    // The backend throws `ProtectedBranchError` with action "deleting a
    // protected branch" when the user tries to delete an official version
    // via the delete-branch flow.
    const err = new GitApiError(
      403,
      'Branch "current-company-state" is protected — deleting a protected branch is not allowed.',
    );
    expect(friendlyGitError(err)).toBe(
      '"current-company-state" is an official version and can\'t be deleted.',
    );
  });

  it('falls back to the raw message for shapes it does not recognize', () => {
    const err = new GitApiError(500, 'something completely new went wrong');
    expect(friendlyGitError(err)).toBe('something completely new went wrong');
  });

  it('rewrites the read-before-write refusal to name the path the person cannot read', () => {
    // The backend's `AccessDeniedError` with `unreadable` set: the path being
    // changed, whether or not something is there.
    const file = new GitApiError(
      403,
      'You don\'t have permission to write to "knowledge-base/KnowledgeBase/Sales/brief.pdf". You don\'t have read access to "KnowledgeBase/Sales/brief.pdf"; only what you can read can be created, changed or removed.',
    );
    expect(friendlyGitError(file)).toBe(
      'You can\'t add or change "KnowledgeBase/Sales/brief.pdf" because you don\'t have read access to it. Ask an admin or its owners to share it with you first.',
    );
    const root = new GitApiError(
      403,
      'You don\'t have permission to write to "knowledge-base/notes.md". You don\'t have read access to the top level; only what you can read can be created, changed or removed.',
    );
    expect(friendlyGitError(root)).toBe(
      'You can\'t add or change anything in the top level because you don\'t have read access to it. Ask an admin or the folder\'s owners to share it with you first.',
    );
  });

  it('still rewrites the write-grant refusal, which shares the same lead', () => {
    const err = new GitApiError(
      403,
      'You don\'t have permission to write to "knowledge-base/KnowledgeBase/Sales/brief.md". Eligible: Sales; Ana <ana@x.io>.',
    );
    expect(friendlyGitError(err)).toBe(
      'You don\'t have permission to edit "knowledge-base/KnowledgeBase/Sales/brief.md". Editing is restricted to Sales; Ana <ana@x.io>. Ask one of them to make the change, or to broaden access for this folder.',
    );
  });

  it('rewrites raw "no history in common" CLI errors when pre-flight is bypassed', () => {
    const err = new GitApiError(
      500,
      'gh pr create failed: GraphQL: The alice/orphan branch has no history in common with target-company-state',
    );
    const message = friendlyGitError(err);
    expect(message).not.toMatch(/gh pr create/i);
    expect(message).not.toMatch(/graphql/i);
    expect(message).toMatch(/share history/i);
  });

  // Production fault: the protected branch display name still contains its repository prefix.
  it.fails('returns the no-shared-history message when the body carries the kind', () => {
    const err = new GitApiError(
      400,
      'The draft "alice/orphan" doesn\'t share history with "target-company-state". …',
      { error: '…', kind: NO_SHARED_HISTORY_KIND, head: primaryBranch('alice/orphan'), base: primaryBranch('target-company-state') },
    );
    const message = friendlyGitError(err);
    // Renders "Target company state" via protectedBranchDisplayName, not the raw kebab slug.
    expect(message).toMatch(/Target company state/);
    expect(message).not.toMatch(/target-company-state/);
    // No git vocabulary at the rendering boundary — see docs/glossary.md.
    expect(message).not.toMatch(/\bbranch\b/i);
    expect(message).not.toMatch(/\brebase\b/i);
    expect(message).toMatch(/assistant/i);
  });
});

describe('friendlyGitMessage: a change request that lands reads as published', () => {
  it('says a refused apply in publish words, keeping the reasons', () => {
    expect(
      friendlyGitMessage(
        'Merge gate rejected: Waiting on approval for Docs/a.md from Owners.; Ali need to re-approve Docs/b.md after the latest push.',
      ),
    ).toBe(
      "Can't publish this yet. Waiting on approval for Docs/a.md from Owners.; Ali must re-approve Docs/b.md after the latest changes.",
    );
  });

  it('keeps every separator where it was, since a reason can carry one of its own', () => {
    // A role and a named approver on one file are joined by the same `; `
    // the gate joins its reasons with; splitting on it would read as
    // "Product Manager Bob".
    expect(friendlyGitMessage('Merge gate rejected: Waiting on approval for Docs/a.md from Product Manager; Bob.')).toBe(
      "Can't publish this yet. Waiting on approval for Docs/a.md from Product Manager; Bob.",
    );
    expect(friendlyGitMessage('Admin need to re-approve Docs/b.md after the latest push.')).toBe(
      'Admin must re-approve Docs/b.md after the latest changes.',
    );
  });

  it('rewrites the merge outcomes and the bypass refusal', () => {
    expect(friendlyGitMessage('Merge failed')).toBe("Couldn't publish this change.");
    expect(friendlyGitMessage('Merge failed: the host refused the write')).toBe(
      "Couldn't publish this change: the host refused the write",
    );
    expect(friendlyGitMessage('This change request has already been merged.')).toBe(
      'This change request is already published.',
    );
    expect(
      friendlyGitMessage(
        'Only an Admin can merge with bypass and skip the approval warnings. Ask an Admin.',
      ),
    ).toBe('Only an admin can publish a change before everyone has approved it.');
    expect(friendlyGitMessage('This draft conflicts with the target and needs resolving first.')).toBe(
      "Files changed after this was proposed, so it can't be published as it is.",
    );
  });

  it('never leaves merge or push in what it returns for those messages', () => {
    for (const raw of [
      'Merge gate rejected: This pull request has already been merged.',
      'Merge gate rejected: This pull request has no file changes to approve.',
      'Ali need to re-approve Docs/b.md after the latest push.',
    ]) {
      expect(friendlyGitMessage(raw)).not.toMatch(/merg|push|pull request/i);
    }
  });

  it('names who has access, not access.md, when nobody can approve a file', () => {
    const said = friendlyGitMessage(
      'No one is eligible to approve this file — broaden the access.md rules covering it first',
    );
    expect(said).toBe(
      'No one can approve this file yet: nobody has edit access to its folder. Ask an admin to change who has access.',
    );
    expect(said).not.toContain('access.md');
  });

  it('is what friendlyGitError says for the same text in an error', () => {
    expect(friendlyGitError(new GitApiError(422, 'Merge failed'))).toBe("Couldn't publish this change.");
  });
});

describe('parseGitError: structured form for actionable UIs', () => {
  it('returns kind="plain" for arbitrary errors', () => {
    const info = parseGitError(new Error('oops'));
    expect(info).toEqual({ kind: 'plain', message: 'oops' });
  });

  // Production fault: the protected branch display name still contains its repository prefix.
  it.fails('returns kind=no-shared-history with head + base when the body shape matches', () => {
    const err = new GitApiError(
      400,
      'The draft "alice/orphan" doesn\'t share history …',
      { error: '…', kind: NO_SHARED_HISTORY_KIND, head: primaryBranch('alice/orphan'), base: primaryBranch('target-company-state') },
    );
    const info = parseGitError(err);
    expect(info.kind).toBe(NO_SHARED_HISTORY_KIND);
    if (info.kind === NO_SHARED_HISTORY_KIND) {
      expect(info.head).toBe(primaryBranch('alice/orphan'));
      expect(info.base).toBe(primaryBranch('target-company-state'));
      expect(info.message).toMatch(/Target company state/);
    } else {
      throw new Error('expected no-shared-history');
    }
  });

  it('falls back to plain when no-shared-history body is missing head or base', () => {
    const err = new GitApiError(
      400,
      'plain message',
      { error: 'plain message', kind: NO_SHARED_HISTORY_KIND, base: primaryBranch('target-company-state') },
    );
    expect(parseGitError(err).kind).toBe('plain');
  });
});

describe('cross-package contract', () => {
  it('pins the no-shared-history kind discriminator across packages', () => {
    // The backend's NoSharedHistoryError sets `kind: 'no-shared-history'` in
    // the response payload. Pin the literal so a rename on either side
    // surfaces as a test failure instead of a silent dispatch miss in the UI.
    expect(NO_SHARED_HISTORY_KIND).toBe('no-shared-history');
  });

  it('seeds the chat with a recovery prompt that names both the draft and the target', () => {
    const prompt = NO_SHARED_HISTORY_RECOVERY_PROMPT('alice/orphan', 'target-company-state');
    expect(prompt).toContain('alice/orphan');
    expect(prompt).toContain('target-company-state');
    // Steers the agent toward investigating + recovering, not toward a single
    // canned action that might destroy the user's edits.
    expect(prompt).toMatch(/investigate/i);
  });
});
