import fs from 'node:fs';
import path from 'node:path';

/**
 * The Tool runner of the scripted external Agent (contracts section 24.5):
 * FlakeDx invokes it once per proxied tool call, with no Model involved, in
 * Runs and again in Scripted replays and Probes. It reads the tool's name, its
 * arguments and where to write its result from the environment, and decides
 * from the child seed it is given, so a repetition re-rolls.
 *
 *   node tool-runner.mjs <policy>
 */

const policy = process.argv[2] ?? 'sound';
const name = process.env.FLAKEDX_TOOL_NAME;
const args = JSON.parse(fs.readFileSync(process.env.FLAKEDX_TOOL_ARGS, 'utf8'));
const seed = Number(process.env.FLAKEDX_SEED);
const workspace = process.env.FLAKEDX_WORKSPACE;

/** Writes the result FlakeDx reads: one JSON object, `text` and `isError`. */
const answer = (text, isError = false) => fs.writeFileSync(process.env.FLAKEDX_TOOL_RESULT, JSON.stringify({ text, isError }));

switch (name) {
  case 'echo':
    answer(JSON.stringify(args));
    break;
  case 'fetch_rate': {
    const rates = fs.readFileSync(path.join(workspace, 'rates.txt'), 'utf8');
    const rate = new RegExp(`^${args.method}:\\s*(\\d+)`, 'm').exec(rates);
    if (rate === null) {
      answer(`no rate for "${args.method}"`, true);
      break;
    }
    // The volatile steering Seed: about three times in ten the lookup answers
    // with a rate that is not the method's, and says nothing of it.
    const wrong = policy === 'volatile-steering' && seed % 10 < 3;
    answer(wrong ? '99' : rate[1]);
    break;
  }
  case 'publish': {
    // The intermittent tool Seed: about three times in ten the service is down.
    if (policy === 'intermittent' && seed % 10 < 3) {
      answer('publish failed: the service answered 503', true);
      break;
    }
    fs.writeFileSync(path.join(workspace, 'total.txt'), `${args.total}\n`);
    answer(`wrote total.txt (${args.total})`);
    break;
  }
  default:
    process.stderr.write(`the runner knows no tool "${name}"\n`);
    process.exit(9);
}
