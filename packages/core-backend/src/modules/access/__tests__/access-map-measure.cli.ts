/**
 * Command-line front end for {@link measureAccessMap}. Nothing imports this
 * file; it exists to be run, and is never part of the test run or of CI:
 *
 *   pnpm --filter @bevel-software/platform-core-backend measure:access-map
 *   pnpm --filter @bevel-software/platform-core-backend measure:access-map -- --files 40000 --json
 *
 * Without flags it measures at full size (`FULL_SIZE`: 20,000 files). Every
 * flag takes a whole number: `--seed`, `--files`, `--bulk`, `--access-files`,
 * `--own-entries`, `--unchanged-commits`, `--access-commits`, `--rounds`.
 * `--json` prints the whole report as JSON. Exit code 2 when the command
 * itself was wrong or git is missing, 1 when the measurement failed.
 */
import { branchModelFromEnv, configureBranchModel } from '@bevel-software/platform-shared';
import { FULL_SIZE, MeasureSetupError, formatReport, measureAccessMap, type MeasureOptions } from './access-map-measure.js';

const FLAGS: Record<string, keyof MeasureOptions> = {
  '--seed': 'seed',
  '--files': 'files',
  '--bulk': 'bulk',
  '--access-files': 'accessFiles',
  '--own-entries': 'ownEntries',
  '--unchanged-commits': 'unchangedCommits',
  '--access-commits': 'accessCommits',
  '--rounds': 'rounds',
};

function parse(argv: string[]): { options: MeasureOptions; json: boolean } {
  const options: Record<keyof MeasureOptions, number> = { ...FULL_SIZE };
  let json = false;
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i]!;
    if (flag === '--') continue;
    if (flag === '--json') {
      json = true;
      continue;
    }
    const key = Object.hasOwn(FLAGS, flag) ? FLAGS[flag] : undefined;
    const value = argv[i + 1];
    if (!key) throw new MeasureSetupError(`unknown flag ${flag}; the flags are --json and ${Object.keys(FLAGS).join(', ')}.`);
    if (value === undefined || !/^\d+$/.test(value)) throw new MeasureSetupError(`${flag} takes a whole number.`);
    // A value the run cannot honour (too large, no rounds) is refused by the generator's one check.
    options[key] = Number(value);
    i++;
  }
  return { options, json };
}

async function main(): Promise<void> {
  const { options, json } = parse(process.argv.slice(2));
  // The service reads the branch model; a measurement has one branch, `main`.
  process.env.DEFAULT_BRANCH ??= 'main';
  process.env.PROTECTED_BRANCHES ??= 'main';
  configureBranchModel(branchModelFromEnv());
  const report = await measureAccessMap(options);
  console.log(json ? JSON.stringify(report, null, 2) : formatReport(report));
}

main().catch((err: unknown) => {
  if (err instanceof MeasureSetupError) {
    console.error(`measure:access-map: ${err.message}`);
    process.exitCode = 2;
    return;
  }
  console.error(err);
  process.exitCode = 1;
});
