/**
 * The most one file kept in the space may be, in bytes, without a file
 * storage: what `request_file_upload` refuses above, naming it. With a file
 * storage the bucket's own limit ("Largest file") applies to what goes there.
 */
export const MAX_UPLOAD_BYTES = 50 * 1024 * 1024; // 50 MB
