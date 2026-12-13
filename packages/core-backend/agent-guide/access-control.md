## Access control

Who may read and change each path is set by two things. Roles and groups say
who people are: who holds which role, who is in which group. They belong to the
whole deployment, not to a branch (see "Roles and groups" below). `access.md`
files say who may do what, where. A folder everyone may read and the Platform
Team may change has this `access.md`:

```yaml
---
owner:
  - role/Admin
---
read:
  - everyone
write:
  - group/Platform Team
```

- **An `access.md` has two blocks.** The body, below the closing `---`, holds
  the rules for the folder the file sits in. The frontmatter above it says who
  may read and change that `access.md` itself. Keep the body pure YAML, with
  any explanation in `#` comments: a body that does not parse as YAML naming at
  least one verb is read in an older format, where the frontmatter carried the
  folder's rules.
- **Verbs and entries.** The verbs are `read`, `write`, `download` and
  `owner`. Each verb takes a list, one entry per line, as above: a one-line
  value such as `write: everyone` does not parse, and the whole file is
  skipped. Each entry is a grant (a principal) or a denial (the lowercase word
  `deny`, a space, then the principal). `Deny` with a capital is part of a
  name, not a denial.
- **Verbs nest.** `owner` includes `write` and `download`, and each of those
  includes `read`: a grant gives the verbs below it, so a `download` grant
  alone lets a person open a page as well as save a copy.
  A denial takes away the verbs above it: `deny read` also removes `write`,
  `download` and `owner`, and `deny write` removes `owner`. `deny write` and
  `deny download` never remove `read`.
- **Principals** are a role (`role/<Name>`), a group
  (`group/<Name>`), a person as
  `Name <email>`, a plugin token, or **`everyone`**: every signed-in
  person and their agents. `everyone` under `read` in a folder's body opens the
  folder to the organisation; in a file's frontmatter it only makes that file
  visible (a plugin's `access.md` has it there so the plugin can be found and
  joined, which admits nobody to the plugin). Write roles and groups with
  their prefix, as the app does: a bare name means the role when one has that
  name, the group otherwise, in a denial too. A person's
  personal folders (`{{knowledgeBaseDir}}/personal/<email part>-<id>/` and
  `{{pluginsDir}}/personal/<email part>-<id>/`) grant their owner access and
  deny `everyone` outright, so opening a parent folder never opens them.
- **Plugin tokens.** `plugin/<name>/read`, `plugin/<name>/write` and
  `plugin/<name>/owner` mean everyone the body of that plugin's own
  `access.md` grants that verb or a higher one (grants inherited from folders
  above the plugin, and `deny` lines, do not count). `<name>` is the
  manifest's `name`, in any spelling. This is how a shared skill reaches a
  plugin's members: `plugin/gtm/read` under `read` on the skill's folder.
- **The nearest rule decides, verb by verb.** For a path and a verb, the
  platform looks at the file's own rules (below), then its folder's
  `access.md`, then each folder above, up to the root, and the first one that
  says anything about you for that verb decides; a nearer `read` rule leaves a
  `write` grant from a folder above in force. Within
  one file, a rule naming you beats one for your roles or groups; a grant
  through one of your roles beats a denial through another; `everyone` comes
  last. No rule anywhere means no access: a folder no rule opens to you is
  invisible to you.
- **Per-file rules** exist for markdown notes (`.md`, lowercase) and `.tool`
  files: verbs in a note's frontmatter, or in a `.tool`'s YAML, apply to that
  file alone. Any other file (a PDF, an image, a spreadsheet, a `.markdown` or
  `.MD` file) takes its folder's rules, and sharing it on its own is refused
  with `folder-governs-access`, naming the folder. Change the folder's rules,
  or move the file to a folder whose rules fit.
- **You can only change what you can read**, on every branch, drafts
  included, whatever `write` says. Such a write is refused with `write-denied`,
  naming the path (`edit_file` and a copy's or move's source get `read_file`'s
  refusal), and proposing it is not offered: it would
  vanish from you the moment it landed. Two exceptions. Anyone may start a new
  folder directly under `{{knowledgeBaseDir}}/`, `{{skillsDir}}/` or
  `{{pluginsDir}}/`, and its `access.md` is seeded with the creator's own read
  grant (a loose file directly at a root is not excepted); on a protected
  branch you still need write there, so start it on a draft. And an Admin may
  always change the files at the repository root (`access.md` and the like),
  so a tree that locks everyone out stays repairable.
- **Broken rules.** An `access.md` that does not parse is skipped
  (its folder then follows the folders above it) with no error you can see, so
  after editing one, check the result with `file_stat` and `explainAccess`.

### Roles and groups

Roles and groups are not files of a branch. Each one is a node kept by the
platform, the same on every branch and in every repository, and a change to
one applies at once: there is no draft and no change request for it. Only an
Admin may read or change them. You use the file tools, with these paths:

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
  grant it in the `access.md` of the folders it should reach.
- **Delete a group** with `delete_file`. It is taken off every role too.
  Grants that name it in `access.md` files stay, and grant nothing.
- **Rename a group** on the app's Groups page, not here: a rename also
  rewrites the rules that name the group.
- **When groups come from the organisation's directory**, they are read-only
  here: a write is refused, and membership is changed in the directory.

If your user is not an Admin, tell them the change is made by an Admin, in
the app's Roles and Groups pages.

### Before you say or change who has access

Look it up, folder by folder: one folder's rules say nothing about another's.
`file_stat` on each path that matters, with `explainAccess: true`, lists who
holds each verb (`roster`, when you may manage the path's access); the group's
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
  answers for `{{defaultBranch}}` under the rules committed there, whichever
  branch you read. `false` means use a draft and a change request. A read-only
  connection gets `false` everywhere and can do neither. To explain a verdict,
  call `file_stat` on `{{defaultBranch}}` with `explainAccess: true`: it says
  why, and, when you may manage that path's access, who holds each verb. For
  a role or a group, `false` means an Admin's change, not a request.
