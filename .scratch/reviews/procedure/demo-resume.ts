// End to end, resume:
//   I. The Scripted-replay record is trusted over the replay Tapes the Diagnosis reads anyway.
//   J. A resume never looks at the Agent profile a Tape records. The Runs of part J are written
//      by the real a1 code, taken from this repository's own history (commit 1e49cd2, the last
//      commit before profile a2), and resumed by the code under review.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { JsonValue } from '../../../src/core/index.ts';
import { runDiagnose, type Diagnosis } from '../../../src/diagnose/index.ts';
import { diagnosisToMarkdown } from '../../../src/report/index.ts';
import { grep, services, show, taskDir } from './e2e.ts';

/** The last commit whose Agent wrote "a1" on every Tape (src/agent/profile.ts). */
const A1_COMMIT = '1e49cd2';
/** The repository root: these scripts live three directories down. */
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

interface TapeSays {
  profile: string;
  outcome: string | null;
  verifier: string | null;
}

/** What one Tape says about itself: its Agent profile, its outcome, and its Verifier's. */
function tapeSays(dir: string): TapeSays {
  const parse = (line: string): Record<string, JsonValue> => JSON.parse(line) as Record<string, JsonValue>;
  const events = fs.readFileSync(path.join(dir, 'events.jsonl'), 'utf8').split('\n').filter((one) => one !== '').map(parse);
  const started = events[0]!['data'] as Record<string, JsonValue>;
  const finished = events[events.length - 1]!['data'] as Record<string, JsonValue>;
  const verifier = events.find((one) => one['kind'] === 'verifier');
  return {
    profile: String(started['agentProfileVersion']),
    outcome: (finished['outcome'] as string | null) ?? null,
    verifier: verifier === undefined ? null : String((verifier['data'] as Record<string, JsonValue>)['outcome']),
  };
}

const sampleDirs = (dir: string): string[] =>
  fs
    .readdirSync(path.join(dir, 'samples'))
    .sort()
    .map((name) => path.join(dir, 'samples', name));

// ---- I --------------------------------------------------------------------------------------
{
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'fdx-review-'));
  const task = taskDir('stable-tool-model');
  const first = await runDiagnose({ taskDir: task, services: services(1), outDir: out, k: 10 });
  const dir = first.diagnosisDir;
  const recordFile = path.join(dir, 'experiments', 'replays.json');
  const record = JSON.parse(fs.readFileSync(recordFile, 'utf8')) as { parentSampleId: string; samples: { sampleId: string; outcome: string }[]; anyPass: boolean }[];
  const failing = first.diagnosis.runs.find((one) => one.outcome === 'fail');
  if (failing === undefined) throw new Error('no failing Run on this draw');
  const entry = record.find((one) => one.parentSampleId === failing.sampleId)!;
  const replayIndex = entry.samples.findIndex((one) => one.outcome === 'fail');
  const replayDir = path.join(dir, 'experiments', 'replays', failing.sampleId, String(replayIndex + 1));
  const before = tapeSays(replayDir);
  const verdictBefore = first.diagnosis.attribution?.perRun.find((one) => one.sampleId === failing.sampleId)?.verdict;
  // The record now says that replay passed. The Tape on disk is untouched and still says fail.
  entry.samples[replayIndex]!.outcome = 'pass';
  entry.anyPass = true;
  fs.writeFileSync(recordFile, JSON.stringify(record));
  const resumed = await runDiagnose({ taskDir: task, services: services(2), resumeDir: dir });
  const verdict = resumed.diagnosis.attribution?.perRun.find((one) => one.sampleId === failing.sampleId);
  show('I: the replay Tape on disk says', before);
  show('I: the record now says', `replay ${replayIndex + 1} of Run ${failing.sampleId}: pass`);
  show('I: the resumed Diagnosis says about that Run', { 'verdict before the edit': verdictBefore, 'verdict after': verdict?.verdict, basis: verdict?.basis });
  show('I: the resumed Markdown', grep(diagnosisToMarkdown(resumed.diagnosis), new RegExp(`^(- Run ${failing.sampleId}: )`)));
  fs.rmSync(out, { recursive: true, force: true });
}

// ---- J --------------------------------------------------------------------------------------
{
  // The a1 code, extracted from the repository's history into a scratch directory.
  const a1 = fs.mkdtempSync(path.join(os.tmpdir(), 'fdx-review-a1-'));
  // Every file of that commit, byte for byte, out of the repository's history.
  const files = execFileSync('git', ['ls-tree', '-r', '--name-only', A1_COMMIT, 'src', 'package.json'], { cwd: REPO, encoding: 'utf8' })
    .split('\n')
    .filter((one) => one !== '');
  for (const file of files) {
    const target = path.join(a1, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, execFileSync('git', ['show', `${A1_COMMIT}:${file}`], { cwd: REPO, maxBuffer: 64 * 1024 * 1024 }));
  }
  const a1Version = (JSON.parse(fs.readFileSync(path.join(a1, 'package.json'), 'utf8')) as { version: string }).version;
  const a1Profile = /AGENT_PROFILE_VERSION = '([a-z0-9]+)'/.exec(fs.readFileSync(path.join(a1, 'src', 'agent', 'profile.ts'), 'utf8'))?.[1];
  const a1Diagnose = (await import(pathToFileURL(path.join(a1, 'src', 'diagnose', 'index.ts')).href)) as {
    runDiagnose(options: Record<string, unknown>): Promise<{ diagnosisDir: string; diagnosis: Diagnosis }>;
  };
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'fdx-review-'));
  const task = taskDir('stable-tool-model');
  // Each Run costs four Model requests; the budget stops Stage 0 after three valid Runs.
  const stopped = await a1Diagnose.runDiagnose({ taskDir: task, services: services(1), outDir: out, k: 6, maxRequests: 12 });
  const dir = stopped.diagnosisDir;
  const record = JSON.parse(fs.readFileSync(path.join(dir, 'request.json'), 'utf8')) as { flakedxVersion: string };
  const before = sampleDirs(dir).map(tapeSays);
  let resumed: Diagnosis | null = null;
  let refused: string | null = null;
  try {
    resumed = (await runDiagnose({ taskDir: task, services: services(2), resumeDir: dir, maxRequests: null })).diagnosis;
  } catch (error) {
    refused = String(error);
  }
  show('J: the stopped Diagnosis, written by the a1 code', {
    'a1 code': `commit ${A1_COMMIT}: package version ${a1Version}, Agent profile ${a1Profile}`,
    'its request.json says': record,
    'valid Runs': stopped.diagnosis.stage0.passes + stopped.diagnosis.stage0.fails,
    reason: stopped.diagnosis.completeness.reason,
    'Agent profile on its Tapes': before.map((one) => one.profile),
  });
  show('J: the resume by the code under review', refused === null ? 'was not refused; it went on to the end' : `was refused: ${refused}`);
  if (resumed !== null) {
    show('J: after the resume', {
      'Agent profile on the Runs\' Tapes (by sample directory)': sampleDirs(dir).map(tapeSays).map((one) => `${one.profile} (${one.outcome})`),
      complete: resumed.completeness,
      attribution: resumed.attribution?.value,
      'the one Agent the report names': resumed.caveats.filter((one) => one.includes('reference Agent')),
      'any other word in diagnosis.json about which Agent a Run used': JSON.stringify(resumed).match(/[^"]*profile[^"]*/g)?.filter((one) => !one.includes('reference Agent')) ?? [],
    });
  }
  fs.rmSync(out, { recursive: true, force: true });
  fs.rmSync(a1, { recursive: true, force: true });
}
