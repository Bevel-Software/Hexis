import { SpaceRefusedError } from './space-names.js';

/** Refuse a person who may not make or change shared spaces: the one sentence for the app's routes and the agent's tool. */
export async function assertMayManageSpaces(mayManage: (userEmail: string) => Promise<boolean>, userEmail: string): Promise<void> {
  if (await mayManage(userEmail)) return;
  throw new SpaceRefusedError(
    'Making and changing spaces needs the "Create Spaces" role. An admin can give it to you under App roles.',
    403,
    'space-role-missing',
  );
}
