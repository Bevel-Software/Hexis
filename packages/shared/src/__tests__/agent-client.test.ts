import { describe, expect, it } from 'vitest';
import {
  MAX_CLIENT_PART_LENGTH,
  agentDisplayName,
  clientHeaderValue,
  parseClientHeader,
  parseClientInfo,
  parseUserAgentClient,
} from '../agent-client.js';

/**
 * The client value a request carries: the harness (MCP client) that made the
 * call, as it reported itself. One parser serves both spellings — the
 * `X-Bevel-Client` header (`<name>[/<version>]`, each part URI-encoded) and
 * the `clientInfo` of an `initialize` message (plain JSON strings).
 *
 * The limits are the Audit log's: a value that is empty, longer than 128
 * characters, or carries a control character is not stored. A value the
 * parser refuses is never a refused call — the caller falls back to the next
 * source.
 */
describe('parseClientHeader (the X-Bevel-Client header)', () => {
  it('reads name and version', () => {
    expect(parseClientHeader('claude-code/2.1.3')).toEqual({ name: 'claude-code', version: '2.1.3' });
  });

  it('reads a name with no version', () => {
    expect(parseClientHeader('pi')).toEqual({ name: 'pi', version: null });
  });

  it('decodes URI-encoded parts, spaces included', () => {
    expect(parseClientHeader('visual%20studio%20code/1.9.2')).toEqual({
      name: 'visual studio code',
      version: '1.9.2',
    });
  });

  it('accepts parts at the 128-character limit and refuses longer ones', () => {
    expect(parseClientHeader(`${'a'.repeat(MAX_CLIENT_PART_LENGTH)}/1`)).toEqual({
      name: 'a'.repeat(MAX_CLIENT_PART_LENGTH),
      version: '1',
    });
    expect(parseClientHeader(`${'a'.repeat(MAX_CLIENT_PART_LENGTH + 1)}/1`)).toBeNull();
    expect(parseClientHeader(`name/${'v'.repeat(MAX_CLIENT_PART_LENGTH + 1)}`)).toBeNull();
  });

  it('refuses a control character in a decoded part', () => {
    expect(parseClientHeader('claude%0Acode/1')).toBeNull();
    expect(parseClientHeader('claude-code/%7F1')).toBeNull();
  });

  it('refuses a value that does not decode', () => {
    expect(parseClientHeader('claude%ZZ/1')).toBeNull();
    expect(parseClientHeader('%E0%A4%A')).toBeNull();
  });

  it('refuses an empty name or an empty version', () => {
    expect(parseClientHeader('/1.0')).toBeNull();
    expect(parseClientHeader('claude-code/')).toBeNull();
    expect(parseClientHeader('')).toBeNull();
  });

  it('refuses a name that is only whitespace, as the header builder does', () => {
    expect(parseClientHeader('%20')).toBeNull();
    expect(parseClientHeader('%20%20/1.0')).toBeNull();
    expect(parseClientInfo({ name: '   ' })).toBeNull();
  });

  it('refuses a version that is only whitespace once decoded, as the header builder does', () => {
    // `pi/%20` is not a value the builder would send: a whitespace-only
    // version is refused at encode time and the bare name goes out instead.
    expect(parseClientHeader('pi/%20')).toBeNull();
  });

  it('refuses a raw comma, which is how Node joins a repeated header, and keeps an encoded one', () => {
    expect(parseClientHeader('claude-code, pi')).toBeNull();
    expect(parseClientHeader('claude-code/1, pi/2')).toBeNull();
    expect(parseClientHeader('a%2Cb/1%2C2')).toEqual({ name: 'a,b', version: '1,2' });
  });

  it('refuses a raw slash past the separator, and keeps a version whose slash is encoded', () => {
    // The builder encodes a version's own slash as %2F, so a raw one means a
    // value that does not follow the one rule, not a version with a slash.
    expect(parseClientHeader('pi/1/2')).toBeNull();
    expect(parseClientHeader('pi/1/')).toBeNull();
    expect(parseClientHeader('pi/1%2F2')).toEqual({ name: 'pi', version: '1/2' });
  });
});

describe('parseClientInfo (the initialize message)', () => {
  it('reads name and version', () => {
    expect(parseClientInfo({ name: 'codex-mcp-client', version: '0.9.0' })).toEqual({
      name: 'codex-mcp-client',
      version: '0.9.0',
    });
  });

  it('accepts a missing version, and one that is not a string', () => {
    expect(parseClientInfo({ name: 'cursor' })).toEqual({ name: 'cursor', version: null });
    expect(parseClientInfo({ name: 'cursor', version: undefined })).toEqual({ name: 'cursor', version: null });
    expect(parseClientInfo({ name: 'cursor', version: 1.4 })).toEqual({ name: 'cursor', version: null });
  });

  it('refuses a name that is absent, empty, too long, or carries a control character', () => {
    expect(parseClientInfo(undefined)).toBeNull();
    expect(parseClientInfo(null)).toBeNull();
    expect(parseClientInfo({})).toBeNull();
    expect(parseClientInfo({ name: '' })).toBeNull();
    expect(parseClientInfo({ name: 'a\nb' })).toBeNull();
    expect(parseClientInfo({ name: 'x'.repeat(MAX_CLIENT_PART_LENGTH + 1) })).toBeNull();
  });

  it('keeps the name and drops a version that is present but not usable', () => {
    // The header builder keeps the bare name when a version is unusable — a
    // name alone names the harness better than nothing — so the parser reads
    // the handshake with the same rule and keeps the name with no version.
    expect(parseClientInfo({ name: 'cursor', version: '' })).toEqual({ name: 'cursor', version: null });
    expect(parseClientInfo({ name: 'cursor', version: '1\n4' })).toEqual({ name: 'cursor', version: null });
    expect(parseClientInfo({ name: 'cursor', version: 'v'.repeat(MAX_CLIENT_PART_LENGTH + 1) })).toEqual({
      name: 'cursor',
      version: null,
    });
    expect(parseClientInfo({ name: 'cursor', version: '   ' })).toEqual({ name: 'cursor', version: null });
  });
});

describe('clientHeaderValue (the value a proxy sends upstream)', () => {
  it('joins name and version with a slash', () => {
    expect(clientHeaderValue({ name: 'claude-code', version: '2.1.3' })).toBe('claude-code/2.1.3');
  });

  it('sends the name alone when there is no version', () => {
    expect(clientHeaderValue({ name: 'pi', version: null })).toBe('pi');
    expect(clientHeaderValue({ name: 'pi', version: '' })).toBe('pi');
  });

  it('URI-encodes each part, so a name with spaces travels as one value', () => {
    expect(clientHeaderValue({ name: 'visual studio code', version: '1.9.2' })).toBe(
      'visual%20studio%20code/1.9.2',
    );
  });

  it('encodes a version with a slash, so it cannot be mistaken for the separator', () => {
    expect(clientHeaderValue({ name: 'x', version: '1.0/2' })).toBe('x/1.0%2F2');
  });

  it('sends nothing when there is no usable name', () => {
    expect(clientHeaderValue(null)).toBeNull();
    expect(clientHeaderValue(undefined)).toBeNull();
    expect(clientHeaderValue({ name: '', version: '1' })).toBeNull();
    expect(clientHeaderValue({ name: '   ', version: '1' })).toBeNull();
  });

  it('sends nothing when the name breaks the parser rules, and the bare name for a broken version', () => {
    // A name past the limit, or one a URI cannot encode, names no header.
    expect(clientHeaderValue({ name: 'a'.repeat(MAX_CLIENT_PART_LENGTH + 1), version: '1' })).toBeNull();
    expect(clientHeaderValue({ name: 'claud\ud800e', version: '1' })).toBeNull();
    // A version past the limit, or one a URI cannot encode, still names the
    // harness — better a bare name than nothing.
    expect(clientHeaderValue({ name: 'pi', version: 'a'.repeat(MAX_CLIENT_PART_LENGTH + 1) })).toBe('pi');
    expect(clientHeaderValue({ name: 'pi', version: '0.\ud80052.0' })).toBe('pi');
  });
});

describe('parseUserAgentClient (the User-Agent of a known harness)', () => {
  it('reads the three User-Agents measured on real harness calls', () => {
    expect(parseUserAgentClient('claude-code/2.1.332 (sdk-cli, agent-sdk/0.3.326)')).toEqual({
      name: 'claude-code',
      version: '2.1.332',
    });
    expect(parseUserAgentClient('codex-mcp-client/0.171.0')).toEqual({ name: 'codex-mcp-client', version: '0.171.0' });
    // Pi's MCP adapter rides plain undici, which names no harness.
    expect(parseUserAgentClient('undici')).toBeNull();
  });

  it('reads the OpenCode and Claude connector User-Agents measured on tools/call', () => {
    expect(parseUserAgentClient('opencode/1.19.6')).toEqual({ name: 'opencode', version: '1.19.6' });
    // A Claude custom connector calls from Anthropic's servers with exactly
    // this value and no version.
    expect(parseUserAgentClient('Claude-User')).toEqual({ name: 'claude-user', version: null });
    expect(parseUserAgentClient('Claude-User-Other')).toBeNull();
    // The connector's add check, from Anthropic's servers too: no harness.
    expect(parseUserAgentClient('python-httpx/0.28.1')).toBeNull();
  });

  it('reads an empty version as none, and only under a known prefix', () => {
    expect(parseUserAgentClient('claude-code/')).toEqual({ name: 'claude-code', version: null });
    expect(parseUserAgentClient('claude-code')).toBeNull();
    expect(parseUserAgentClient('curl/8.4.0')).toBeNull();
    expect(parseUserAgentClient(undefined)).toBeNull();
  });

  it('refuses a version past the limit or with a control character', () => {
    expect(parseUserAgentClient(`claude-code/${'a'.repeat(MAX_CLIENT_PART_LENGTH + 1)}`)).toBeNull();
    expect(parseUserAgentClient('claude-code/2.1.332\n')).toBeNull();
  });
});

describe('agentDisplayName', () => {
  it('names the well-known clients as a person does', () => {
    expect(agentDisplayName('claude-code')).toBe('Claude Code');
    expect(agentDisplayName('pi')).toBe('Pi');
    expect(agentDisplayName('codex-mcp-client')).toBe('Codex');
    expect(agentDisplayName('Cursor-VSCode')).toBe('Cursor');
    expect(agentDisplayName('opencode')).toBe('OpenCode');
    expect(agentDisplayName('claude-user')).toBe('Claude connector');
    expect(agentDisplayName('Anthropic/ClaudeAI')).toBe('Claude connector');
    expect(agentDisplayName('Anthropic/Toolbox')).toBe('Claude connector');
  });

  it("names the local proxy's own upstream client as a local proxy of unknown harness", () => {
    expect(agentDisplayName('utcp-mcp-client')).toBe('Local proxy · harness unknown');
    expect(agentDisplayName('utcp-mcp-client-1a2b3c')).toBe('Local proxy · harness unknown');
    // The legacy name is `utcp-mcp-client-<session key>`; an unrelated name
    // that merely starts with the prefix is nobody's proxy.
    expect(agentDisplayName('utcp-mcp-clientish')).toBe('Utcp Mcp Clientish');
  });

  it('title-cases an unknown name, and has no name for a blank one', () => {
    expect(agentDisplayName('my_custom-agent')).toBe('My Custom Agent');
    expect(agentDisplayName('   ')).toBe('Unknown agent');
  });

  it('looks a name up on own properties only, so prototype keys read as names', () => {
    expect(typeof agentDisplayName('__proto__')).toBe('string');
    expect(agentDisplayName('__proto__')).toBe('Proto');
    expect(typeof agentDisplayName('constructor')).toBe('string');
    expect(agentDisplayName('constructor')).toBe('Constructor');
  });
});
