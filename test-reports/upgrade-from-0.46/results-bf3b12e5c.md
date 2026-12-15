# Upgrade proof results

- old: `c071a5f Merge pull request #652 from Bevel-Software/feat/suggest-bots`
- new: `bf3b12e5c fix: roles and groups are read one query at a time; open_page of a path in no space`
- run: 2026-12-15T14:02:03Z

### Starts
| Result | Check | Detail |
|---|---|---|
| PASS | 1st start: /api/ready | 200 |
| NOTE | 1st start: warn/error lines | {"level":40,"time":1797343324478,"service":"hexis","module":"setup","msg":"The environment still sets what used to name the deployment's repository (gitMode). It is no longer read: the repository is kept in the database, and changed in its space's settings. Remove these variables."}  |
| PASS | 1st start: no overlapping queries on one connection | probe: 0; pg warning: 0 |
| NOTE | 1st start: commits made by the start | 14 by Bevel Workflow |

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
| PASS | read Skills/Engineering/release-notes/SKILL.md (same, apart from an id line) | {"path":"knowledge-base/Skills/Engineering/release-notes/SKILL.md","content":"---\nid: release-notes\nname: release-notes\ndescription: Write release notes for a demo release.\n---\n\n# Release notes\n\n1. Read the Runbook.\n2. List the changes.\n","canWrite":true} |
| PASS | read Plugins/Weather/skills/forecast/SKILL.md (same, apart from an id line) | {"path":"knowledge-base/Plugins/Weather/skills/forecast/SKILL.md","content":"---\nid: forecast\nname: forecast\ndescription: Give a weather forecast with the weather tool.\n---\n\n# Forecast\n\nCall the weather tool for the city.\n","canWrite":true} |
| PASS | read Plugins/Weather/software.bevel.hexis/tools/weather.tool (same body; id block allowed) | identical |
| PASS | PNG byte for byte | 120 bytes sha256 cb853cb0531ff8c8… |
| PASS | list_skills (admin) | forecast, my-notes, release-notes |
| PASS | get_skill forecast | Plugins/Weather/skills/forecast |
| PASS | get_skill my-notes | Plugins/personal/admin-45a4ac8e-e432-43e2-8dab-eb6c77670d6a/skills/my-notes |
| PASS | get_skill release-notes | Skills/Engineering/release-notes |
| PASS | list_tool_setup (admin) has weather_api, my_personal_tool | my_personal_tool, weather_api |
| PASS | GET /api/tools has weather_api | my_personal_tool, weather_api |
| PASS | GET /api/tools/weather_api/manual | 200 |
| PASS | access rule denies bob KnowledgeBase/Secret/Plan.md | The "read_file" tool failed: You don't have permission to read "knowledge-base/KnowledgeBase/Secret/Plan.md". |
| PASS | bob reads KnowledgeBase/Sales/Pricing.md |  |
| PASS | admin reads KnowledgeBase/Secret/Plan.md |  |
| FAIL | bob: list_files KnowledgeBase/personal shows what it showed on 0.46 | 0.46: []; now: ["admin-45a4ac8e-e432-43e2-8dab-eb6c77670d6a"] |
| PASS | bob: app tree GET /api/workspace/~primary~main/files shows no admin-<id> | 200 |
| PASS | marketplace (admin) before my_plugin = 0.46 | 9 SKILL.md: plugins/hexis-all/skills/forecast/SKILL.md, plugins/hexis-all/skills/my-notes/SKILL.md, plugins/hexis-all/skills/release-notes/SKILL.md, plugins/skills-and-knowledge/skills/my-notes/SKILL.md, plugins/skills-and-knowledge/skills/release-notes/SKILL.md, plugins/weather/skills/forecast/SKILL.md, skills/forecast/SKILL.md, skills/my-notes/SKILL.md, skills/release-notes/SKILL.md |
| PASS | marketplace (bob) before my_plugin = 0.46 | 0 SKILL.md: (none) |
| PASS | draft holds its edits (incl. the save uncommitted at stop) | {"changed":["KnowledgeBase/Engineering/DraftOnly.md","KnowledgeBase/Engineering/Runbook.md"],"uncommitted":["KnowledgeBase/Engineering/PendingSave.md"]} |
| PASS | CR #1 still open | open |
| PASS | CR #2 still merged | merged |
| PASS | draft merges (as a change request) | {"number":3,"url":"http://127.0.0.1:3101/change-requests/3","outcome":{"kind":"merged","sha":"f3c66c3823ebbd2dfc9f89593df59375047149cb","mergedAt":"2026-12-15T14:02:22.088Z"},"approved":["KnowledgeBase/Engineering/DraftOnly.md","KnowledgeBase/Engineering/PendingSave.md","KnowledgeBase/Engineering/Ru |
| PASS | open CR #1 merges | {"number":1,"url":"http://127.0.0.1:3101/change-requests/1","outcome":{"kind":"merged","sha":"a826b43ed7914ceafcc643999d096d4b2ae1813b","mergedAt":"2026-12-15T14:02:22.768Z"},"approved":["KnowledgeBase/Sales/Discounts.md"]} |
| PASS | after merge, main has KnowledgeBase/Engineering/PendingSave.md |  |
| PASS | after merge, main has KnowledgeBase/Sales/Discounts.md |  |
| PASS | link target KnowledgeBase/Engineering/Runbook.md resolves | 200 {"id":"runbook"} |
| PASS | link target KnowledgeBase/Sales/Pricing.md resolves | 200 {"id":"pricing"} |
| PASS | history keeps the old commits | 3 commits: 3b2f60a0 45be0526 75b9ab3d |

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
| PASS | 2nd start: no new commit on any branch | refs/heads/main 1d26b36a148f2641528937e0b58c0be225bb4e0c  |
| NOTE | 2nd start: warn/error lines | {"level":40,"time":1797343352639,"service":"hexis","module":"setup","msg":"The environment still sets what used to name the deployment's repository (gitMode). It is no longer read: the repository is kept in the database, and changed in its space's settings. Remove these variables."}  |
| PASS | 2nd start: no overlapping queries on one connection | probe: 0; pg warning: 0 |

### After the second start: new work
| Result | Check | Detail |
|---|---|---|
| PASS | new page | {"path":"knowledge-base/KnowledgeBase/Engineering/AfterUpgrade.md","bytes":96,"outcome":"created"} |
| PASS | move with links | 3 links rewritten; {"src":"knowledge-base/KnowledgeBase/Engineering/Runbook.md","dest":"knowledge-base/KnowledgeBase/Ops/Runbook.md","kind":"file","descendants":1,"accessChanges":false,"allowed":true,"links":{"filesEdit |
| PASS | Overview links to the moved page | [Runbook](../Ops/Runbook.md) |
| PASS | new draft | {"branch":{"name":"admin/after-upgrade","isProtected":false,"hasRemote":true}} |
| PASS | write on the new draft | {"path":"knowledge-base/KnowledgeBase/Sales/Starter.md","bytes":31,"outcome":"created"} |
| PASS | change request opens and merges | {"number":4,"url":"http://127.0.0.1:3101/change-requests/4","outcome":{"kind":"merged","sha":"362a26ad9206b1ddd55a4fe4fb0b5385e25dd03c","mergedAt":"2026-12-15T14:02:52.268Z"},"approved":["KnowledgeBase/Sales/Starter.md"]} |
| PASS | a .tool written after the upgrade is listed (MCP, REST) and its manual opens | list_tool_setup: after_upgrade_tool, my_personal_tool, weather_api; /api/tools: after_upgrade_tool, my_personal_tool, weather_api; manual 200 |
