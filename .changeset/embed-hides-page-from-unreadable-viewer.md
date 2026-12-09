---
'@bevel-software/platform-core-backend': patch
'@bevel-software/platform-core-frontend': patch
---

An embedded page tells a viewer who is not linked, or may not read it, nothing about the page. The load answers such a viewer only its status (`linked`, `canRead`, `canWrite`, `linkUrl`, `kbDirName`, `branch`, empty `content`) and the app's home as `appUrl`, the same for every page they may not read. The embed token carries the path and the heading only sealed (AES-256-GCM under a key derived from the server secret), so decoding it shows neither; a token whose seal does not open is refused as invalid, and a token minted before this change keeps working until it expires. The raw and propose refusals to a viewer who may not read the page name no path, and a mint by an id that leads to no file names the id. The view's no-access state asks the viewer to ask the person who shared the page for access and links to the knowledge base's home. `EmbedFileView` is now a union of `EmbedGatedView` and `EmbedPageView`.
