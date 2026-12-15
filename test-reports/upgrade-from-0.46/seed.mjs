// Seeds the OLD (0.46) server with content through its MCP tools and REST API. Writes manifest.json.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
const HX = '/workspace/scratch/hx';
const run = (...a) => execFileSync(HX, a, { encoding: 'utf8' });
const mcp = (user, tool, body) => run('mcp', user, tool, JSON.stringify({ body }));
const api = (user, m, p, b) => run('api', user, m, p, ...(b ? [JSON.stringify(b)] : []));
const M = { pages: {}, skills: {}, plugins: {}, tools: {}, branches: {}, changeRequests: {}, log: [] };
const step = (name, out) => { M.log.push({ name, out: out.slice(0, 1500) }); console.log('##', name, '\n', out.slice(0, 400)); };
const page = (path, content, branch = 'main') => { step(`write ${path}@${branch}`, mcp('admin', 'write_file', { branch, path, content, mode: 'overwrite' })); if (branch === 'main') M.pages[path] = content; };

const P = {
  overview: 'KnowledgeBase/Engineering/Overview.md',
  runbook: 'KnowledgeBase/Engineering/Runbook.md',
  pricing: 'KnowledgeBase/Sales/Pricing.md',
  secret: 'KnowledgeBase/Secret/Plan.md',
  secretAccess: 'KnowledgeBase/Secret/access.md',
  history: 'KnowledgeBase/Engineering/History.md',
};
page(P.runbook, '# Runbook\n\nRestart the service with `systemctl restart demo`.\n\nBack to [Overview](./Overview.md).\n');
page(P.pricing, '# Pricing\n\nStandard plan: 42 EUR per seat per month.\n');
page(P.overview, '# Engineering overview\n\nSee the [Runbook](Runbook.md) (relative link) and [Pricing](/KnowledgeBase/Sales/Pricing.md) (root-absolute link).\n\n![logo](../Images/logo.png)\n');
// history: three commits on one page
page(P.history, '# History\n\nversion 1\n');
page(P.history, '# History\n\nversion 2\n');
page(P.history, '# History\n\nversion 3\n');
page(P.secret, '# Secret plan\n\nCodename: BLUEFIN.\n');
page(P.secretAccess, '---\nowner:\n  - role/Admin\n---\nread:\n  - deny Bob Tester <bob@example.test>\n  - everyone\n');
// root .bevelignore (exists in 0.46 seed; replace with known content)
const ign = '# test ignore\n*.tmp\nscratch/\n';
step('bevelignore', mcp('admin', 'write_file', { branch: 'main', path: '.bevelignore', content: ign, mode: 'overwrite' }));
M.pages['.bevelignore'] = ign;
// skill under Skills/
const skill = '---\nname: release-notes\ndescription: Write release notes for a demo release.\n---\n\n# Release notes\n\n1. Read the Runbook.\n2. List the changes.\n';
page('Skills/Engineering/release-notes/SKILL.md', skill);
M.skills['release-notes'] = 'Skills/Engineering/release-notes/SKILL.md';
// plugin with skill and .tool
step('create_plugin', mcp('admin', 'create_plugin', { name: 'Weather' }));
const pskill = '---\nname: forecast\ndescription: Give a weather forecast with the weather tool.\n---\n\n# Forecast\n\nCall the weather tool for the city.\n';
page('Plugins/Weather/skills/forecast/SKILL.md', pskill);
M.skills.forecast = 'Plugins/Weather/skills/forecast/SKILL.md';
const tool = `---
id: weather_api
type: inline
description: Demo weather API.
tools:
  - name: current
    description: Current weather for a city.
    inputs:
      type: object
      properties:
        city: { type: string }
      required: [city]
    outputs:
      type: object
      properties: {}
    tool_call_template:
      call_template_type: http
      url: https://example.invalid/weather
      http_method: GET
---

Notes: a demo tool for the upgrade proof.
`;
page('Plugins/Weather/software.bevel.hexis/tools/weather.tool', tool);
M.tools.weather_api = 'Plugins/Weather/software.bevel.hexis/tools/weather.tool';
fs.writeFileSync('/workspace/scratch/manifest.json', JSON.stringify(M, null, 2));
