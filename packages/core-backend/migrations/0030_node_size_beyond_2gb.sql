-- A file kept in the object storage may hold more than 2 GB, which an integer
-- cannot count: the size of a node is a bigint.
ALTER TABLE "nodes" ALTER COLUMN "size_bytes" SET DATA TYPE bigint;