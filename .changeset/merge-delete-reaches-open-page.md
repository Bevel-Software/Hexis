---
'@bevel-software/platform-core-backend': patch
'@bevel-software/platform-core-frontend': patch
'@bevel-software/platform-shared': patch
---

A file deleted by a merge now shows "This file was deleted" on every page that has it open, as a direct delete does. This covers an applied change request and an agent's `merge_branch`, into any branch, a draft with no checkout included. The notice names the person who merged. A skill's page, a tool's page and a Knowledge file page are all covered. A merge now announces each path it changed, up to the same cap a sync uses; past it, only the sidebar refreshes. Before, the page kept the deleted content until a reload, and a deleted skill's page turned into "This plugin doesn't exist yet".
