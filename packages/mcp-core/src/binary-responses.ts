import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { CommunicationProtocol } from '@utcp/sdk';

/**
 * An http tool call whose response is kept as BYTES.
 *
 * The stock UTCP `http` protocol hands a tool's response body back as axios
 * decoded it: JSON parsed, anything else as a UTF-8 string. That is right for
 * an API and ruinous for a file: a PDF or a Word document decoded as UTF-8 is
 * no longer the file, and nothing downstream can get it back. A caller that
 * knows a call answers with a file (`captureBinaryResponse`) runs the call
 * inside a scope; for a call in that scope the protocol asks axios for the raw
 * bytes, and the scope keeps the response's media type and file name, which a
 * Buffer alone does not carry.
 *
 * How the scope reaches the one request it means: the protocol's `callTool` is
 * wrapped so that, inside a scope, the template it is handed carries one more
 * header, under a name drawn once per process. A request interceptor on the
 * protocol's own axios instance takes that header off before anything is sent
 * and switches the request to bytes. A header rides on the tool's request and
 * on every redirect hop of it (the stock protocol follows redirects itself,
 * with the same headers), and on nothing else the call sends: a token request
 * the protocol makes for the call's auth carries the template's auth, not its
 * headers, so it is still decoded as JSON.
 *
 * The size of what is kept is bounded (`maxBytes`, by default
 * {@link BINARY_RESPONSE_MAX_BYTES}): a larger body stops the download, and the
 * capture says so (`tooLarge`) rather than handing back a cut-off file.
 */

/** The largest response kept as bytes unless the caller says otherwise: the extractor's own per-file limit (50 MB). */
export const BINARY_RESPONSE_MAX_BYTES = 50 * 1024 * 1024;

/**
 * The header that marks a request as one whose body is kept as bytes. Drawn once per process, so a manual cannot
 * write it into its own template and switch a call it was not asked to switch.
 */
const MARKER_HEADER = `x-utcp-binary-response-${randomUUID().replace(/-/g, '')}`;

/** Marks a protocol instance, or an axios instance, as already decorated, so installing twice is free. */
const DECORATED = Symbol.for('bevel.mcp-core.binaryResponses');

/** What one captured call learned about its response, beside the bytes the call returned. */
export interface BinaryResponseMeta {
  /** The response's `Content-Type`, as sent, or undefined when it sent none. */
  contentType?: string;
  /** The file name the response's `Content-Disposition` gives, decoded, or undefined when it gives none. */
  fileName?: string;
}

/** What `captureBinaryResponse` answers. */
export type BinaryResponseCapture<T> =
  | { ok: true; value: T; meta: BinaryResponseMeta }
  | { ok: false; tooLarge: true; maxBytes: number };

interface Scope {
  maxBytes: number;
  meta: BinaryResponseMeta;
  tooLarge: boolean;
}

const scopes = new AsyncLocalStorage<Scope>();

/**
 * Run `call` (one tool call) with its http response kept as bytes, at most `maxBytes` of them. Answers what the
 * call returned (a `Buffer` for an http tool) with the response's media type and file name; or, when the body was
 * larger than `maxBytes`, says so and nothing else. Any other failure of the call rejects as the call did.
 */
export async function captureBinaryResponse<T>(
  call: () => Promise<T>,
  maxBytes: number = BINARY_RESPONSE_MAX_BYTES,
): Promise<BinaryResponseCapture<T>> {
  const scope: Scope = { maxBytes, meta: {}, tooLarge: false };
  try {
    const value = await scopes.run(scope, call);
    return { ok: true, value, meta: scope.meta };
  } catch (err) {
    if (scope.tooLarge) return { ok: false, tooLarge: true, maxBytes };
    throw err;
  }
}

/** The file name a `Content-Disposition` header gives: `filename*` (RFC 5987, UTF-8) first, then `filename`. */
export function fileNameFromDisposition(header: unknown): string | undefined {
  if (typeof header !== 'string' || !header) return undefined;
  const extended = /filename\*\s*=\s*([^']*)'[^']*'([^;]+)/i.exec(header);
  if (extended) {
    try {
      const name = decodeURIComponent(extended[2]!.trim().replace(/^"|"$/g, ''));
      if (name) return lastSegment(name);
    } catch {
      // a malformed escape: fall through to the plain parameter
    }
  }
  const plain = /filename\s*=\s*("((?:[^"\\]|\\.)*)"|[^;]+)/i.exec(header);
  if (!plain) return undefined;
  const name = (plain[2] !== undefined ? plain[2].replace(/\\(.)/g, '$1') : plain[1]!).trim();
  return name ? lastSegment(name) : undefined;
}

/** A file name never carries a folder: whatever a server puts before a slash is dropped. */
const lastSegment = (name: string): string => name.slice(Math.max(name.lastIndexOf('/'), name.lastIndexOf('\\')) + 1);

interface HeaderBag {
  has?: (name: string) => boolean;
  delete?: (name: string) => boolean;
  [name: string]: unknown;
}

interface AxiosLike {
  interceptors: {
    request: { use(onFulfilled: (config: AxiosConfigLike) => AxiosConfigLike): unknown };
    response: {
      use(onFulfilled: (response: AxiosResponseLike) => AxiosResponseLike, onRejected: (error: unknown) => unknown): unknown;
    };
  };
}

interface AxiosConfigLike {
  headers?: HeaderBag;
  responseType?: string;
  maxContentLength?: number;
}

interface AxiosResponseLike {
  config?: AxiosConfigLike;
  headers?: Record<string, unknown>;
}

/** Whether `headers` carries the marker, and takes it off: AxiosHeaders inside the interceptor, a plain record elsewhere. */
function takeMarker(headers: HeaderBag | undefined): boolean {
  if (!headers) return false;
  if (typeof headers.has === 'function' && typeof headers.delete === 'function') {
    if (!headers.has(MARKER_HEADER)) return false;
    headers.delete(MARKER_HEADER);
    return true;
  }
  const key = Object.keys(headers).find((k) => k.toLowerCase() === MARKER_HEADER);
  if (key === undefined) return false;
  delete headers[key];
  return true;
}

/** The axios error that says a body went past `maxContentLength`. */
const isOverLength = (error: unknown): boolean => /maxContentLength size of \d+ exceeded/.test(String((error as { message?: unknown })?.message ?? ''));

/** Teach one axios instance to keep a marked request's body as bytes. */
function decorateAxios(axios: AxiosLike): void {
  const marked = axios as AxiosLike & Record<symbol, unknown>;
  if (marked[DECORATED] === true) return;
  marked[DECORATED] = true;
  axios.interceptors.request.use((config) => {
    if (!takeMarker(config.headers)) return config;
    const scope = scopes.getStore();
    config.responseType = 'arraybuffer';
    config.maxContentLength = scope?.maxBytes ?? BINARY_RESPONSE_MAX_BYTES;
    return config;
  });
  axios.interceptors.response.use(
    (response) => {
      const scope = scopes.getStore();
      if (scope && response.config?.responseType === 'arraybuffer') {
        const headers = response.headers ?? {};
        const contentType = headers['content-type'];
        scope.meta = {
          ...(typeof contentType === 'string' && contentType ? { contentType } : {}),
          ...(() => {
            const fileName = fileNameFromDisposition(headers['content-disposition']);
            return fileName ? { fileName } : {};
          })(),
        };
      }
      return response;
    },
    (error) => {
      const scope = scopes.getStore();
      if (scope && isOverLength(error)) scope.tooLarge = true;
      return Promise.reject(error);
    },
  );
}

/** The template a call in a scope is sent with: the stock one plus the marker header. */
function withMarker<T>(template: T): T {
  const t = template as { headers?: unknown } | null;
  if (!t || typeof t !== 'object') return template;
  const headers = t.headers && typeof t.headers === 'object' ? (t.headers as Record<string, string>) : {};
  return { ...(template as object), headers: { ...headers, [MARKER_HEADER]: '1' } } as T;
}

type Protocol = {
  callTool?: (...args: unknown[]) => unknown;
  callToolStreaming?: (...args: unknown[]) => unknown;
  /** The stock http protocol's own axios instance (private in its typings, present at runtime). */
  _axiosInstance?: unknown;
};

/** Decorate one protocol instance in place, when it is one that sends through axios. */
function decorate(protocol: CommunicationProtocol): CommunicationProtocol {
  const p = protocol as unknown as Protocol & Record<symbol, unknown>;
  if (!p || p[DECORATED] === true) return protocol;
  const axios = p._axiosInstance as AxiosLike | undefined;
  // An axios instance is a callable function with the interceptors on it, not a plain object.
  if (!axios || (typeof axios !== 'object' && typeof axios !== 'function') || !axios.interceptors) return protocol;
  p[DECORATED] = true;
  decorateAxios(axios);
  // The template is the LAST argument of both methods (`caller, toolName, toolArgs, toolCallTemplate`), as in
  // `get-has-no-body.ts`; outside a scope the call is left exactly as it was.
  for (const name of ['callTool', 'callToolStreaming'] as const) {
    const original = p[name];
    if (typeof original !== 'function') continue;
    p[name] = function binaryAwareCall(this: unknown, ...args: unknown[]) {
      if (scopes.getStore() && args.length > 0) args[args.length - 1] = withMarker(args[args.length - 1]);
      return original.apply(this, args);
    };
  }
  return protocol;
}

/**
 * Install over every communication protocol registered in this process that sends through axios (the `http`
 * family), instances and factories alike, as `installGetHasNoBody` does. Process-wide and idempotent. A call made
 * outside {@link captureBinaryResponse} is untouched.
 */
export function installBinaryResponses(): void {
  const instances = CommunicationProtocol.communicationProtocols;
  for (const type of Object.keys(instances)) {
    const instance = instances[type];
    if (instance) decorate(instance);
  }
  const factories = CommunicationProtocol.communicationProtocolFactories;
  for (const type of Object.keys(factories)) {
    const factory = factories[type];
    if (!factory) continue;
    const marked = factory as typeof factory & Record<symbol, unknown>;
    if (marked[DECORATED] === true) continue;
    const wrapped = (() => decorate(factory())) as typeof factory & Record<symbol, unknown>;
    wrapped[DECORATED] = true;
    factories[type] = wrapped;
  }
}
