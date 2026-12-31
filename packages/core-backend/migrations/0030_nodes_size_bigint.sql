-- A file kept in the object storage may be larger than 2,147,483,647 bytes,
-- the most an integer holds (a 3 GB upload was refused here after it had
-- reached the bucket). Widening rewrites the nodes table once.
ALTER TABLE "nodes" ALTER COLUMN "size_bytes" SET DATA TYPE bigint;
