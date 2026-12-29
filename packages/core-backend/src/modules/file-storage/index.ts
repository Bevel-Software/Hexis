/**
 * The optional file storage of a deployment (D15, D23): files that are not
 * text, and large text, kept in a bucket of any service that speaks S3 and not
 * in git or the database. Git and the node hold the file's address; whoever
 * reads the file through Hexis is given the file.
 */
export {
  DEFAULT_STORED_FILE_MAX_BYTES,
  DEFAULT_STORED_FILE_MIN_BYTES,
  FileStorage,
  STORED_FILE_READ_MAX_BYTES,
  UPLOAD_PART_BYTES,
  fileStorageNotSetUp,
  followed,
  notInObjectStorage,
  partBytesOf,
  partCountOf,
  placeFor,
  storedFileGone,
  storedFileTooLargeToRead,
  type FilePlace,
  type StoredFileReads,
} from './file-storage.js';
export { CONTENT_HEAD_BYTES, contentFitsName, isTextPath, isZipPath } from './file-kind.js';
export type { ObjectLinkAnswer, ObjectStore, UploadedPart } from './object-store.contract.js';
export {
  S3ObjectStore,
  STORED_FILE_MAX_SETTING_MAX_MB,
  STORED_FILE_SIZE_SETTING_MAX_MB,
  megabytesProblem,
  s3ConfigFromEnv,
  storedFileSizesFromEnv,
  type S3Config,
} from './s3-object-store.js';
export {
  STORED_FILE_ADDRESS_MAX_BYTES,
  STORED_FILE_ADDRESS_MIN_BYTES,
  StoredFileError,
  namedBy,
  namingContent,
  startsLikeStoredFile,
  storedFileAddress,
  storedFileOf,
  storedFileText,
  type StoredFile,
} from './stored-file.js';
