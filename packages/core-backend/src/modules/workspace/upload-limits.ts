/**
 * The most one file kept in the space may be, in bytes, without a file
 * storage: what `request_file_upload` refuses above, naming it. With a file
 * storage the bucket's own limit ("Largest file") applies to what goes there.
 */
export const MAX_UPLOAD_BYTES = 50 * 1024 * 1024; // 50 MB

/**
 * The most a `.zip` that `apply_file_upload` lands as its entries may be, in
 * bytes: an archive is opened whole in memory to read its entries, whatever
 * the file storage takes. A file of its own may be far larger.
 */
export const ZIP_UPLOAD_MAX_BYTES = 2048 * 1024 * 1024; // 2,048 MB
