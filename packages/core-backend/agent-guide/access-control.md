## Access control

Who may read and change each path is set by two things. Roles and groups say
who people are: who holds which role, who is in which group (see "Roles and
groups" below). Access rules say who may do what, on a file, a folder, or every
node of a kind. Both belong to the whole deployment, not to a branch.

- **Read access with `get_access`, change it with `set_access`** (or in the
  app's Share dialog). A change applies at once, on every branch. It is not
  part of a draft or a change request, and it is recorded. Name no branch: a
  path that exists only in a draft has no access of its own yet, so publish it
  first.
- **`access.md` is written by Hexis.** Each folder with rules has one, for
  whoever reads the repository. No tool writes, moves or deletes one, and an
  archive lands without it. Changing it in the repository changes nothing.
- **Verbs and entries.** The verbs are `read`, `write`, `download` and
  `owner`. A rule is a grant, or a denial with `set_access`'s `deny`.
- **Verbs nest.** `owner` includes `write` and `download`, and each of those
  includes `read`: a grant gives the verbs below it, so a `download` grant
  alone lets a person open a page as well as save a copy.
  A denial takes away the verbs above it: `deny read` also removes `write`,
  `download` and `owner`, and `deny write` removes `owner`. `deny write` and
  `deny download` never remove `read`.
- **Principals** are a role (`role/<Name>`), a group
  (`group/<Name>`), a person as
  `Name <email>`, a plugin's group, or **`everyone`**: every signed-in person
  and their agents. A bare name means the role when one has that name, the
  group otherwise. A person's personal folders grant their owner access and
  deny `everyone` outright, Admin included, so opening a parent folder never
  opens them.
- **Plugin groups.** `plugin/<name>/read`, `plugin/<name>/write` and
  `plugin/<name>/owner` mean everyone the plugin's own folder grants that verb
  or a higher one. This is how a shared skill reaches a plugin's members:
  grant `plugin/gtm/read` read on the skill's folder.
- **The nearest rule decides, verb by verb.** For a path and a verb, the
  platform looks at the file's own rules, then its folder's, then each folder
  above, up to the top of the space, and the first that says anything about
  you for that verb decides. Within one place, a rule naming you beats one for
  your roles or groups; a grant through one of your roles beats a denial
  through another; `everyone` comes last. No rule anywhere means no access:
  a folder no rule opens to you is invisible to you. An Admin may always read
  and write at the top of a space, never in a personal folder.
- **You can only change what you can read**, on every branch, drafts
  included, whatever `write` says. Such a write is refused with `write-denied`,
  naming the path (`edit_file` and a copy's or move's source get `read_file`'s
  refusal), and proposing it is not offered: it would vanish from you the
  moment it landed. One exception: anyone may start a new folder at the top
  of a space, and it gets a read rule for its creator.
- **On a draft, what has rules of its own is not moved or renamed**, nor a
  folder holding something that has: move it on `{{defaultBranch}}`. A copy
  takes the rules of where it lands.

### Roles and groups

Roles and groups are not files of a branch. Each one is a node kept by the
platform, the same on every branch and in every repository, and a change to
one applies at once: there is no draft and no change request for it. An Admin
changes them; who may read them follows the rules on `Nodes/role` and
`Nodes/group` (`get_access` shows them). You use the file tools, with these
paths:

- `Nodes/role/<id>` is one role, `Nodes/group/<id>` is one group. The id is
  the name in lowercase with hyphens (`Platform Team` is `platform-team`).
  `list_files` on `Nodes/role` or `Nodes/group` lists them; `grep` with
  `path: Nodes` searches them.
- `read_file` gives the node as text. `write_file` (with `mode: overwrite`)
  and `edit_file` change it, on `{{defaultBranch}}` only: a write on a draft
  is refused, because roles and groups are not part of a draft.

```yaml
name: Reviewer
members:
  - lee@example.com
  - group:platform team
```

**A role** is an app role: a capability the platform defines and acts on
(`Admin` is one), with the people who hold it. The set of roles is pre-set,
and a role is not a way to name a team. The deployment admin (the server's
`ADMIN_EMAIL`) is always an Admin, whoever the role lists.

- **Agents never create or rename roles.** Add people to a role that exists,
  or remove them, and nothing more. A write that would make a role is refused
  with a 422 saying roles are set by the app. Relay that to your user.
- **A member `group:<name>` gives the role to a group**: everyone in the
  group now, and anyone added later. The name is matched without regard to
  case. A group that does not exist is refused with a 422 and nothing is
  saved. `Admin` must keep at least one member listed by email. Give `Admin`
  to a group only when your user is an Admin and asks for exactly that.
- **A denial** of the role (`deny role/Reviewer`) covers everyone who holds
  it through a group too. To deny the group instead, write
  `deny group/Platform Team`.

**A group** is a set of people: a team, a project, a customer. A group lists
emails only, never another group.

- **A "new role" is usually a group.** It is when the name says who the
  people are, not a capability the platform has. Make the group (write
  `Nodes/group/<id>` with its `name` and `members`, `mode: create`), then
  grant it access with `set_access` on the folders it should reach.
- **Delete a group** with `delete_file`. It is taken off every role, and its
  rules go with it.
- **Rename a group** on the app's Groups page. Its rules keep working under
  the new name.
- **When groups come from the organisation's directory**, they are read-only
  here: a write is refused, and membership is changed in the directory.

If your user is not an Admin, tell them the change is made by an Admin, in
the app's Roles and Groups pages.

### Before you say or change who has access

Look it up, folder by folder: one folder's rules say nothing about another's.
`get_access` on each path that matters lists who holds each verb and where
it comes from (`file_stat` with `explainAccess: true` says why you hold
yours); the group's
node (`Nodes/group/<id>`, for an Admin) says who is in each group, the person
you are helping included. It does not judge one named person for you. Then name the people: who can do it
now and, for a move or a rule change, who gains and who loses. When they
already have it, say so and stop: offer no change to rules that do what they
asked.

**Approving a change takes `write`, not `owner`.** One person who may write
the file is enough: anyone under `write`, group and role members and the
person you are helping included. A moved file also takes a writer of the
path it leaves.

### Direct writes vs change requests

- A person, or an agent acting for them, with **write or owner on every file a
  change touches** may write directly to a protected branch. Prefer a change
  request when in doubt, when the change is large, or when it touches content
  they do not own.
- Without that access, the change goes through a **draft and a change
  request**, approved by a writer of each affected file that has one.
  Agents carry exactly their user's access, never more.
- **Check `canWrite` before offering a direct write.** `list_skills` reports
  it for a skill's `SKILL.md`; `get_skill` for every file of the skill (or, with
  `file`, for that file alone); `list_files` and `read_file` per path. It
  answers for `{{defaultBranch}}`, whichever branch you read. `false` means use a draft and a change request. A read-only
  connection gets `false` everywhere and can do neither. To explain a verdict,
  call `file_stat` on `{{defaultBranch}}` with `explainAccess: true`: it says
  why, and, when you may manage that path's access, who holds each verb. For
  a role or a group, `false` means an Admin's change, not a request.
