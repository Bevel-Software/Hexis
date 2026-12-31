/**
 * The app's own reads and download of a file, bundled for a browser page by
 * `stored-file.browser.ts`.
 */
import { authFetch, setToken } from '../../../../../lib/api';
import { downloadViaBlob } from '../../../components/renderers/downloadFile';
import { rawFileUrl, readFile } from '../../../services/workspace.api';

const host = { authFetch, setToken, downloadViaBlob, rawFileUrl, readFile };
export type StoredFileHost = typeof host;
(window as unknown as { StoredFileHost: StoredFileHost }).StoredFileHost = host;
