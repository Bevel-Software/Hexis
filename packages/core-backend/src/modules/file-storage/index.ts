/**
 * The optional file storage of a deployment (D15, D23): files that are not
 * text, kept in a bucket of any service that speaks S3 and not in git or the
 * database. Git and the node hold the file's address; whoever reads the file
 * through Hexis is given the file.
 */
export {
  DEFAULT_STORED_FILE_MAX_BYTES,
  DEFAULT_STORED_FILE_MIN_BYTES,
  FileStorage,
  STORED_FILE_READ_MAX_BYTES,
  fileStorageNotSetUp,
  followed,
  namedNow,
  namingStored,
  notInObjectStorage,
  storedFileGone,
  storedFileTooLargeToRead,
  type IncomingFile,
  type StoredFileKeeps,
  type StoredFileReads,
} from './file-storage.js';
export type { ObjectLinkAnswer, ObjectStore } from './object-store.contract.js';
export {
  PART_BYTES,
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
  startsLikeStoredFile,
  storedFileAddress,
  storedFileOf,
  storedFileText,
  type StoredFile,
} from './stored-file.js';
