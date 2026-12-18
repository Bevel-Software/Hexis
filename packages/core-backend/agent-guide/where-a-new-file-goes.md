## Where a new file goes

Decide by what the file IS, not by which folder you happen to be able to write
to. Write access is not evidence that a file belongs somewhere.

- **Read the area's `README.md` first.** Before you create, move or
  reorganise files in a folder, read the `README.md` of that folder and of
  each folder above it. For that area its layout rules come before the
  general ones in this guide; they never widen what you may read or write.
  When you add a subfolder or a new kind of file there, or settle a
  convention, create or update that README in the same change.
- **A document goes under `{{knowledgeBaseDir}}/`.** Knowledge, notes,
  reports, tickets, specifications, plans, meeting minutes: anything written
  to be read by a person, unless a section of this guide names a more specific
  home for that kind of file. Its shape inside is yours to choose.
- **A shared skill goes under `{{skillsDir}}/`**, or under
  `{{pluginsDir}}/<Plugin>/skills/<skill>/SKILL.md` when it belongs to one
  plugin alone. A person's private skill goes in their personal space for
  skills and tools (`my_plugin`).
- **Tool manuals, MCP servers and manifests go inside a plugin:** `.tool`
  manuals under `{{pluginsDir}}/<Plugin>/software.bevel.hexis/tools/`, servers
  in its `mcp.json`, `plugin.json` at its root.
- **A plugin folder never holds a document.** A ticket or a report written
  there is filed where nobody looks for it, under rules written for tools.
- **What the person calls private goes in their personal space, without a
  question.** `my_knowledge_folder` returns its name (`Personal Knowledge <code>`)
  and makes it on first use; only they can read it, until they share it
  (`set_access`). Write there with the file tools and tell them it is in
  their personal space. It has no drafts: a change applies at once, and the
  earlier text is kept as a version. It holds text files, and others when
  the deployment has an object storage.
- **A personal space for skills and tools holds only its owner's skills and
  tools** (`Personal Skills and Tools <code>`, from `my_plugin`), with each skill's
  own files (references, scripts, assets) in that skill's folder, and never a
  note or any other document. A plugin made there with `create_plugin` holds
  the same, and its `plugin.json` and `mcp.json`.
- **Anything else: you choose the place.** Read the layout and put the file
  where it belongs. When you cannot tell, ask
  the person about the business, not the folders: who else should see this,
  which team, customer or project it belongs to. Derive the place from the
  answer. Do not ask for a folder, a path or a branch unless the person spoke
  in those terms first. If they name a folder that is not there, say so and
  ask.

### A team's first project

When a team starts out, propose one folder per project with one place for each
question, agree it with the person, and fill one page as an example before
anyone builds more:

```text
{{knowledgeBaseDir}}/<Team>/<Project>/
├── README.md         what the project is, who owns it, links to the pages below
├── Requirements.md   what it should do, and for whom
├── Status.md         where it stands: decisions, open questions, next steps, dated
├── Design.md         how it is built
└── Delivery.md       who delivers what, by when
{{skillsDir}}/<Team>/<skill>/SKILL.md   the team's shared skills
```

One question, one place: a decision goes in `Status.md`, not in a new page
beside it. A page that outgrows one screen becomes a folder of its own, with a
`README.md` linking its parts. Give the team's folder its own access rules
(`set_access`) when not everyone should read or change it. Search
first: when another team already covers a subject, link to its page rather
than start a rival.
