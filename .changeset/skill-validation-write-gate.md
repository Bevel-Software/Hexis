---
"@bevel-software/platform-shared": minor
"@bevel-software/platform-core-backend": minor
---

Skills are validated on write. A shared validator checks a `SKILL.md` against the Agent Skills specification and reports blocking errors with stable rule codes. The workspace's save, upload, unzip, move and batch-write paths refuse a change that would leave an invalid `SKILL.md` behind, with those codes in the answer. A write inside a skill is judged by the final state of the skill it lands in, so a valid batch needs no valid intermediate. A move rechecks every `SKILL.md` it carries under the locks it holds, judged by its new folder name. A caller who may not read a skill gets a plain refusal without that skill's diagnostics.
