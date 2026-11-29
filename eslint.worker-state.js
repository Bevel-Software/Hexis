// The `bevel/no-worker-local-state` rule. Used by `eslint.config.js`, where
// the reason for it is written next to the files it covers; this file holds
// the mechanics.
//
// A deployment runs several identical server-workers, and any request may
// land on any of them. Whatever a module keeps in a plain field, a
// module-level collection or a timer exists once PER WORKER: the other
// workers cannot see it, and work on a timer happens once per worker. The
// rule flags the shapes that state takes, where it is written, and says
// which state contract to ask for instead (`contracts/state`).
//
// What it flags, in the files it is applied to:
//
//   - a class field or a module-level binding initialised with an EMPTY
//     `new Map()`, `new Set()`, `new WeakMap()` or `new WeakSet()`. A
//     collection built with its contents (`new Set(['a', 'b'])`) is a lookup
//     table, not state, and passes;
//   - `setInterval(...)`: work on a timer;
//   - `new InProcessKeyedLock(...)`: a lock no other worker can see.
//
// A collection made inside a function body is a request's own scratch space
// and passes. What truly belongs to one worker (the sockets it holds, the
// child processes it started, what it is in the middle of) stays where it
// is, with a disable comment that says why:
//
//   // eslint-disable-next-line bevel/no-worker-local-state -- the response streams this worker holds
//
// The comment is the register of exceptions: `git grep no-worker-local-state`
// lists every piece of state that is a worker's own on purpose.

const COLLECTIONS = new Set(['Map', 'Set', 'WeakMap', 'WeakSet']);

const CHOICES =
  'Ask for the state contract that matches what this is (contracts/state): ' +
  'remembered to avoid reading something again: a cache (`caches.create`), which names the signals that drop it; ' +
  'left by one request for a later one: a shared store; ' +
  'a count per key over a time window: a shared counter; ' +
  '"only one of these at a time": a keyed lock; ' +
  '"callers asking at the same moment share one run": an in-flight guard; ' +
  'something other workers must hear about: a signal. ' +
  'If it truly belongs to this worker (a socket it holds, a child process it started), keep it and say why: ' +
  '`// eslint-disable-next-line bevel/no-worker-local-state -- <why this is one worker\'s own>`.';

/** Whether `node` is `new Map()` and the like, with no contents given. */
function isEmptyCollection(node) {
  return (
    node?.type === 'NewExpression' &&
    node.callee.type === 'Identifier' &&
    COLLECTIONS.has(node.callee.name) &&
    node.arguments.length === 0
  );
}

/** Whether `node` sits at the top level of its module (not inside any function or class body). */
function isModuleLevel(node) {
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (
      parent.type === 'FunctionDeclaration' ||
      parent.type === 'FunctionExpression' ||
      parent.type === 'ArrowFunctionExpression' ||
      parent.type === 'ClassBody'
    ) {
      return false;
    }
  }
  return true;
}

/** @type {import('eslint').Rule.RuleModule} */
export const noWorkerLocalState = {
  meta: {
    type: 'problem',
    docs: {
      description:
        "State kept in one server-worker's memory, or work on a timer, where the other workers cannot see it",
    },
    schema: [],
    messages: {
      field:
        'This collection lives in ONE server-worker\'s memory: a request that lands on another worker does not see ' +
        'what is in it. ' +
        CHOICES,
      moduleLevel:
        'This module-level collection exists once per server-worker: what one worker puts in it, the others never see. ' +
        CHOICES,
      timer:
        '`setInterval` in a module runs once in EVERY server-worker: a sweep that deletes files would run several ' +
        'times over one folder. Declare a job instead (`JobDeclaration` in contracts/state) and say whether it runs ' +
        '`once` across the deployment or on `every-worker`; the server-worker runs it.',
      lock:
        'A lock made here is this server-worker\'s only: another worker takes the same key at the same time. Take ' +
        'the deployment\'s lock (`IKeyedLock`, handed in by the composition root) with a kind from contracts/locks.ts.',
    },
  },
  create(context) {
    return {
      PropertyDefinition(node) {
        if (isEmptyCollection(node.value)) context.report({ node, messageId: 'field' });
      },
      VariableDeclarator(node) {
        if (isEmptyCollection(node.init) && isModuleLevel(node)) context.report({ node, messageId: 'moduleLevel' });
      },
      CallExpression(node) {
        if (node.callee.type === 'Identifier' && node.callee.name === 'setInterval') {
          context.report({ node, messageId: 'timer' });
        }
      },
      NewExpression(node) {
        if (node.callee.type === 'Identifier' && node.callee.name === 'InProcessKeyedLock') {
          context.report({ node, messageId: 'lock' });
        }
      },
    };
  },
};

export const workerStatePlugin = { rules: { 'no-worker-local-state': noWorkerLocalState } };
