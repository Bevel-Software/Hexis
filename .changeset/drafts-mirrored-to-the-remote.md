---
'@bevel-software/platform-core-backend': minor
---

A draft with no checkout can be mirrored to the remote instead of pushed inside each operation. With `KB_DRAFT_MIRROR_INTERVAL_MS` set (a whole number of milliseconds, one second or more), a bundle of saves, a merge into the draft, a file put back, and the draft's making and deleting move the draft in the server's own repository and return; a background pass pushes every draft that is ahead in one push on that interval, and tries again while the remote is away. Commits pushed to such a draft on the remote meanwhile are merged in by the server; two sides that conflict are not merged, the draft is not pushed, and its people are told. Unset (the default), nothing changes. The default branch is not mirrored: applying a change request pushes its source first and lands on the remote at once, as before. `CoreServices` gains `draftMirror`, and `IKbRepository` gains `fetchBesideMirror` and `besideFetch`.
