import { authFetch } from '../../../../lib/api';

/** What an authenticated blob download came back with. Network errors THROW — callers already catch. */
export type DownloadOutcome = { ok: true } | { ok: false; status: number; body: string };

/**
 * The one authenticated blob-download path, shared by `DownloadFileButton`
 * and the file tree's context-menu Download (`FileExplorer.handleDownload`):
 * fetch with auth → blob → synthetic `<a download>` click → DEFERRED
 * `revokeObjectURL`. The revoke is deferred via `setTimeout(…, 0)` because
 * revoking synchronously after `click()` can invalidate the blob URL before
 * the browser has actually begun the navigation the click started — the
 * download silently never happens on the affected engines.
 *
 * A file the object storage keeps is answered with a redirect to the storage's
 * own signed link. The browser then downloads it from there itself, by the
 * same address (its session cookie carries the user): no size of file is held
 * in the page.
 *
 * On a non-OK response the outcome carries the status and (best-effort) body
 * so each caller keeps its own error copy; nothing is downloaded.
 */
export async function downloadViaBlob(url: string, fileName: string): Promise<DownloadOutcome> {
  const res = await authFetch(url, { redirect: 'manual' });
  if (res.type === 'opaqueredirect') {
    clickDownload(url, fileName);
    return { ok: true };
  }
  if (!res.ok) {
    return { ok: false, status: res.status, body: await res.text().catch(() => '') };
  }
  const blob = await res.blob();
  const blobUrl = URL.createObjectURL(blob);
  clickDownload(blobUrl, fileName);
  window.setTimeout(() => URL.revokeObjectURL(blobUrl), 0);
  return { ok: true };
}

function clickDownload(href: string, fileName: string): void {
  const a = document.createElement('a');
  a.href = href;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
}
