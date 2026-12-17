// The workspace a page reads, for a suite that renders it inside
// `WorkspaceContext.Provider`: a composition fixture standing in for the
// root's workspace provider, so a suite of any module can build the value here
// instead of reaching into the workspace module's files. Avoids the trap where
// each test file ad-hocs its own object literal — the moment the interface
// gains a required field, every one of those literals fails type-checking.
// Centralise the defaults here so adding `unzipHere`, `bumpFsRevision`, etc. is
// a one-line edit instead of a sweep.

import type { WorkspaceContextValue } from '../modules/workspace';

export function makeWorkspaceFixture(
  overrides: Partial<WorkspaceContextValue> = {},
): WorkspaceContextValue {
  return {
    workspaceId: 'ws-1',
    kbDirName: 'knowledge-base',
    fileTree: null,
    bootstrapError: null,
    workspaceBranch: '~primary~main',
    retryBootstrap: () => {},
    openTabs: [],
    activeTab: null,
    dirtyTabFilenames: [],
    openFilePath: null,
    openFileContent: null,
    openFileSavedContent: null,
    hasUnsavedFileChanges: false,
    pendingFileContent: null,
    setActiveTabContent: () => {},
    bumpFsRevision: () => {},
    setPersistenceBranch: () => {},
    fsRevision: 0,
    uploadErrors: new Map(),
    uploadNotices: new Map(),
    clearUploadNotice: () => {},
    isUploading: false,
    uploadProgress: null,
    pendingUploads: new Map(),
    refreshFileTree: async () => null,
    addTab: async () => true,
    closeTab: async () => ({ closed: true, newActivePath: null }),
    activateTab: () => {},
    reorderTab: () => {},
    closeAllTabs: () => {},
    hydrateTabs: async () => ({ surviving: [], dropped: [], denied: [], superseded: false }),
    createFile: async () => {},
    createDirectory: async () => {},
    unzipHere: async () => ({ extracted: 0, skipped: [], destination: '' }),
    uploadFiles: async () => {},
    dispatchUpload: async () => {},
    clearUploadError: () => {},
    deleteEntry: async () => {},
    isBeingDeleted: () => false,
    moveEntry: async () => {},
    saveFile: async () => {},
    reloadTabFromDisk: async () => {},
    setPendingContent: () => {},
    acceptPendingContent: async () => {},
    rejectPendingContent: async () => {},
    ...overrides,
  };
}
