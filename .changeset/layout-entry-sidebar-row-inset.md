---
'@bevel-software/platform-core-frontend': patch
---

The layout entry (`modules/layout`) exports `SIDEBAR_ROW_INSET`, the inset every sidebar row starts at. An app that draws its own rows above its folders, through `KnowledgeSurface`'s `nav`, lines them up with the tree by carrying the same inset, and now reads it from the entry instead of from `SidebarFrame`'s file. No behaviour changes.
