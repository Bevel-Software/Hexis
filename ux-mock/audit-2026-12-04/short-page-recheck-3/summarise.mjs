// Prints the budget numbers of every capture from measures/*.json. Run: node summarise.mjs [width]
import fs from 'node:fs';
const w = process.argv[2];
const files = fs.readdirSync('measures').filter((f) => /-(1440|700|375)\.json$/.test(f) && (!w || f.endsWith(`-${w}.json`)));
console.log('state | folds | words | reading | sentences(6+ words) | choices | toCopy | filled | outlined kinds | sizes | overflowX | clipped | console | unnamed | lowContrast | small');
for (const f of files.sort()) {
  const m = JSON.parse(fs.readFileSync(`measures/${f}`)); const a = m.area || {};
  const kinds = (l) => [...new Set(l || [])];
  console.log([f.replace('.json', ''), m.folds, m.words, a.readingWords, (a.sentences || []).length, a.choices, a.toCopy, kinds(a.actions?.filled).join('/') || 0, kinds(a.actions?.outlined).join('/') || 0, Object.keys(a.textSizes || {}).sort().join(','), m.pageOverflowX, (m.clipped || []).length, (m.consoleErrors || []).length, (m.unnamed || []).length, (m.lowContrast || []).length, (m.smallTargets || []).length].join(' | '));
}
