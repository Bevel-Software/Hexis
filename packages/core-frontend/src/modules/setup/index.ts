/**
 * What the setup module offers the other modules. A consumer outside the
 * module imports from here, never from the files: they are the module's own
 * layout and free to move. Export what another module needs; nothing more.
 */
export { useSetupStatus } from './hooks/useSetupStatus';
/** How a closed Deployment row that holds an edit says so: every row's, the settings module's included. */
export { unsavedStatus, type RowStatusText } from './utils/row-status';
