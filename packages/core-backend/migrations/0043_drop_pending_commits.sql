-- The commit queue of saves on a checked-out branch goes (plan D35): every
-- change is an entry of the one change queue. A file an earlier release
-- saved into a working copy and had not committed yet is committed at the
-- next start, from the working copy itself (`foldInDraftWorkingCopies`), so
-- no row here is needed to find it.
DROP TABLE "pending_commits" CASCADE;
