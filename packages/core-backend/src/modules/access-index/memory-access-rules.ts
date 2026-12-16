import { canonicalEmail } from '../../shared/email-identity.js';
import { canonicalRoleName } from '../access-model/index.js';
import {
  ruleWordText,
  type AccessChangeRecord,
  type AccessRulesSnapshot,
  type IAccessRules,
  type PluginFolder,
  type RuleChangeBy,
  type RuleEdit,
  type RuleEditOutcome,
  type RuleHolder,
  type RuleNode,
  type RulePrincipal,
  type RuleTarget,
  type RuleWord,
  type RuleWriter,
  type StoredRule,
} from './access-index.contract.js';
import { FOLDER_KIND, KIND_NODE_KIND, PLUGIN_GROUP_VERBS, SPACE_KIND, distinctWords, sameWord } from './access-rules.store.js';

/** The roles and groups a rule may name, as the roles source answers them. */
export interface KnownRolesGroups {
  current(): Promise<{
    readonly roles: ReadonlyArray<{ readonly id: string; readonly name: string }>;
    readonly groups: ReadonlyArray<{ readonly id: string; readonly name: string; readonly synced: boolean }>;
    readonly groupsSource: 'manual' | 'directory';
  }>;
}

interface HeldRule extends RuleWord {
  readonly nodeId: string;
  /** Who the rule names: a person by address, a role or group by its id, a plugin group by its folder and verb. */
  readonly holder: string;
}

/**
 * The access rules kept in this process: for a suite, and for anything that
 * needs the rules' behaviour without a database. The nodes a rule can stand
 * on are told to it (`addSpace`, `putNode`, `putNodeOutside`); a role or a
 * group is known by its id, so its rules follow a rename as they do in the
 * database.
 */
export class MemoryAccessRules implements IAccessRules {
  // eslint-disable-next-line bevel/no-worker-local-state -- the store of a suite with no database: one process, and no deployment is built over it
  private readonly nodes = new Map<string, RuleNode>();
  // eslint-disable-next-line bevel/no-worker-local-state -- as `nodes`
  private readonly spaceNames = new Map<string, string>();
  // eslint-disable-next-line bevel/no-worker-local-state -- as `nodes`
  private readonly people = new Map<string, string | null>();
  // eslint-disable-next-line bevel/no-worker-local-state -- as `nodes`
  private readonly pluginOfNode = new Map<string, string>();
  private rules: HeldRule[] = [];
  private readonly log: AccessChangeRecord[] = [];
  private made = 0;
  private turn: Promise<unknown> = Promise.resolve();

  constructor(private readonly known: KnownRolesGroups) {}

  /** Say that a space is there. Its root can carry rules from then on. */
  addSpace(spaceId: string, name: string): void {
    this.spaceNames.set(spaceId, name);
    this.nodes.set(spaceId, { id: spaceId, kind: SPACE_KIND, spaceId: null, path: null, name });
  }

  /** Say that a folder or a file is at a path of a space. Answers its node's id. */
  putNode(spaceId: string, path: string, kind: 'folder' | 'file'): string {
    const there = this.at(spaceId, path);
    if (there) return there.id;
    const id = `node-${++this.made}`;
    this.nodes.set(id, { id, kind: kind === 'folder' ? FOLDER_KIND : 'file', spaceId, path, name: path.slice(path.lastIndexOf('/') + 1) });
    return id;
  }

  /** Say that a node of `kind` is there, outside any space. Answers its id. */
  putNodeOutside(kind: string, name: string): string {
    const id = `node-${++this.made}`;
    this.nodes.set(id, { id, kind, spaceId: null, path: null, name });
    return id;
  }

  /** Take the node at a path away, with everything below it. Their rules go with them. */
  removeNode(spaceId: string, path: string): void {
    for (const node of [...this.nodes.values()]) {
      if (node.spaceId !== spaceId || node.path === null) continue;
      if (node.path !== path && !node.path.startsWith(`${path}/`)) continue;
      this.nodes.delete(node.id);
      this.rules = this.rules.filter((rule) => rule.nodeId !== node.id);
    }
  }

  /** Move the node at a path, with everything below it. Their rules stay with them. */
  moveNode(spaceId: string, fromPath: string, toPath: string): void {
    for (const node of [...this.nodes.values()]) {
      if (node.spaceId !== spaceId || node.path === null) continue;
      if (node.path !== fromPath && !node.path.startsWith(`${fromPath}/`)) continue;
      const path = `${toPath}${node.path.slice(fromPath.length)}`;
      this.nodes.set(node.id, { ...node, path, name: path.slice(path.lastIndexOf('/') + 1) });
    }
  }

  /** Take every rule, every plugin and every node below the spaces away, as before anything was told. */
  forget(): void {
    for (const node of [...this.nodes.values()]) if (node.kind !== SPACE_KIND) this.nodes.delete(node.id);
    this.rules = [];
    this.pluginOfNode.clear();
  }

  async snapshot(): Promise<AccessRulesSnapshot> {
    const { roles, groups, groupsSource } = await this.known.current();
    const counting = groups.filter((group) => group.synced === (groupsSource === 'directory'));
    const holderOf = (holder: string): RuleHolder | null => {
      const [kind, key, verb] = holder.split('\n');
      if (kind === 'person') return { kind, name: null, email: key!, displayName: this.people.get(key!) ?? null };
      if (kind === 'everyone' || kind === 'agents') return { kind, name: null, email: null, displayName: null };
      if (kind === 'role') {
        const role = roles.find((candidate) => candidate.id === key);
        return role ? { kind, name: role.name, email: null, displayName: null } : null;
      }
      if (kind === 'group') {
        // The group the rule was written for, or, once the groups source changed, the group of its name that counts now.
        const named = groups.find((candidate) => candidate.id === key);
        const group = named && (counting.find((candidate) => candidate.id === key) ?? counting.find((candidate) => canonicalRoleName(candidate.name) === canonicalRoleName(named.name)));
        return group ? { kind, name: group.name, email: null, displayName: null } : null;
      }
      const plugin = this.pluginOfNode.get(key!);
      return plugin !== undefined ? { kind: 'plugin', name: `${plugin}/${verb}`, email: null, displayName: null } : null;
    };
    const rules: StoredRule[] = [];
    for (const rule of this.rules) {
      const node = this.nodes.get(rule.nodeId);
      const principal = holderOf(rule.holder);
      if (node && principal) rules.push({ verb: rule.verb, deny: rule.deny, node, principal });
    }
    const plugins: PluginFolder[] = [];
    for (const [nodeId, plugin] of this.pluginOfNode) {
      const node = this.nodes.get(nodeId);
      if (node?.spaceId != null && node.path !== null) plugins.push({ plugin, nodeId, spaceId: node.spaceId, path: node.path });
    }
    return { rules, plugins };
  }

  write<T>(by: RuleChangeBy, fn: (writer: RuleWriter) => Promise<T>): Promise<{ value: T; nodeIds: string[] }> {
    const run = async (): Promise<{ value: T; nodeIds: string[] }> => {
      // Applied to copies, so a change that fails leaves the rules as they were.
      const rules = this.rules;
      const plugins = new Map(this.pluginOfNode);
      const logged = this.log.length;
      const touched = new Set<string>();
      const writer: RuleWriter = {
        tx: null,
        edit: (edit) => this.edit(by, edit, touched),
        reserveFolder: async (spaceId, path) => this.putNode(spaceId, path, 'folder'),
        setPlugin: async (target, plugin) => {
          const node = this.at(target.spaceId, target.path);
          if (!node) return false;
          for (const [nodeId, held] of this.pluginOfNode) if (held === plugin && nodeId !== node.id && this.nodes.has(nodeId)) return false;
          this.pluginOfNode.set(node.id, plugin);
          touched.add(node.id);
          return true;
        },
        clear: async (target) => {
          const node = this.resolve(target, false);
          if (!node || !this.rules.some((rule) => rule.nodeId === node.id)) return;
          this.rules = this.rules.filter((rule) => rule.nodeId !== node.id);
          touched.add(node.id);
        },
      };
      try {
        const value = await fn(writer);
        return { value, nodeIds: [...touched] };
      } catch (err) {
        this.rules = rules;
        this.pluginOfNode.clear();
        for (const [nodeId, plugin] of plugins) this.pluginOfNode.set(nodeId, plugin);
        this.log.length = logged;
        throw err;
      }
    };
    // One change at a time, whether the one before it failed or not.
    const result = this.turn.then(run, run);
    this.turn = result.catch(() => undefined);
    return result;
  }

  async nodeAt(target: RuleTarget): Promise<RuleNode | null> {
    return this.resolve(target, false);
  }

  async nodeById(nodeId: string): Promise<RuleNode | null> {
    return this.nodes.get(nodeId) ?? null;
  }

  async erasePerson(email: string, by: RuleChangeBy): Promise<string[]> {
    const holder = `person\n${canonicalEmail(email)}`;
    const named = [...new Set(this.rules.filter((rule) => rule.holder === holder).map((rule) => rule.nodeId))];
    this.rules = this.rules.filter((rule) => rule.holder !== holder);
    for (const record of this.log) {
      if (record.principalEmail === canonicalEmail(email)) Object.assign(record, { principalEmail: null });
    }
    this.people.delete(canonicalEmail(email));
    this.record(by, null, { kind: 'person', name: null, email: null, displayName: null }, 'erase', undefined, [], []);
    return named;
  }

  async ruleCounts(): Promise<Array<{ kind: 'role' | 'group'; name: string; rules: number }>> {
    const counts = new Map<string, { kind: 'role' | 'group'; name: string; rules: number }>();
    for (const rule of (await this.snapshot()).rules) {
      const { kind, name } = rule.principal;
      if ((kind !== 'role' && kind !== 'group') || name === null) continue;
      const key = `${kind}\n${name}`;
      const held = counts.get(key) ?? { kind, name, rules: 0 };
      counts.set(key, { ...held, rules: held.rules + 1 });
    }
    return [...counts.values()];
  }

  async changes(filter: { nodeId?: string; limit: number }): Promise<AccessChangeRecord[]> {
    return this.log
      .filter((record) => filter.nodeId === undefined || record.nodeId === filter.nodeId)
      .slice()
      .reverse()
      .slice(0, Math.max(1, filter.limit));
  }

  private async edit(by: RuleChangeBy, edit: RuleEdit, touched: Set<string>): Promise<RuleEditOutcome> {
    const node = this.resolve(edit.target, true);
    if (!node) return { ok: false, reason: 'no-node' };
    const found = await this.holderOf(edit.principal);
    if (!found) return { ok: false, reason: 'no-principal' };
    const before = this.rules.filter((rule) => rule.nodeId === node.id && rule.holder === found.holder).map(({ verb, deny }) => ({ verb, deny }));
    const after = distinctWords(edit.next(before));
    const same = before.length === after.length && before.every((word) => after.some((kept) => sameWord(kept, word)));
    if (same) return { ok: true, nodeId: node.id, before, after: before };
    this.rules = [
      ...this.rules.filter((rule) => rule.nodeId !== node.id || rule.holder !== found.holder),
      ...after.map((word) => ({ ...word, nodeId: node.id, holder: found.holder })),
    ];
    this.record(by, node, found.principal, edit.action, edit.verb, before, after);
    touched.add(node.id);
    return { ok: true, nodeId: node.id, before, after };
  }

  private record(
    by: RuleChangeBy,
    node: RuleNode | null,
    principal: RuleHolder,
    action: string,
    verb: string | undefined,
    before: readonly RuleWord[],
    after: readonly RuleWord[],
  ): void {
    this.log.push({
      id: `change-${this.log.length + 1}`,
      at: new Date(),
      actorUserId: by.userId,
      actorBot: by.bot ?? null,
      nodeId: node?.id ?? null,
      nodeLabel: node ? this.labelOf(node) : null,
      principalId: null,
      principalKind: principal.kind,
      principalName: principal.name,
      principalEmail: principal.email,
      action,
      verb: verb ?? null,
      before: before.map(ruleWordText),
      after: after.map(ruleWordText),
    });
  }

  private labelOf(node: RuleNode): string {
    if (node.kind === KIND_NODE_KIND) return `Nodes/${node.name}`;
    if (node.kind !== SPACE_KIND && node.spaceId === null) return `Nodes/${node.kind}/${node.name}`;
    const name = this.spaceNames.get(node.kind === SPACE_KIND ? node.id : (node.spaceId ?? '')) ?? '';
    return node.path ? `${name}/${node.path}` : name;
  }

  private at(spaceId: string, path: string): RuleNode | null {
    if (path === '') return this.nodes.get(spaceId) ?? null;
    for (const node of this.nodes.values()) if (node.spaceId === spaceId && node.path === path) return node;
    return null;
  }

  private resolve(target: RuleTarget, make: boolean): RuleNode | null {
    if ('nodeId' in target) return this.nodes.get(target.nodeId) ?? null;
    if (!('kind' in target)) return this.at(target.spaceId, target.path);
    for (const node of this.nodes.values()) if (node.kind === KIND_NODE_KIND && node.name === target.kind) return node;
    if (!make) return null;
    const node: RuleNode = { id: `node-${++this.made}`, kind: KIND_NODE_KIND, spaceId: null, path: null, name: target.kind };
    this.nodes.set(node.id, node);
    return node;
  }

  private async holderOf(principal: RulePrincipal): Promise<{ holder: string; principal: RuleHolder } | null> {
    if (principal.kind === 'person') {
      const email = canonicalEmail(principal.email);
      const name = principal.displayName?.trim() || this.people.get(email) || null;
      this.people.set(email, name);
      return { holder: `person\n${email}`, principal: { kind: 'person', name: null, email, displayName: name } };
    }
    if (principal.kind !== 'plugin' && !('name' in principal)) {
      return { holder: principal.kind, principal: { kind: principal.kind, name: null, email: null, displayName: null } };
    }
    if (principal.kind === 'plugin') {
      if (!(PLUGIN_GROUP_VERBS as readonly string[]).includes(principal.verb)) return null;
      for (const [nodeId, plugin] of this.pluginOfNode) {
        if (plugin !== principal.plugin) continue;
        return {
          holder: `plugin\n${nodeId}\n${principal.verb}`,
          principal: { kind: 'plugin', name: `${plugin}/${principal.verb}`, email: null, displayName: null },
        };
      }
      return null;
    }
    const { roles, groups, groupsSource } = await this.known.current();
    const wanted = canonicalRoleName(principal.name);
    const candidates = principal.kind === 'role' ? roles : groups.filter((group) => group.synced === (groupsSource === 'directory'));
    const hit = candidates.find((candidate) => canonicalRoleName(candidate.name) === wanted);
    return hit ? { holder: `${principal.kind}\n${hit.id}`, principal: { kind: principal.kind, name: hit.name, email: null, displayName: null } } : null;
  }
}
