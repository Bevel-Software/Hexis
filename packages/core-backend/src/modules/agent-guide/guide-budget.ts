/**
 * How much each layer of what an agent is told may cost, in tokens.
 *
 * Three layers (openspec/changes/agent-guide-layers/design.md): what every
 * connection carries (the handshake instructions and the tool list), what an
 * agent reads on first contact (the start section `get_agent_guide` answers
 * with), and what it fetches only when a task needs it (every other section).
 * A line in the first layer costs every conversation and every sub-agent; a
 * line in the last costs only the tasks that fetch it. The budgets are what
 * keeps the guide from growing into a document every agent loads whole and
 * reads little of, which is what a customer's agent did fifteen times in one
 * day.
 *
 * Counted with the `o200k_base` encoding by `__tests__/guide-budget.test.ts`.
 * It is a real tokenizer that runs offline; it is not Claude's own, which
 * usually counts somewhat more for the same text, so these are ceilings to
 * compare against each other and over time rather than a model's bill.
 *
 * Every number is one a reviewer may move. The point of pinning them is that
 * growing the guide is a decision someone takes, not a paragraph someone
 * appends: a section that needs more room says why in the pull request that
 * raises its line here.
 */

/** The encoding the budgets are counted in. */
export const GUIDE_TOKEN_ENCODING = 'o200k_base';

/** The platform's part of the handshake instructions: the header and the shared file rules. */
export const INSTRUCTIONS_TOKEN_BUDGET = 2_000;

/**
 * The platform's own tools as the hosted endpoint lists them to an MCP client:
 * each name, description (with its `Call:` line and, on the four
 * knowledge-base tools, the purpose prefix) and input schema. Measured over
 * every registrar the root mounts, the change-request readers and `open_page`
 * included: 46 tools, 17,278 tokens at 0.35.0 (an earlier figure of 15,710
 * left those five out). 18,000 since `merge_change_request` came back
 * (about 430: 47 tools). 19,000 since `get_access` and `set_access`: access
 * rules left the files, so agents read and change them through these two
 * (about 800: 49 tools). 19,500 since `create_space`: what the app can do, an
 * agent can do for its person (about 400: 51 tools). 19,550 since
 * `read_file` takes `maxImageMb` (about 45).
 */
export const TOOL_LIST_TOKEN_BUDGET = 19_550;

/** The ceiling for a section a distribution adds, which core's checks cannot see: the same as core's own. */
export const SECTION_TOKEN_BUDGET = 2_500;

/**
 * Each core section's budget, by id. A section without a line here fails the
 * budget test: a new section starts by saying what it may cost.
 */
export const SECTION_TOKEN_BUDGETS: Readonly<Record<string, number>> = Object.freeze({
  'start-here': 1_200,
  onboarding: SECTION_TOKEN_BUDGET,
  'how-agents-find-things': SECTION_TOKEN_BUDGET,
  'for-git-users': SECTION_TOKEN_BUDGET,
  glossary: SECTION_TOKEN_BUDGET,
  'directory-structure': SECTION_TOKEN_BUDGET,
  'where-a-new-file-goes': SECTION_TOKEN_BUDGET,
  'working-with-files': SECTION_TOKEN_BUDGET,
  // 2,525 since it says which writes to a path you cannot read get
  // `read_file`'s refusal instead of `write-denied` (`edit_file` and a copy's
  // or move's source): an agent told otherwise reads the wrong answer as a
  // proposable write. SECTION_TOKEN_BUDGET (2,500) before. 2,600 since it
  // says outright that approving a change takes `write`, not `owner`, and
  // that a moved file also takes a writer of the path it leaves: agents
  // asked who may approve named the owner alone and left the writers out.
  'access-control': 2_600,
  'drafts-and-change-requests': SECTION_TOKEN_BUDGET,
  skills: SECTION_TOKEN_BUDGET,
  tools: SECTION_TOKEN_BUDGET,
  // A tool that sends a file (`format: file-path`) is declared in the `.tool`
  // itself, and the section was at its ceiling before that paragraph. 2,750
  // since it also says how a file goes as one part of a form: where that is
  // declared, what each part is sent as and what refuses the call (the review
  // asked for each, and a tool author learns it nowhere else); 2,700 before.
  // 2,825 since it says how a service that signs in with two values is
  // declared (Basic, the platform encodes): agents wrote such a tool with one
  // token field, and the person's plain token was then refused by the service.
  // 2,950 since it says how a tool returns a file as text (`format: document`
  // on `outputs`, the paging inputs and the size limit): a tool author has no
  // other place to learn the declaration.
  'tool-manuals': 2_950,
  // The page contract is long by nature (the frame, the bridge, the link
  // rules, pages that load live data), and an agent fetches it only to build
  // a page. 6,000 since it says how a page shows an image file (`read_file`
  // answers the picture, up to its `maxImageMb`) with the script that reads each one as it comes
  // near the screen; 5,650 since `uploadFile` lists the refusal of a whole zip, what
  // it carries in place of an `error.code` and which entries cause it; 5,600
  // since an Allow is remembered by the page's content (a rule a page
  // author must know); 5,500 before.
  'html-views': 6_000,
  conventions: SECTION_TOKEN_BUDGET,
  'new-knowledge-base': SECTION_TOKEN_BUDGET,
});

/**
 * Every core section at once: what `section: "all"` returns. 24,500 since
 * `directory-structure` says that the root folders are spaces, that a space
 * may be kept in a repository of its own, and that one call takes paths in
 * one repository's spaces (about 85: the refusal of a call that mixes two is
 * new, and an agent has no other place to learn why); 24,400 since
 * `access-control` says that approving a change takes `write`, not `owner`,
 * with the one more approval a moved file takes, and that rules which already
 * do what was asked get no change offered (about 65: agents asked who may
 * approve named the owner alone, and left the asking writer out); 24,325 since
 * `where-a-new-file-goes` sends what a person calls private to their personal
 * knowledge folder without a question, and says the agent chooses every
 * other place and asks only about the business (about 100: most people do not
 * know there are folders behind the chat, and the rule it replaces made the
 * agent ask them for one); 24,225 since
 * `tool-manuals` says how a tool returns a file as text (about 120); 24,100 since
 * `drafts-and-change-requests` said a refused sync names in `stuck` the files
 * whose save never landed (about 25: without a screen for such saves, that
 * answer is the one place a person learns which file to save again); 24,075 since
 * `drafts-and-change-requests` says that proposing refuses a conflicting
 * draft and only an older draft is merged by it, and that a sync answers
 * `branch-busy` or saved-locally (about 25: an agent otherwise takes the one
 * answer for the other, and reports a merge that did not happen); 24,050 since
 * `drafts-and-change-requests` says that a new draft follows the default
 * branch, that a write's commit follows its save and which save can wait (about 95: an agent
 * otherwise takes a file the default branch changed for a stale read, and
 * looks for a commit that is not there yet); 23,950 since
 * `drafts-and-change-requests` says deleting a draft withdraws its change
 * request, and what the preview and the answer say of it (about 45: it is
 * the one way an agent takes a request back); 23,900 since
 * the guide says the agent carries a setup for the person (about 420:
 * `start-here` on building first and handing over a step as a link, `tools`
 * on testing a credential and adding a missing service, `tool-manuals` on a
 * two-value sign-in; a setup session of 30 Nov 2026 took seven rounds for
 * want of them); 23,450 since
 * `access-control` says which writes to an unreadable path get `read_file`'s
 * refusal (about 15); 23,425 since
 * `html-views` lists the refusal of a whole zip to a page's `uploadFile`
 * (about 70: what it carries in place of an `error.code`, and which entries
 * cause it); 23,350 since
 * `drafts-and-change-requests` says how an agent applies a request (about 75:
 * the rule it replaces said no agent tool does); 23,250 since
 * `tool-manuals` says how a tool sends a file as one part of a form (about
 * 120: a tool author has no other place to learn the declaration); 23,100
 * since `where-a-new-file-goes` opened with the rule to read an area's README
 * first (about 90: two sessions had restructured one folder against its
 * README); 23,000 since the `onboarding` section (about 1,200) was added;
 * 21,500 before.
 */
export const WHOLE_GUIDE_TOKEN_BUDGET = 24_500;

/** One task: the start section plus the sections it routes the task to. */
export const TASK_TOKEN_BUDGET = 6_000;
