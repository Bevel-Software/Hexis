import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { canonicalEmail } from '../../shared/email-identity.js';
import { canonicalRoleName } from '../access-model/index.js';
import type { DbExecutor } from '../database/index.js';
import { accessChanges, accessGrants, nodes, principals, spaces } from '../database/index.js';
import type { INodeStore } from '../nodes/index.js';
import {
  ruleWordText,
  type AccessChangeRecord,
  type AccessRulesSnapshot,
  type AccessVerb,
  type IAccessRules,
  type IPrincipalStore,
  type PluginFolder,
  type PrincipalKind,
  type PrincipalRecord,
  type RuleChangeBy,
  type RuleEdit,
  type RuleEditOutcome,
  type RuleNode,
  type RulePrincipal,
  type RuleTarget,
  type RuleWord,
  type RuleWriter,
  type StoredRule,
} from './access-index.contract.js';

/** The kind of the node that stands for a kind of node (`Nodes/<Kind>`): its name is the kind. */
export const KIND_NODE_KIND = 'node-kind';
/** The kind of the node of a folder. */
export const FOLDER_KIND = 'folder';
/** The kind of a space's own node. */
export const SPACE_KIND = 'space';
/** The three permission groups of a plugin. */
export const PLUGIN_GROUP_VERBS = ['read', 'write', 'owner'] as const;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Two rule words that say the same. */
export function sameWord(a: RuleWord, b: RuleWord): boolean {
  return a.verb === b.verb && a.deny === b.deny;
}

/** `words` with each word once. */
export function distinctWords(words: readonly RuleWord[]): RuleWord[] {
  const out: RuleWord[] = [];
  for (const word of words) if (!out.some((kept) => sameWord(kept, word))) out.push({ verb: word.verb, deny: word.deny });
  return out;
}

/** The access rules, in `access_grants`, with the record of their changes in `access_changes`. */
export class DbAccessRules implements IAccessRules {
  constructor(
    private readonly db: DbExecutor,
    private readonly nodeStore: INodeStore,
    private readonly principalStore: IPrincipalStore,
  ) {}

  async snapshot(): Promise<AccessRulesSnapshot> {
    const rows = await this.db
      .select({
        verb: accessGrants.verb,
        deny: accessGrants.deny,
        nodeId: nodes.id,
        nodeKind: nodes.kind,
        spaceId: nodes.spaceId,
        path: nodes.path,
        nodeName: nodes.name,
        kind: principals.kind,
        name: principals.name,
        email: principals.email,
        displayName: principals.displayName,
      })
      .from(accessGrants)
      .innerJoin(nodes, eq(nodes.id, accessGrants.nodeId))
      .innerJoin(principals, eq(principals.id, accessGrants.principalId))
      .where(isNull(nodes.deletedAt));
    const rules: StoredRule[] = rows.map((row) => ({
      // `verb` and `kind` are `text` with a CHECK, which is what makes these casts honest.
      verb: row.verb as AccessVerb,
      deny: row.deny,
      node: { id: row.nodeId, kind: row.nodeKind, spaceId: row.spaceId, path: row.path, name: row.nodeName },
      principal: { kind: row.kind as PrincipalKind, name: row.name, email: row.email, displayName: row.displayName },
    }));
    const folders = await this.db
      .select({ name: principals.name, nodeId: nodes.id, spaceId: nodes.spaceId, path: nodes.path })
      .from(principals)
      .innerJoin(nodes, eq(nodes.id, principals.nodeId))
      .where(and(eq(principals.kind, 'plugin'), isNull(nodes.deletedAt)));
    const plugins = new Map<string, PluginFolder>();
    for (const row of folders) {
      if (row.name === null || row.spaceId === null || row.path === null) continue;
      plugins.set(row.nodeId, { plugin: pluginOf(row.name), nodeId: row.nodeId, spaceId: row.spaceId, path: row.path });
    }
    return { rules, plugins: [...plugins.values()] };
  }

  write<T>(by: RuleChangeBy, fn: (writer: RuleWriter) => Promise<T>, outer?: DbExecutor): Promise<{ value: T; nodeIds: string[] }> {
    const run = async (tx: DbExecutor): Promise<{ value: T; nodeIds: string[] }> => {
      // One change to the rules at a time, on every server-worker: each reads the rows it then writes over.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('access-rules'))`);
      const touched = new Set<string>();
      const writer: RuleWriter = {
        tx,
        edit: (edit) => this.edit(tx, by, edit, touched),
        reserveFolder: (spaceId, path) => this.reserveFolder(tx, spaceId, path),
        setPlugin: (target, plugin) => this.setPlugin(tx, by, target, plugin, touched),
        clear: (target) => this.clear(tx, by, target, touched),
      };
      const value = await fn(writer);
      return { value, nodeIds: [...touched] };
    };
    return outer ? run(outer) : this.db.transaction(run);
  }

  async nodeAt(target: RuleTarget): Promise<RuleNode | null> {
    return this.resolve(this.db, target, false);
  }

  async nodeById(nodeId: string, q: DbExecutor = this.db): Promise<RuleNode | null> {
    if (!UUID.test(nodeId)) return null;
    const node = await this.nodeStore.get(nodeId, q);
    if (!node || node.deletedAt !== null) return null;
    return { id: node.id, kind: node.kind, spaceId: node.spaceId, path: node.path, name: node.name };
  }

  async erasePerson(email: string, by: RuleChangeBy): Promise<string[]> {
    const address = canonicalEmail(email);
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('access-rules'))`);
      // The record of earlier changes keeps what was changed and loses whose address it was.
      await tx
        .update(accessChanges)
        .set({ principalEmail: null, principalEmailBidx: null })
        .where(eq(accessChanges.principalEmailBidx, address));
      const person = await this.principalStore.find({ kind: 'person', email: address }, tx);
      if (!person) return [];
      const named = await tx.selectDistinct({ nodeId: accessGrants.nodeId }).from(accessGrants).where(eq(accessGrants.principalId, person.id));
      await this.principalStore.remove(person.id, tx);
      await tx.insert(accessChanges).values({
        actorUserId: actorOf(by),
        actorBot: by.bot ?? null,
        principalKind: 'person',
        action: 'erase',
        before: [],
        after: [],
      });
      return named.map((row) => row.nodeId);
    });
  }

  async ruleCounts(): Promise<Array<{ kind: 'role' | 'group'; name: string; rules: number }>> {
    const rows = await this.db
      .select({ kind: principals.kind, name: principals.name, rules: sql<number>`count(${accessGrants.id})::int` })
      .from(principals)
      .innerJoin(accessGrants, eq(accessGrants.principalId, principals.id))
      .innerJoin(nodes, eq(nodes.id, accessGrants.nodeId))
      .where(and(inArray(principals.kind, ['role', 'group']), isNull(nodes.deletedAt)))
      .groupBy(principals.kind, principals.name);
    return rows.flatMap((row) => (row.name === null ? [] : [{ kind: row.kind as 'role' | 'group', name: row.name, rules: row.rules }]));
  }

  async changes(filter: { nodeId?: string; limit: number }): Promise<AccessChangeRecord[]> {
    const rows = await this.db
      .select()
      .from(accessChanges)
      .where(filter.nodeId === undefined ? undefined : eq(accessChanges.nodeId, filter.nodeId))
      .orderBy(desc(accessChanges.at), desc(accessChanges.id))
      .limit(Math.max(1, filter.limit));
    return rows.map((row) => ({
      id: row.id,
      at: row.at,
      actorUserId: row.actorUserId,
      actorBot: row.actorBot,
      nodeId: row.nodeId,
      nodeLabel: row.nodeLabel,
      principalId: row.principalId,
      principalKind: row.principalKind,
      principalName: row.principalName,
      principalEmail: row.principalEmail,
      action: row.action,
      verb: row.verb,
      before: row.before,
      after: row.after,
    }));
  }

  private async edit(tx: DbExecutor, by: RuleChangeBy, edit: RuleEdit, touched: Set<string>): Promise<RuleEditOutcome> {
    const node = await this.resolve(tx, edit.target, true);
    if (!node) return { ok: false, reason: 'no-node' };
    const principal = await this.principalOf(tx, edit.principal);
    if (!principal) return { ok: false, reason: 'no-principal' };
    const held = await tx
      .select({ id: accessGrants.id, verb: accessGrants.verb, deny: accessGrants.deny })
      .from(accessGrants)
      .where(and(eq(accessGrants.nodeId, node.id), eq(accessGrants.principalId, principal.id)));
    const before: RuleWord[] = held.map((row) => ({ verb: row.verb as AccessVerb, deny: row.deny }));
    const after = distinctWords(edit.next(before));
    const gone = held.filter((row) => !after.some((word) => sameWord(word, { verb: row.verb as AccessVerb, deny: row.deny })));
    const added = after.filter((word) => !before.some((had) => sameWord(had, word)));
    if (gone.length === 0 && added.length === 0) return { ok: true, nodeId: node.id, before, after: before };
    if (gone.length > 0) await tx.delete(accessGrants).where(inArray(accessGrants.id, gone.map((row) => row.id)));
    if (added.length > 0) {
      await tx.insert(accessGrants).values(added.map((word) => ({ nodeId: node.id, principalId: principal.id, verb: word.verb, deny: word.deny })));
    }
    await tx.insert(accessChanges).values({
      actorUserId: actorOf(by),
      actorBot: by.bot ?? null,
      nodeId: node.id,
      nodeLabel: await this.labelOf(tx, node),
      principalId: principal.id,
      principalKind: principal.kind,
      principalName: principal.name,
      principalEmail: principal.email,
      principalEmailBidx: principal.email,
      action: edit.action,
      verb: edit.verb ?? null,
      before: before.map(ruleWordText),
      after: after.map(ruleWordText),
    });
    touched.add(node.id);
    return { ok: true, nodeId: node.id, before, after };
  }

  private async clear(tx: DbExecutor, by: RuleChangeBy, target: RuleTarget, touched: Set<string>): Promise<void> {
    const node = await this.resolve(tx, target, false);
    if (!node) return;
    const held = await tx
      .select({ verb: accessGrants.verb, deny: accessGrants.deny, principalId: accessGrants.principalId })
      .from(accessGrants)
      .where(eq(accessGrants.nodeId, node.id));
    if (held.length === 0) return;
    const label = await this.labelOf(tx, node);
    const ids = [...new Set(held.map((row) => row.principalId))];
    const named = await tx
      .select({ id: principals.id, kind: principals.kind, name: principals.name, email: principals.email })
      .from(principals)
      .where(inArray(principals.id, ids));
    await tx.delete(accessGrants).where(eq(accessGrants.nodeId, node.id));
    await tx.insert(accessChanges).values(
      named.map((principal) => ({
        actorUserId: actorOf(by),
        actorBot: by.bot ?? null,
        nodeId: node.id,
        nodeLabel: label,
        principalId: principal.id,
        principalKind: principal.kind,
        principalName: principal.name,
        principalEmail: principal.email,
        principalEmailBidx: principal.email,
        action: 'clear',
        before: held.filter((row) => row.principalId === principal.id).map((row) => ruleWordText({ verb: row.verb as AccessVerb, deny: row.deny })),
        after: [],
      })),
    );
    touched.add(node.id);
  }

  private async reserveFolder(tx: DbExecutor, spaceId: string, path: string): Promise<string> {
    const there = await this.nodeStore.byPath(spaceId, path, tx);
    if (there) return there.id;
    const made = await this.nodeStore.upsertFile({ spaceId, path, kind: FOLDER_KIND, name: path.slice(path.lastIndexOf('/') + 1) }, tx);
    return made.node.id;
  }

  private async setPlugin(
    tx: DbExecutor,
    by: RuleChangeBy,
    target: { spaceId: string; path: string },
    plugin: string,
    touched: Set<string>,
  ): Promise<boolean> {
    const node = await this.resolve(tx, target, false);
    if (!node) return false;
    for (const verb of PLUGIN_GROUP_VERBS) {
      const name = `${plugin}/${verb}`;
      const holder = await this.principalStore.find({ kind: 'plugin', name }, tx);
      if (holder && holder.nodeId !== null && holder.nodeId !== node.id) {
        // The id is another folder's while that folder is there.
        const other = await this.nodeStore.get(holder.nodeId, tx);
        if (other && other.deletedAt === null) return false;
      }
    }
    for (const verb of PLUGIN_GROUP_VERBS) {
      await this.principalStore.ensureForNode({ kind: 'plugin', name: `${plugin}/${verb}`, nodeId: node.id }, actorOf(by), tx);
    }
    touched.add(node.id);
    return true;
  }

  /** The node at a target. `make`: the node of a kind is made when it is not there yet. */
  private async resolve(q: DbExecutor, target: RuleTarget, make: boolean): Promise<RuleNode | null> {
    if ('nodeId' in target) return this.nodeById(target.nodeId, q);
    if ('kind' in target) {
      const [row] = await q
        .select({ id: nodes.id, name: nodes.name })
        .from(nodes)
        .where(and(eq(nodes.kind, KIND_NODE_KIND), eq(nodes.name, target.kind), isNull(nodes.spaceId), isNull(nodes.deletedAt)))
        .limit(1);
      if (row) return { id: row.id, kind: KIND_NODE_KIND, spaceId: null, path: null, name: row.name };
      if (!make) return null;
      const made = await this.nodeStore.create({ kind: KIND_NODE_KIND, name: target.kind }, q);
      return { id: made.id, kind: KIND_NODE_KIND, spaceId: null, path: null, name: made.name };
    }
    if (target.path === '') {
      const [row] = await q
        .select({ id: nodes.id, name: nodes.name })
        .from(nodes)
        .where(and(eq(nodes.id, target.spaceId), eq(nodes.kind, SPACE_KIND), isNull(nodes.deletedAt)))
        .limit(1);
      return row ? { id: row.id, kind: SPACE_KIND, spaceId: null, path: null, name: row.name } : null;
    }
    const node = await this.nodeStore.byPath(target.spaceId, target.path, q);
    return node ? { id: node.id, kind: node.kind, spaceId: node.spaceId, path: node.path, name: node.name } : null;
  }

  private async principalOf(tx: DbExecutor, principal: RulePrincipal): Promise<PrincipalRecord | null> {
    if (principal.kind === 'person') {
      const person = await this.principalStore.ensure({ kind: 'person', email: principal.email }, tx);
      const name = principal.displayName?.trim();
      if (name && person.displayName !== name) {
        await tx.update(principals).set({ displayName: name }).where(eq(principals.id, person.id));
        return { ...person, displayName: name };
      }
      return person;
    }
    if (principal.kind === 'plugin') return this.principalStore.find({ kind: 'plugin', name: `${principal.plugin}/${principal.verb}` }, tx);
    if (!('name' in principal)) return this.principalStore.ensure({ kind: principal.kind }, tx);
    // Names compare as the grammar compares them: without case, spaces made alike.
    const wanted = canonicalRoleName(principal.name);
    const known = await this.principalStore.ofKind(principal.kind, tx);
    return known.find((row) => row.name !== null && canonicalRoleName(row.name) === wanted) ?? null;
  }

  private async labelOf(tx: DbExecutor, node: RuleNode): Promise<string> {
    if (node.kind === KIND_NODE_KIND) return `Nodes/${node.name}`;
    const spaceId = node.kind === SPACE_KIND ? node.id : node.spaceId;
    if (spaceId === null) return `Nodes/${node.kind}/${node.name}`;
    const [space] = await tx.select({ name: spaces.name }).from(spaces).where(eq(spaces.id, spaceId)).limit(1);
    const name = space?.name ?? '';
    return node.path ? `${name}/${node.path}` : name;
  }
}

/** The account a change is recorded under: an id that is not an account's is kept as nobody. */
function actorOf(by: RuleChangeBy): string | null {
  return by.userId !== null && UUID.test(by.userId) ? by.userId : null;
}

/** The plugin id of a permission group's name: what stands before the last slash. */
function pluginOf(name: string): string {
  const cut = name.lastIndexOf('/');
  return cut === -1 ? name : name.slice(0, cut);
}
