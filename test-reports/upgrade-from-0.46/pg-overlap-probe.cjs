// Diagnostic preload (test only): when a query is sent on a pg client that is already
// executing one, print both SQL texts and the caller's stack. Load with
// NODE_OPTIONS="--require <this file> --stack-trace-limit=200".
const { createRequire } = require('node:module');
const req = createRequire('/workspace/new/packages/core-backend/package.json');
const pg = req('pg');
const base = pg.Client.prototype.query;
let n = 0;
pg.Client.prototype.query = function (config, values, cb) {
  const text = typeof config === 'string' ? config : config && config.text;
  const busy = this.activeQuery || (this.queryQueue && this.queryQueue.length > 0);
  if (busy && n < 20) {
    n++;
    const active = this.activeQuery && (this.activeQuery.text || '(no text)');
    const queued = (this.queryQueue || []).map((q) => q.text);
    process.stderr.write(`[pg-overlap #${n}] NEW: ${String(text).slice(0, 1200)}\n  ACTIVE: ${String(active).slice(0, 1200)}\n  QUEUED: ${JSON.stringify(queued).slice(0, 1200)}\n  STACK: ${new Error().stack.split('\n').slice(2).filter((l) => !l.includes('drizzle-orm')).join('\n  ')}\n`);
  }
  return base.call(this, config, values, cb);
};
