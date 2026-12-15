# Upgrade proof results

- old: `c071a5f Merge pull request #652 from Bevel-Software/feat/suggest-bots`
- new: `0ca8a15e4 fix: a listing names a folder only to who may read it or something in it`
- run: 2026-12-15T14:25:58Z

### Starts
| Result | Check | Detail |
|---|---|---|
| PASS | 1st start: /api/ready | 200 |
| NOTE | 1st start: warn/error lines | {"level":40,"time":1797344759437,"service":"hexis","module":"setup","msg":"The environment still sets what used to name the deployment's repository (gitMode). It is no longer read: the repository is kept in the database, and changed in its space's settings. Remove these variables."}  |
| PASS | 1st start: no overlapping queries on one connection | probe: 0; pg warning: 0 |
| NOTE | 1st start: commits made by the start | 16 by Bevel Workflow |

### After the first start
| Result | Check | Detail |
|---|---|---|
| PASS | spaces for KnowledgeBase, Skills, Plugins | GET /api/spaces → KnowledgeBase, Plugins, Skills |
| NOTE | read KnowledgeBase/access.md | rewritten from the access settings (intended) |
| PASS | read KnowledgeBase/Engineering/Runbook.md (same body; id block allowed) | id block added |
| PASS | read KnowledgeBase/Sales/Pricing.md (same body; id block allowed) | id block added |
| PASS | read KnowledgeBase/Engineering/Overview.md (same body; id block allowed) | id block added |
| PASS | read KnowledgeBase/Engineering/History.md (same body; id block allowed) | id block added |
| PASS | read KnowledgeBase/Secret/Plan.md (same body; id block allowed) | id block added |
| NOTE | read KnowledgeBase/Secret/access.md | rewritten from the access settings (intended) |
| NOTE | read KnowledgeBase/Restricted/access.md | rewritten from the access settings (intended) |
| PASS | read KnowledgeBase/Restricted/Hidden.md (same body; id block allowed) | id block added |
| PASS | read KnowledgeBase/Restricted/Inner/ForBob.md (same, apart from an id line) | {"path":"knowledge-base/KnowledgeBase/Restricted/Inner/ForBob.md","content":"---\nid: forbob\nread:\n  - Bob Tester <bob@example.test>\n---\n# For bob\n\nBob may read this page.\n","canWrite":true} |
| PASS | read Skills/Engineering/release-notes/SKILL.md (same, apart from an id line) | {"path":"knowledge-base/Skills/Engineering/release-notes/SKILL.md","content":"---\nid: release-notes\nname: release-notes\ndescription: Write release notes for a demo release.\n---\n\n# Release notes\n\n1. Read the Runbook.\n2. List the changes.\n","canWrite":true} |
| PASS | read Plugins/Weather/skills/forecast/SKILL.md (same, apart from an id line) | {"path":"knowledge-base/Plugins/Weather/skills/forecast/SKILL.md","content":"---\nid: forecast\nname: forecast\ndescription: Give a weather forecast with the weather tool.\n---\n\n# Forecast\n\nCall the weather tool for the city.\n","canWrite":true} |
| PASS | read Plugins/Weather/software.bevel.hexis/tools/weather.tool (same body; id block allowed) | identical |
| PASS | PNG byte for byte | 120 bytes sha256 cb853cb0531ff8c8… |
| PASS | list_skills (admin) | forecast, my-notes, release-notes |
| PASS | get_skill forecast | Plugins/Weather/skills/forecast |
| PASS | get_skill my-notes | Plugins/personal/admin-b69c4f39-ef44-4a45-963c-955e72ccb9c9/skills/my-notes |
| PASS | get_skill release-notes | Skills/Engineering/release-notes |
| PASS | list_tool_setup (admin) has weather_api, my_personal_tool | my_personal_tool, weather_api |
| PASS | GET /api/tools has weather_api | my_personal_tool, weather_api |
| PASS | GET /api/tools/weather_api/manual | 200 |
| PASS | access rule denies bob KnowledgeBase/Secret/Plan.md | The "read_file" tool failed: You don't have permission to read "knowledge-base/KnowledgeBase/Secret/Plan.md". |
| PASS | bob reads KnowledgeBase/Sales/Pricing.md |  |
| PASS | admin reads KnowledgeBase/Secret/Plan.md |  |
| PASS | bob: list_files KnowledgeBase/personal shows what it showed on 0.46 | 0.46: []; now: [] |
| PASS | admin: list_files KnowledgeBase/personal still shows their own folder | ["admin-b69c4f39-ef44-4a45-963c-955e72ccb9c9"] |
| PASS | bob: list_files KnowledgeBase lists Restricted (denied folder holding a file he may read) | now: ["Engineering","How to get started.md","Images","Restricted","Sales","access.md","personal"]; 0.46: ["Engineering","How to get started.md","Images","Restricted","Sales","Secret","access.md","personal"] |
| FAIL | bob: list_files KnowledgeBase/Restricted lists Inner and not Hidden.md | now: The "list_files" tool failed: You don't have permission to read "knowledge-base/KnowledgeBase/Restricted".; 0.46: The "list_files" tool failed: You don't have permission to read "knowledge-base/KnowledgeBase/Restricted". |
| PASS | bob reads KnowledgeBase/Restricted/Inner/ForBob.md | 0.46: true |
| PASS | bob is refused KnowledgeBase/Restricted/Hidden.md | The "read_file" tool failed: You don't have permission to read "knowledge-base/KnowledgeBase/Restricted/Hidden.md". |
| PASS | bob: grep "todo" names nothing under admin's personal folder | {"matches":[],"truncated":false} |
| PASS | bob: grep "Finish the upgrade proof" names nothing under admin's personal folder | {"matches":[],"truncated":false} |
| PASS | bob: grep "." in KnowledgeBase/personal names nothing under admin's personal folder | {"matches":[],"truncated":false} |
| PASS | bob: grep "." in KnowledgeBase/personal/admin-b69c4f39-ef44-4a45-963c-955e72ccb9c9 names nothing under admin's personal folder | The "grep" tool failed: You don't have permission to read "knowledge-base/KnowledgeBase/personal/admin-b69c4f39-ef44-4a45-963c-955e72ccb9c9". |
| NOTE | bob: grep in admin's folder answers as for a folder that does not exist | real: The "grep" tool failed: You don't have permission to read "knowledge-base/KnowledgeBase/personal/admin-b69c4f39-ef44-4a45-963c-955e72ccb9c9". / missing: The "grep" tool failed: Nothing to search: there is no file or directory at "knowledge-base/KnowledgeBase/personal/admin-00000000-ef44-4a45-963c-955e72ccb9c9" i |
| PASS | bob: recursive list_files walk of KnowledgeBase names nothing under admin's personal folder | 12 entries; under personal: ["KnowledgeBase/personal"] |
| NOTE | bob: the walk reaches ForBob.md and not Hidden.md (same cause as the Restricted listing) | ["KnowledgeBase/Restricted"] |
| PASS | bob: GET /api/workspace/~primary~main/kb-files names nothing under admin's personal folder | 200 |
| PASS | bob: app tree GET /api/workspace/~primary~main/files shows no admin-<id> | 200 |
| PASS | marketplace (admin) before my_plugin = 0.46 | 9 SKILL.md: plugins/hexis-all/skills/forecast/SKILL.md, plugins/hexis-all/skills/my-notes/SKILL.md, plugins/hexis-all/skills/release-notes/SKILL.md, plugins/skills-and-knowledge/skills/my-notes/SKILL.md, plugins/skills-and-knowledge/skills/release-notes/SKILL.md, plugins/weather/skills/forecast/SKILL.md, skills/forecast/SKILL.md, skills/my-notes/SKILL.md, skills/release-notes/SKILL.md |
| PASS | marketplace (bob) before my_plugin = 0.46 | 0 SKILL.md: (none) |
| PASS | draft holds its edits (incl. the save uncommitted at stop) | {"changed":["KnowledgeBase/Engineering/DraftOnly.md","KnowledgeBase/Engineering/Runbook.md"],"uncommitted":["KnowledgeBase/Engineering/PendingSave.md"]} |
| PASS | CR #1 still open | open |
| PASS | CR #2 still merged | merged |
| PASS | draft merges (as a change request) | {"number":3,"url":"http://127.0.0.1:3101/change-requests/3","outcome":{"kind":"merged","sha":"fef862f388a17e172aecc13734d1520c6708b123","mergedAt":"2026-12-15T14:26:17.274Z"},"approved":["KnowledgeBase/Engineering/DraftOnly.md","KnowledgeBase/Engineering/PendingSave.md","KnowledgeBase/Engineering/Ru |
| PASS | open CR #1 merges | {"number":1,"url":"http://127.0.0.1:3101/change-requests/1","outcome":{"kind":"merged","sha":"ff3020b2af8f56e1b3991e3483609cb687d12fba","mergedAt":"2026-12-15T14:26:18.008Z"},"approved":["KnowledgeBase/Sales/Discounts.md"]} |
| PASS | after merge, main has KnowledgeBase/Engineering/PendingSave.md |  |
| PASS | after merge, main has KnowledgeBase/Sales/Discounts.md |  |
| PASS | link target KnowledgeBase/Engineering/Runbook.md resolves | 200 {"id":"runbook"} |
| PASS | link target KnowledgeBase/Sales/Pricing.md resolves | 200 {"id":"pricing"} |
| PASS | history keeps the old commits | 3 commits: 6b1b5fac 5b9ce9f7 cb259835 |

### Personal space move (my_plugin, my_knowledge_folder)
| Result | Check | Detail |
|---|---|---|
| NOTE | my_plugin | {"path":"admin's Skills and Tools","skillsDir":"admin's Skills and Tools","created":true} |
| NOTE | my_knowledge_folder | {"path":"admin's Knowledge","created":true} |
| PASS | old personal page is in the personal knowledge space | spaces: admin's Knowledge, admin's Skills and Tools; top: admin's Knowledge/Todo.md, admin's Skills and Tools/skills, admin's Skills and Tools/software.bevel.hexis |
| PASS | old personal skill and tool are in the personal skills space |  |
| NOTE | old personal path in the repository after the move | gone from the repository |
| PASS | list_tool_setup (admin) after the move | my_personal_tool, weather_api |
| PASS | GET /api/tools/my_personal_tool/manual | 200 |
| PASS | marketplace (admin) after the move has my-notes and the shared skills | plugins/hexis-all/skills/forecast/SKILL.md, plugins/hexis-all/skills/my-notes/SKILL.md, plugins/hexis-all/skills/release-notes/SKILL.md, plugins/skills-and-knowledge/skills/my-notes/SKILL.md, plugins/skills-and-knowledge/skills/release-notes/SKILL.md, plugins/weather/skills/forecast/SKILL.md, skills/forecast/SKILL.md, skills/my-notes/SKILL.md, skills/release-notes/SKILL.md |
| PASS | marketplace (bob) has nothing of admin's | 0 SKILL.md |
| PASS | marketplace (admin) through git clone /git/marketplace.git | 9 SKILL.md |

### Bob sees nothing of admin's
| Result | Check | Detail |
|---|---|---|
| PASS | list_skills (bob) has no my-notes | (empty) |
| PASS | list_tool_setup (bob) has no my_personal_tool | (empty) |
| PASS | GET /api/tools/my_personal_tool/manual (bob) → 404 | 404 |

### App endpoints (as the frontend calls them)
| Result | Check | Detail |
|---|---|---|
| PASS | admin: GET /api/config | 200 |
| PASS | admin: GET /api/spaces | 200 |
| PASS | admin: GET /api/auth/me | 200 |
| PASS | admin: GET /api/workspace | 200 |
| PASS | admin: GET /api/workspace?branch=~primary~main | 200 |
| PASS | admin: GET /api/workspace/~primary~main/files | 200 |
| PASS | admin: GET /api/workspace/~primary~main/kb-files | 200 |
| PASS | admin: GET /api/workspace/~primary~main/workflow/branches | 200 |
| PASS | admin: GET /api/workspace/~primary~main/file?path=knowledge-base/KnowledgeBase/Engineering/Overview.md | 200 |
| NOTE | admin: GET /api/workspace?branch=main (a 0.46 URL's branch) | 404 {"kind":"branch-not-found","branch":"main","error":"There is no branch named main. A branch belongs to the repository of a space: when several spaces could hold |
| PASS | bob: GET /api/config | 200 |
| PASS | bob: GET /api/spaces | 200 |
| PASS | bob: GET /api/auth/me | 200 |
| PASS | bob: GET /api/workspace | 200 |
| PASS | bob: GET /api/workspace?branch=~primary~main | 200 |
| PASS | bob: GET /api/workspace/~primary~main/files | 200 |
| PASS | bob: GET /api/workspace/~primary~main/kb-files | 200 |
| PASS | bob: GET /api/workspace/~primary~main/workflow/branches | 200 |
| PASS | bob: GET /api/workspace/~primary~main/file?path=knowledge-base/KnowledgeBase/Engineering/Overview.md | 200 |
| NOTE | bob: GET /api/workspace?branch=main (a 0.46 URL's branch) | 404 {"kind":"branch-not-found","branch":"main","error":"There is no branch named main. A branch belongs to the repository of a space: when several spaces could hold |

### Second start
| Result | Check | Detail |
|---|---|---|
| PASS | 2nd start: no new commit on any branch | refs/heads/main 2984d110b950907240d06c1cc73a24fd88ee89d8  |
| NOTE | 2nd start: warn/error lines | {"level":40,"time":1797344787450,"service":"hexis","module":"setup","msg":"The environment still sets what used to name the deployment's repository (gitMode). It is no longer read: the repository is kept in the database, and changed in its space's settings. Remove these variables."}  |
| PASS | 2nd start: no overlapping queries on one connection | probe: 0; pg warning: 0 |

### After the second start: new work
| Result | Check | Detail |
|---|---|---|
| PASS | new page | {"path":"knowledge-base/KnowledgeBase/Engineering/AfterUpgrade.md","bytes":96,"outcome":"created"} |
| PASS | move with links | 3 links rewritten; {"src":"knowledge-base/KnowledgeBase/Engineering/Runbook.md","dest":"knowledge-base/KnowledgeBase/Ops/Runbook.md","kind":"file","descendants":1,"accessChanges":false,"allowed":true,"links":{"filesEdit |
| PASS | Overview links to the moved page | [Runbook](../Ops/Runbook.md) |
| PASS | new draft | {"branch":{"name":"admin/after-upgrade","isProtected":false,"hasRemote":true}} |
| PASS | write on the new draft | {"path":"knowledge-base/KnowledgeBase/Sales/Starter.md","bytes":31,"outcome":"created"} |
| PASS | change request opens and merges | {"number":4,"url":"http://127.0.0.1:3101/change-requests/4","outcome":{"kind":"merged","sha":"55325005811f33bc54686d504a6e56d320854cd2","mergedAt":"2026-12-15T14:26:46.904Z"},"approved":["KnowledgeBase/Sales/Starter.md"]} |
| PASS | a .tool written after the upgrade is listed (MCP, REST) and its manual opens | list_tool_setup: after_upgrade_tool, my_personal_tool, weather_api; /api/tools: after_upgrade_tool, my_personal_tool, weather_api; manual 200 |
