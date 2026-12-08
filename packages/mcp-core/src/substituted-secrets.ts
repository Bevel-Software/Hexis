import { AsyncLocalStorage } from 'node:async_hooks';
import type { CodeModeUtcpClient } from '@utcp/code-mode';
import { DownstreamToolError } from './downstream-tool-errors.js';

/**
 * Redact, from a failing tool call's error, every value the UTCP client
 * substituted into that call's template — a vault secret in a URL's query,
 * a header, a body — so no surface quotes it back to the caller.
 *
 * The client substitutes a tool's `${NAME}`s just before its protocol runs,
 * and every check after that point (the URL scheme check, the upstream's own
 * answer, the transport) sees and may quote the substituted text. So the
 * values are not guessed from the error: they are RECORDED as the client
 * resolves them, into the scope of the call that resolved them, and each
 * occurrence in the error is replaced by the `${NAME}` it was written as.
 *
 * A scope nests: a call routed to a pooled client runs inside the outer call's
 * scope, and a value recorded in the inner one is recorded in every enclosing
 * one too, so whichever guard sees the error last can still redact it.
 */

interface SubstitutionScope {
  /** Substituted value → the variable name it was written as. */
  readonly values: Map<string, string>;
  readonly parent: SubstitutionScope | undefined;
}

const scopes = new AsyncLocalStorage<SubstitutionScope>();

const RECORDING = Symbol.for('bevel.mcp-core.recordsSubstitutions');

/** Data that could not be serialised cannot be checked, so it is not served. */
const UNCHECKABLE_DATA = '[withheld: the tool failure carried data that could not be checked for secrets]';

/**
 * Make `client` record every value its substitutor resolves into the current
 * call's scope. Idempotent. A client that does not substitute templates (it
 * has no `substituteCallTemplateVariables`, as a test double may not) has
 * nothing to record.
 *
 * Throws when the client substitutes, but not through the substitutor this
 * was written against: tool errors would otherwise go out unredacted without
 * anyone noticing.
 */
export function recordSubstitutions(client: CodeModeUtcpClient): void {
  const subject = client as unknown as { substituteCallTemplateVariables?: unknown; variableSubstitutor?: unknown };
  if (typeof subject.substituteCallTemplateVariables !== 'function') return;
  const substitutor = subject.variableSubstitutor as Record<string | symbol, unknown> | null | undefined;
  if (substitutor?.[RECORDING] === true) return;
  const getVariable = substitutor?._getVariable;
  if (!substitutor || typeof getVariable !== 'function') {
    throw new Error(
      'The UTCP client substitutes templates without a `variableSubstitutor._getVariable` to record ' +
        'substituted values through, so tool errors could not be redacted. ' +
        'The @utcp/sdk version is not the one this platform supports.',
    );
  }
  substitutor._getVariable = async function recordingGetVariable(this: unknown, key: string, ...rest: unknown[]) {
    const value: unknown = await (getVariable as (...a: unknown[]) => Promise<unknown>).call(this, key, ...rest);
    if (typeof value === 'string') {
      for (let scope = scopes.getStore(); scope; scope = scope.parent) scope.values.set(value, key);
    }
    return value;
  };
  substitutor[RECORDING] = true;
}

/** A new scope for one call (or one registration), inside whatever scope is current. */
export function openSubstitutionScope(): SubstitutionScope {
  return { values: new Map(), parent: scopes.getStore() };
}

/** Run `fn` with `scope` as the current one: what the substitutor resolves meanwhile is recorded into it. */
export function inSubstitutionScope<T>(scope: SubstitutionScope, fn: () => T): T {
  return scopes.run(scope, fn);
}

/**
 * Run `fn` in `scope`, and redact the values substituted in `scope` from what
 * it rejects with: the one way a guarded call runs each of its steps.
 */
export async function runRedacted<T>(scope: SubstitutionScope, fn: () => Promise<T>): Promise<T> {
  try {
    return await inSubstitutionScope(scope, fn);
  } catch (err) {
    throw redactSubstitutedFailure(err, scope);
  }
}

/**
 * The stream `open` produces, with every resumption of it — opening it, each
 * step, closing it — run through `runRedacted` in `scope`: the streaming
 * counterpart of `runRedacted`, so whatever the stream rejects with on any of
 * those is redacted, and values it substitutes meanwhile are recorded.
 */
export async function* streamRedacted<T>(scope: SubstitutionScope, open: () => AsyncIterable<T>): AsyncGenerator<T, void, unknown> {
  // An inner generator, so even the call that opens the stream runs on its
  // first resumption, inside the scope.
  const steps = (async function* () {
    yield* open();
  })();
  try {
    for (;;) {
      const step = await runRedacted(scope, () => steps.next());
      if (step.done) return;
      yield step.value;
    }
  } finally {
    // A consumer that stops early ends the stream underneath too; once the
    // stream has ended this is a no-op.
    await runRedacted(scope, () => steps.return(undefined));
  }
}

/** `text` with every recorded value of `scope` replaced by the `${NAME}` it was written as. */
export function redactSubstitutedText(text: string, scope: SubstitutionScope): string {
  return redactorFor(scope)(text);
}

/**
 * What a surface may serve of the failure `err`, as a SNAPSHOT with the
 * values substituted in `scope` redacted: never `err` itself. A failure is a
 * live object (a getter, a `toJSON`, a field nobody listed can answer
 * something else on the next read), so what is checked is a plain copy of
 * the fields read once, and that copy is what goes on.
 *
 * The copy is a plain `Error` holding exactly what the platform reads out of
 * a failure: its message, name and stack; the status the token refresh and
 * session recovery decide on (`status`, `statusCode`, `code`, `kind`); the
 * upstream's answer (`statusText`, `data`, `response`); the request's URL
 * (`url`, `config.url`, `response.url`, `response.config.url`), which a
 * failure's host is read from; and its causes (`cause`, `errors`), each a
 * snapshot in turn. Every string in it, and every number or boolean read as
 * the text it is served as, goes through the same redaction, masked echoes
 * included. A `DownstreamToolError` stays one, built anew from a snapshot of
 * the answer it keeps, with its own stack redacted; any other failure comes
 * back as a plain `Error`, whatever its class. A thrown string, number, boolean or bigint comes back
 * as its text redacted, or as it was when it holds no value.
 */
export function redactSubstitutedFailure(err: unknown, scope: SubstitutionScope): unknown {
  if (scope.values.size === 0) return err;
  const redact = redactorFor(scope);
  try {
    return snapshotFailure(err, redact, 0);
  } catch {
    // A Proxy whose prototype cannot be read; nothing of it is served.
    return new Error('The tool call failed, and its error could not be read.');
  }
}

/** How far down `cause` and `errors` a snapshot goes; a cycle ends here too. */
const MAX_FAILURE_DEPTH = 8;

/** The plain fields a snapshot keeps besides its message: what a failure is decided on, its status line and its URL. */
const PLAIN_FIELDS = ['name', 'stack', 'status', 'statusCode', 'code', 'kind', 'statusText', 'url', 'data'] as const;

function snapshotFailure(err: unknown, redact: (text: string) => string, depth: number): unknown {
  if (typeof err === 'string') return redact(err);
  if (typeof err === 'number' || typeof err === 'boolean' || typeof err === 'bigint') return redactScalar(err, redact);
  if (err === undefined || err === null) return err;
  if (typeof err !== 'object') return redact(String(err)); // a symbol or a function: its text is all a surface shows
  if (depth >= MAX_FAILURE_DEPTH) return undefined;
  const record = err as Record<string, unknown>;
  if (err instanceof DownstreamToolError) {
    const stack = read(record, 'stack');
    return err.withAnswer((answer) => plainSnapshot(answer, redact), typeof stack === 'string' ? redact(stack) : undefined);
  }
  const failure = new Error(redact(messageOf(err))) as Error & Record<string, unknown>;
  const fields: Record<string, unknown> = {};
  for (const field of PLAIN_FIELDS) fields[field] = plainSnapshot(read(record, field), redact);
  fields.config = plainSnapshot(pick(read(record, 'config'), ['url']), redact);
  const response = pick(read(record, 'response'), ['status', 'statusText', 'url', 'data', 'config']);
  if (response) response.config = pick(response.config, ['url']);
  fields.response = plainSnapshot(response, redact);
  const cause = read(record, 'cause');
  if (cause !== undefined) fields.cause = snapshotFailure(cause, redact, depth + 1);
  const errors = read(record, 'errors');
  if (errors !== undefined) {
    fields.errors = Array.isArray(errors)
      ? errors.map((item) => snapshotFailure(item, redact, depth + 1))
      : snapshotFailure(errors, redact, depth + 1);
  }
  for (const [field, value] of Object.entries(fields)) if (value !== undefined) failure[field] = value;
  return failure;
}

/**
 * `value` as plain data, read once: its JSON text parsed back (a `toJSON` and
 * every getter answer here and never again), with every string, key, number
 * and boolean in it redacted. A bigint is its digits. Data that cannot be
 * serialised cannot be checked, so it is withheld; data with no JSON text at
 * all (a function) serves nothing.
 */
function plainSnapshot(value: unknown, redact: (text: string) => string): unknown {
  if (value === undefined) return undefined;
  let text: string | undefined;
  try {
    text = JSON.stringify(value, (_key, v: unknown) => (typeof v === 'bigint' ? v.toString() : v));
  } catch {
    return UNCHECKABLE_DATA;
  }
  return text === undefined ? undefined : redactLeaves(JSON.parse(text) as unknown, redact);
}

function redactLeaves(value: unknown, redact: (text: string) => string): unknown {
  if (typeof value === 'string') return redact(value);
  if (typeof value === 'number' || typeof value === 'boolean') return redactScalar(value, redact);
  if (Array.isArray(value)) return value.map((item) => redactLeaves(item, redact));
  if (value === null || typeof value !== 'object') return value;
  // Defined, not assigned: a key called `__proto__` stays a key.
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [redact(key), redactLeaves(item, redact)]));
}

/** The `fields` of `source` that it has, read once each; undefined when it has none or is no object. */
function pick(source: unknown, fields: readonly string[]): Record<string, unknown> | undefined {
  if (source === null || typeof source !== 'object') return undefined;
  const picked: Record<string, unknown> = {};
  for (const field of fields) {
    const value = read(source as Record<string, unknown>, field);
    if (value !== undefined) picked[field] = value;
  }
  return Object.keys(picked).length > 0 ? picked : undefined;
}

/**
 * Replace every spelling a recorded value can take once quoted (raw,
 * percent-encoded, form-encoded, JSON-escaped). Every occurrence of every
 * spelling is found in the ORIGINAL text, overlapping ones included, and each
 * run of characters they cover goes as a whole: two values that overlap leave
 * no part of either, and one inside another leaves the outer one's marker.
 * The markers are put in once, never searched again, so a short value that
 * occurs inside `${NAME}` cannot garble it.
 *
 * A value echoed in part goes too (`maskedEchoes`): what a provider shows of
 * a credential when it masks it, the start or the end of it beside the mask.
 * Those are found in the ORIGINAL text as well, and join the same runs: the
 * shown start of one value may itself hold the whole of another (`abcdef****`
 * with the values `abcdefghi` and `abc`), and looked for only in what the
 * whole occurrences left, `def` would stay.
 */
function redactorFor(scope: SubstitutionScope): (text: string) => string {
  const markers = new Map<string, string>();
  for (const [value, name] of scope.values) {
    // Every value is redacted, however short: length does not tell a secret
    // from a version. Only '' is skipped, since it cannot be quoted and
    // replacing it would mark every gap in the text.
    if (value.length === 0) continue;
    for (const form of spellings(value)) if (!markers.has(form)) markers.set(form, `\${${name}}`);
  }
  const forms = [...markers];
  // One left-to-right sweep holding a single pointer per spelling — its next
  // occurrence — so the extra memory is bounded by the number of spellings,
  // never by how often a (short) value occurs in a large upstream answer.
  return (text) => {
    const next = forms.map(([form]) => text.indexOf(form));
    /** The first position at or after `from` where some spelling occurs, or -1. */
    const nextHit = (from: number): number => {
      let first = -1;
      for (let k = 0; k < forms.length; k++) {
        if (next[k] !== -1 && next[k] < from) next[k] = text.indexOf(forms[k][0], from);
        if (next[k] !== -1 && (first === -1 || next[k] < first)) first = next[k];
      }
      return first;
    };
    /** The longest spelling occurring at `at`, the position `nextHit` just answered. */
    const longestAt = (at: number): [string, string] => {
      let best = -1;
      for (let k = 0; k < forms.length; k++) {
        if (next[k] === at && (best === -1 || forms[k][0].length > forms[best][0].length)) best = k;
      }
      return forms[best];
    };
    // The masked echoes of the whole text, in order; `echoAt` is the next not yet in a run.
    const echoes = maskedEchoes(text, forms);
    let echoAt = 0;
    let out = '';
    let copied = 0;
    for (;;) {
      const hit = nextHit(copied);
      const echo = echoAt < echoes.length ? echoes[echoAt] : null;
      if (hit === -1 && echo === null) break;
      // A run opens at whichever comes first; an echo, when both start together.
      let start: number;
      let end: number;
      let replacement: string;
      let scan: number;
      if (echo !== null && (hit === -1 || echo.start <= hit)) {
        ({ start, end, marker: replacement } = echo);
        echoAt++;
        // A whole occurrence may start where the echo does, and reach past it.
        scan = start;
      } else {
        const [form, marker] = longestAt(hit);
        start = hit;
        end = start + form.length;
        replacement = marker;
        scan = start + 1;
      }
      // Every occurrence and every echo that starts inside the run joins it;
      // one that reaches past its end extends it and adds its own marker, one
      // inside it adds nothing.
      for (;;) {
        const at = nextHit(scan);
        const inner = echoAt < echoes.length ? echoes[echoAt] : null;
        const hitInside = at !== -1 && at < end;
        const echoInside = inner !== null && inner.start < end;
        if (!hitInside && !echoInside) break;
        let reach: number;
        let reachMarker: string;
        if (echoInside && (!hitInside || inner.start <= at)) {
          reach = inner.end;
          reachMarker = inner.marker;
          echoAt++;
        } else {
          const [form, marker] = longestAt(at);
          reach = at + form.length;
          reachMarker = marker;
          scan = at + 1;
        }
        if (reach > end) {
          end = reach;
          if (!replacement.endsWith(reachMarker)) replacement += reachMarker;
        }
      }
      out += text.slice(copied, start) + replacement;
      copied = end;
    }
    return copied === 0 ? text : out + text.slice(copied);
  };
}

/**
 * What a provider writes in place of the part of a credential it hides: three
 * or more of one masking character, an ellipsis, or three or more dots.
 */
const MASK = /\*{3,}|•{3,}|●{3,}|#{3,}|x{3,}|X{3,}|…+|\.{3,}/g;

/** The fewest characters of a value, shown beside a mask, that are taken for an echo of it. */
const SHOWN_AT_LEAST = 2;

/**
 * Where `text` holds a MASKED echo of a value, and the marker that replaces
 * it: a provider that refuses a credential often quotes it back with the
 * middle or the end hidden (`sk-abc1****`, `****wxyz`, `sk-a...wxyz`), and
 * the part it shows is still part of the secret. The start of a value that
 * stands right before a mask, and the end of one that stands right after it,
 * go with the mask. In the order they stand in, none overlapping another.
 *
 * Only beside a mask: the start of a value on its own is not taken for an
 * echo, because a substituted value is as often an address as a secret, and
 * the first characters of an address (`https://`) open every other address in
 * the text. `text` is the original, before any marker is put in.
 */
function maskedEchoes(
  text: string,
  forms: readonly (readonly [string, string])[],
): Array<{ start: number; end: number; marker: string }> {
  const found: Array<{ start: number; end: number; marker: string }> = [];
  if (text.length === 0 || forms.length === 0) return found;
  let copied = 0;
  MASK.lastIndex = 0;
  for (let mask = MASK.exec(text); mask !== null; mask = MASK.exec(text)) {
    const maskStart = mask.index;
    const maskEnd = maskStart + mask[0].length;
    // The longest start of any spelling that ends where the mask begins, and
    // the longest end of any spelling that begins where the mask ends. Never
    // the whole spelling: the sweep takes every whole occurrence itself.
    let before = 0;
    let beforeMarker = '';
    let after = 0;
    let afterMarker = '';
    for (const [form, marker] of forms) {
      for (let n = Math.min(form.length - 1, maskStart - copied); n >= SHOWN_AT_LEAST && n > before; n--) {
        if (text.startsWith(form.slice(0, n), maskStart - n)) {
          before = n;
          beforeMarker = marker;
        }
      }
      for (let n = Math.min(form.length - 1, text.length - maskEnd); n >= SHOWN_AT_LEAST && n > after; n--) {
        if (text.startsWith(form.slice(form.length - n), maskEnd)) {
          after = n;
          afterMarker = marker;
        }
      }
    }
    if (before === 0 && after === 0) continue;
    const marker = before > 0 && after > 0 && beforeMarker !== afterMarker ? beforeMarker + afterMarker : beforeMarker || afterMarker;
    found.push({ start: maskStart - before, end: maskEnd + after, marker });
    copied = maskEnd + after;
    MASK.lastIndex = copied;
  }
  return found;
}

function spellings(value: string): string[] {
  const forms = [value, JSON.stringify(value).slice(1, -1), new URLSearchParams([['', value]]).toString().slice(1)];
  for (const encode of [encodeURIComponent, encodeURI]) {
    try {
      forms.push(encode(value));
    } catch {
      // A lone surrogate cannot be percent-encoded, so it cannot be quoted that way either.
    }
  }
  return [...new Set(forms)];
}

/**
 * A number, a boolean or a bigint, checked as the text it is served as, and
 * answered as that text redacted when a value is in it: a key of digits
 * echoed as a number is the key all the same.
 */
function redactScalar(value: number | boolean | bigint, redact: (text: string) => string): unknown {
  const shown = String(value);
  const redacted = redact(shown);
  return redacted === shown ? value : redacted;
}

function read(record: Record<string, unknown>, field: string): unknown {
  try {
    return record[field];
  } catch {
    return undefined; // A getter that throws serves nothing.
  }
}

function messageOf(err: object): string {
  try {
    const message = (err as { message?: unknown }).message;
    return typeof message === 'string' ? message : String(err);
  } catch {
    return 'The tool call failed.';
  }
}
