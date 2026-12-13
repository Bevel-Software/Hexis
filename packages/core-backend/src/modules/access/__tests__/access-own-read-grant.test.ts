import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { NodeFs } from '../../kb-fs/node-fs.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

import type { WorkspaceService } from '../../workspace/index.js';
import { FixtureAccessControlService as AccessControlService } from '../../../__tests__/real-access.js';
import { registerAccessFrontmatterExtensions } from '../../access-model/index.js';

const KB = 'knowledge-base';

const ROLES_YAML = `roles:
  Admin:
    - razvan@bevel.software
  Developer:
    - coding-agent@bevel.software
  Agent:
    - coding-agent@bevel.software
`;

// Shaped like the real files: folded descriptions, literal blocks, nested
// maps, comments — everything the access grammar's subset parser stops at.
const PIPELINE = `---
apiVersion: bevel.software/v1
kind: Pipeline
id: coding-delivery-process
name: Coding Delivery
description: >-
  End-to-end delivery of one coding ticket: workspace preparation, coding, local
  testing, a two-check review gate, staged rollout, and production verification.
# Which tickets this runner works.
queue:
  trigger: dataStatus
  projects:
    - KnowledgeBase/Engineering/Knowledge/Bevel-Platform.md
do:
  - name: Coding
    kind: agent
    instructions: |
      Implement the ticket in the workspace.
      Commit locally; never push.
owner: razvan.radulescu <razvan@bevel.software>
read: coding-agent <coding-agent@bevel.software>
write: Developer
---
`;

const AGENT = `---
apiVersion: bevel.software/v1
kind: Agent
id: delivery_coder
name: delivery-coder
description: >-
  Writes and verifies the code for one delivery ticket.
systemPrompt:
  extend: |
    You are executing exactly ONE step of a pipeline.
env:
  - { name: STAGING_URL, from: params, param: stagingUrl }
owner: razvan.radulescu <razvan@bevel.software>
read: coding-agent <coding-agent@bevel.software>
write: Developer
---

# delivery-coder
`;

describe('a file-own read grant on a whole-document configuration file', () => {
  let root: string;
  let repo: string;
  const ws = 'ws-1';

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'own-read-'));
    repo = path.join(root, ws, KB);
    await fs.mkdir(path.join(repo, 'Workflows'), { recursive: true });
    await fs.mkdir(path.join(repo, 'Agents'), { recursive: true });
    await fs.writeFile(path.join(repo, 'roles.yaml'), ROLES_YAML);
    await fs.writeFile(path.join(repo, 'access.md'), '---\nwrite:\n  - Admin\ndownload:\n  - Admin\nowner: []\n---\n');
    await fs.writeFile(path.join(repo, 'Workflows', 'access.md'), '---\nwrite: []\n---\n');
    await fs.writeFile(path.join(repo, 'Workflows', 'Coding-Delivery.workflow'), PIPELINE);
    await fs.writeFile(path.join(repo, 'Agents', 'access.md'), '---\nwrite: []\n---\n');
    await fs.writeFile(path.join(repo, 'Agents', 'delivery-coder.agent'), AGENT);
  });
  afterEach(() => fs.rm(root, { recursive: true, force: true }));

  const svc = () =>
    new AccessControlService(
      { getWorkspacePath: async () => path.join(root, ws) } as unknown as WorkspaceService,
      KB,
      new NodeFs(),
    );

  it('the grantee reads the file (registered kinds)', async () => {
    registerAccessFrontmatterExtensions(['.workflow', '.agent']);
    const s = svc();
    expect(await s.canRead(ws, 'coding-agent@bevel.software', 'Workflows/Coding-Delivery.workflow')).toBe(true);
    expect(await s.canRead(ws, 'coding-agent@bevel.software', 'Agents/delivery-coder.agent')).toBe(true);
    expect(await s.canWrite(ws, 'coding-agent@bevel.software', 'Workflows/Coding-Delivery.workflow')).toBe(true);
    // Batch path, which the explorer and the tool catalog use.
    const batch = await s.canReadBatch(ws, 'coding-agent@bevel.software', [
      'Workflows/Coding-Delivery.workflow',
      'Agents/delivery-coder.agent',
      'Workflows/README.md',
    ]);
    expect([...batch.entries()]).toEqual([
      ['Workflows/Coding-Delivery.workflow', true],
      ['Agents/delivery-coder.agent', true],
      ['Workflows/README.md', false],
    ]);
  });

  it('a stranger does not', async () => {
    registerAccessFrontmatterExtensions(['.workflow', '.agent']);
    expect(await svc().canRead(ws, 'someone@else.io', 'Workflows/Coding-Delivery.workflow')).toBe(false);
  });
});
