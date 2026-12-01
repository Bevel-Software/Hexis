---
'@bevel-software/platform-core-backend': minor
'@bevel-software/platform-shared': minor
---

A draft that has no checkout is written to without one. A save (an agent's tool call, the editor, the file explorer, an upload) is held in the database with its content in the shared repository, and becomes a commit of its author within the bundling window (`KB_SAVE_BUNDLE_WINDOW_MS`, three minutes by default) or before anything that acts on the draft's commits. One kind of save waits longer: a save that puts a file back to what it was before the default branch changed it stays a save while the draft conflicts with the default branch, and is committed once the conflict is settled or something acts on the draft's commits. Such a draft reads, and is searched, over the default branch as it stands now: a file it did not change is whatever the default branch has today. Its review panel lists what an agent changed, from a row per file. `IVersionControlService` gains `bundleChangeRequestSource`. Migration `0026_draft_saves_and_review` adds `draft_saves` and `draft_review_baselines`.
