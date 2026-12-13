import { useMemo } from 'react';
import {
  useAccessRequests,
  type AccessRequestRow,
  type AccessRequestsState,
} from '../../access';
import { answerJoinRequest, listJoinRequests } from '../services/plugins.api';
import { useLibraryToast } from '../state/toast.context';

/**
 * The Library's face of {@link useAccessRequests}: one plugin's (or skill's)
 * pending requests, with the failures said as Library toasts.
 *
 * Everything about how a request is answered lives in the access module:
 * approving gives the requester what they asked for at once, declining
 * closes the request. What stays here is where the words go: the Library has
 * a toast host, and the Manage access dialog does not, which is why the
 * generic hook reports failures as state and lets each surface choose.
 */
export interface JoinRequestsState {
  requests: AccessRequestRow[];
  accept(request: AccessRequestRow): Promise<void>;
  decline(request: AccessRequestRow): Promise<void>;
  reload(): void;
}

/**
 * Where the requests come from. The default is a plugin's join requests; a
 * skill page passes the skill's write-access endpoints instead: the same
 * rows and the same two answers, about a different item.
 */
export interface JoinRequestsApi {
  list(name: string): Promise<AccessRequestRow[]>;
  answer(name: string, requestId: string, answer: 'approve' | 'decline'): Promise<void>;
}

// Lazy wrappers, not the functions themselves: the plugin API is resolved at
// call time, so a surface that never lists requests never needs those exports.
const PLUGIN_JOIN_API: JoinRequestsApi = {
  list: (name) => listJoinRequests(name),
  answer: (name, requestId, answer) => answerJoinRequest(name, requestId, answer),
};

export function useJoinRequests(plugin: string, api: JoinRequestsApi = PLUGIN_JOIN_API): JoinRequestsState {
  const toast = useLibraryToast();
  const source = useMemo(
    () => ({
      list: () => api.list(plugin),
      approve: (requestId: string) => api.answer(plugin, requestId, 'approve'),
      decline: (requestId: string) => api.answer(plugin, requestId, 'decline'),
    }),
    [api, plugin],
  );
  const state: AccessRequestsState = useAccessRequests({
    itemKey: plugin,
    source,
    onError: (message) => toast(message, 'danger'),
    onAccepted: (message) => toast(message),
  });
  return state;
}
