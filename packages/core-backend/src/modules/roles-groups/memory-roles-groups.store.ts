import { firstFreeId, idFromName } from './principal-id.js';
import type {
  GroupsSource,
  IRolesGroupsStore,
  RolesGroupsActor,
  StoredChange,
  StoredPrincipal,
  StoredRolesGroups,
} from './roles-groups.contract.js';

/** One kept version of a role or a group, as `versionsOf` answers it. */
export interface KeptVersion {
  readonly version: number;
  readonly name: string;
  readonly content: string;
  readonly deleted: boolean;
  readonly savedBy: string | null;
}

/**
 * Roles and groups kept in this process: for a suite, and for anything that
 * needs the store's behaviour without a database. It keeps every version, as
 * the database store does.
 */
export class MemoryRolesGroupsStore implements IRolesGroupsStore {
  private principals: StoredPrincipal[] = [];
  private groupsSource: GroupsSource = 'manual';
  // eslint-disable-next-line bevel/no-worker-local-state -- the store of a suite with no database: one process, and no deployment is built over it
  private readonly kept = new Map<string, KeptVersion[]>();
  private turn: Promise<unknown> = Promise.resolve();
  private made = 0;

  async load(): Promise<StoredRolesGroups> {
    return { principals: [...this.principals], groupsSource: this.groupsSource };
  }

  /** The versions kept of the role or group with this address id, oldest first. */
  versionsOf(kind: StoredPrincipal['kind'], id: string): KeptVersion[] {
    // The newest first: an address id made again after a removal names the new one.
    for (const [key, versions] of [...this.kept].reverse()) {
      if (key.startsWith(`${kind}\n${id}\n`)) return [...versions];
    }
    return [];
  }

  change<T>(
    decide: (stored: StoredRolesGroups) => Promise<{ change: StoredChange; value: T }>,
    actor: RolesGroupsActor,
  ): Promise<{ value: T; stored: StoredRolesGroups }> {
    const run = async (): Promise<{ value: T; stored: StoredRolesGroups }> => {
      const { change, value } = await decide(await this.load());
      // Applied to a copy, so a write that fails leaves the set as it was.
      const next = [...this.principals];
      const keep: Array<[string, KeptVersion]> = [];
      for (const write of change.writes) {
        if (write.op === 'create') {
          const id = await firstFreeId(idFromName(write.name, write.kind), (candidate) => next.some((p) => p.id === candidate));
          const node: StoredPrincipal = {
            nodeId: `node-${++this.made}`,
            kind: write.kind,
            id,
            name: write.name,
            content: write.content,
            synced: write.synced,
            version: 1,
          };
          next.push(node);
          keep.push([keyOf(node), { version: 1, name: node.name, content: node.content, deleted: false, savedBy: actor.id }]);
          continue;
        }
        const at = next.findIndex((p) => p.nodeId === write.nodeId);
        if (at === -1) throw new Error(`no role or group has the node id ${write.nodeId}`);
        const was = next[at];
        if (write.op === 'remove') {
          next.splice(at, 1);
          keep.push([keyOf(was), { version: was.version + 1, name: was.name, content: was.content, deleted: true, savedBy: actor.id }]);
        } else {
          const node = { ...was, name: write.name, content: write.content, version: was.version + 1 };
          next[at] = node;
          keep.push([keyOf(node), { version: node.version, name: node.name, content: node.content, deleted: false, savedBy: actor.id }]);
        }
      }
      this.principals = next;
      if (change.groupsSource) this.groupsSource = change.groupsSource;
      for (const [key, version] of keep) this.kept.set(key, [...(this.kept.get(key) ?? []), version]);
      return { value, stored: await this.load() };
    };
    // One change at a time, whether the one before it failed or not.
    const result = this.turn.then(run, run);
    this.turn = result.catch(() => undefined);
    return result;
  }
}

function keyOf(node: StoredPrincipal): string {
  return `${node.kind}\n${node.id}\n${node.nodeId}`;
}
