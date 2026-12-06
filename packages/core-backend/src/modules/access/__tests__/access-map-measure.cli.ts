/**
 * Command-line entry for {@link runMeasureCli}. Nothing imports this file;
 * it exists to be run, and is never part of the test run or of CI (the
 * suite runs `runMeasureCli` itself):
 *
 *   pnpm --filter @bevel-software/platform-core-backend measure:access-map
 *   pnpm --filter @bevel-software/platform-core-backend measure:access-map -- --files 40000 --json
 *
 * Without flags it measures at full size (`FULL_SIZE`: 20,000 files). Every
 * flag takes a whole number: `--seed`, `--files`, `--bulk`, `--access-files`,
 * `--own-entries`, `--unchanged-commits`, `--access-commits`, `--rounds`.
 * `--json` prints the whole report as JSON. Exit code 2 when the command
 * itself was wrong or git is missing, 1 when the measurement failed. It sets
 * up no branch model: the measurement needs none, and reports the same with or
 * without one.
 */
import { runMeasureCli } from './access-map-measure.js';

void runMeasureCli(process.argv.slice(2), { out: console.log, err: console.error }).then((code) => {
  process.exitCode = code;
});
