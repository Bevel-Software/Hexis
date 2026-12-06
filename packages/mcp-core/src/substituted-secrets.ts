import { AsyncLocalStorage } from 'node:async_hooks';
import type { CodeModeUtcpClient } from '@utcp/code-mode';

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

/**
 * The method a failure has when it keeps text of its own where `rewrite`
 * cannot reach it (a `#` field): called with the redaction of an upstream
 * answer, it redacts what it keeps. `DownstreamToolError` keeps a downstream
 * server's whole answer that way.
 */
export const REDACTS_OWN_ANSWER: unique symbol = Symbol.for('bevel.mcp-core.redactsOwnAnswer');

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
 * The failure `err`, with the values substituted in `scope` redacted from
 * everything a surface reads out of it: its message and stack, the
 * upstream's answer (`data`, `response.data`, `statusText`) and its causes.
 *
 * In place, so the error keeps its class, status and cause chain — the token
 * refresh and session recovery decide on those. When a rewrite does not take
 * (a frozen error, a getter), a plain error carrying the redacted message and
 * status is returned instead: the secret never stays. A thrown number,
 * boolean or bigint is judged as the text a surface would serve it as: a key
 * of digits thrown as a number is the key all the same, and comes back as
 * that text redacted.
 */
export function redactSubstitutedFailure(err: unknown, scope: SubstitutionScope): unknown {
  if (scope.values.size === 0) return err;
  const redact = redactorFor(scope);
  if (typeof err === 'string') return redact(err);
  if (typeof err === 'number' || typeof err === 'boolean' || typeof err === 'bigint') return redactScalar(err, redact);
  if (err === null || typeof err !== 'object') return err;
  if (rewrite(err, redact, new Set())) return err;
  const withheld = new Error(redact(messageOf(err))) as Error & { status?: unknown };
  const status = statusOf(err);
  if (status !== undefined) withheld.status = status;
  return withheld;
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

/** The fields of a failure that carry text a surface may serve. */
const TEXT_FIELDS = ['message', 'stack', 'statusText'] as const;
/** The fields that carry a nested failure or response, rewritten in turn. */
const NESTED_FIELDS = ['cause', 'response', 'errors'] as const;

/** Redact `target` in place; false when some rewrite did not take, so the caller must not serve it. */
function rewrite(target: object, redact: (text: string) => string, seen: Set<object>): boolean {
  if (seen.has(target)) return true;
  seen.add(target);
  const record = target as Record<string, unknown>;
  let took = true;
  for (const field of TEXT_FIELDS) {
    const value = read(record, field);
    if (typeof value === 'string') took = assign(record, field, redact(value), value) && took;
  }
  try {
    const own = (target as Record<symbol, unknown>)[REDACTS_OWN_ANSWER];
    if (typeof own === 'function') {
      (own as (this: object, redactAnswer: (answer: unknown) => unknown) => void).call(target, (answer) => redactData(answer, redact));
    }
  } catch {
    took = false;
  }
  const data = read(record, 'data');
  if (data !== undefined) took = assign(record, 'data', redactData(data, redact), data) && took;
  for (const field of NESTED_FIELDS) {
    const nested = read(record, field);
    if (typeof nested === 'string') took = assign(record, field, redact(nested), nested) && took;
    else if (nested && typeof nested === 'object') {
      const items = Array.isArray(nested) ? nested : [nested];
      for (const item of items) if (item && typeof item === 'object') took = rewrite(item, redact, seen) && took;
      // A getter that hands out a fresh object each time was not rewritten by the above.
      took = read(record, field) === nested && took;
    }
  }
  return took;
}

/**
 * An upstream answer, redacted through its JSON text — the JSON-escaped
 * spelling of every value is one of the forms replaced, and a `${NAME}`
 * marker is JSON-safe. What comes back is a SNAPSHOT parsed from the text
 * that was checked, never the object handed in, changed or not: an object
 * says what it serialises to each time it is asked (`toJSON`, a getter), and
 * one that answered clean here could answer with the value when served.
 * Text that no longer parses (a value matched JSON's own punctuation) is
 * withheld like data that cannot be serialised, and data with no JSON text
 * at all (a function) serves nothing. A number, a boolean or a bigint is
 * checked as the text it is served as (`redactScalar`).
 */
function redactData(data: unknown, redact: (text: string) => string): unknown {
  if (typeof data === 'string') return redact(data);
  if (typeof data === 'number' || typeof data === 'boolean' || typeof data === 'bigint') return redactScalar(data, redact);
  if (data === null) return data;
  try {
    const json = JSON.stringify(data);
    if (json === undefined) return undefined;
    return JSON.parse(redact(json));
  } catch {
    return UNCHECKABLE_DATA;
  }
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

/** Set `field` when its value changed; false when the write did not take (frozen, getter-only). */
function assign(record: Record<string, unknown>, field: string, next: unknown, previous: unknown): boolean {
  if (next === previous) return true;
  try {
    Reflect.set(record, field, next);
  } catch {
    return false;
  }
  return read(record, field) === next;
}

function messageOf(err: object): string {
  try {
    const message = (err as { message?: unknown }).message;
    return typeof message === 'string' ? message : String(err);
  } catch {
    return 'The tool call failed.';
  }
}

function statusOf(err: object): unknown {
  try {
    const e = err as { status?: unknown; response?: { status?: unknown } };
    return e.status ?? e.response?.status;
  } catch {
    return undefined;
  }
}
