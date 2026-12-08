/**
 * What the tool-auth module offers the other modules. A consumer outside the
 * module imports from here, never from the files: they are the module's own
 * layout and free to move. Export what another module needs; nothing more.
 */
export { actingUser } from './acting-user.js';
export { rejectConnectionKey } from './connection-key-rejection.js';
export { InvalidTokenLabelError, TokenNotFoundError, TokenStillActiveError } from './external-api-key.errors.js';
export type { IExternalApiKeyService, KeyKindSpec, MintedExternalApiKey } from './external-api-key.interface.js';
import './external-api-key.interface.js';
export type { InternalTokenService } from './internal-token.service.js';
export type { ILlmUsageMeter } from './llm-usage-meter.js';
export {
  BearerRefusedError,
  createTokenVerifier,
  requireExternalSource,
  requireInternalSource,
} from './tool-auth.middleware.js';
export type { ConnectionChoices, ConnectionIdentities, ToolAuth } from './tool-auth.middleware.js';
export { createCallerScope, type ReadCaller } from './caller-scope.js';
import './tool-auth.middleware.js';
