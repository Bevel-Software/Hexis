import type { IAccessRules } from '../access-index/index.js';
import { AccessControlService, type AccessControlDeps } from './access-control.service.js';
import { AccessMutationService } from './access-mutation.service.js';

export interface AccessServicesDeps extends AccessControlDeps {
  /** The rules, read by the one service and changed by the other. */
  readonly rules: IAccessRules;
}

/**
 * The access module's two services over one set of rules: who may do what,
 * and the change of a rule. The composition root builds a deployment's with
 * this call.
 */
export function createAccessServices(deps: AccessServicesDeps): {
  accessControl: AccessControlService;
  accessMutation: AccessMutationService;
} {
  const accessControl = new AccessControlService(deps);
  const accessMutation = new AccessMutationService({
    rules: deps.rules,
    accessControl,
    spaces: deps.spaces,
    principals: deps.principals,
  });
  return { accessControl, accessMutation };
}
