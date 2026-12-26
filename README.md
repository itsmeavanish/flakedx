# FlakeDx

**FlakeDx says whether a flaky AI agent task is the Model's doing or the Environment's, and shows the experiments that decide it.**

An agent passes a Task 7 times in 10 and fails 3. The record of any one run does not say why. It is hard because a flake is a difference between runs; because the Model acts on what the Environment says, so a tool's wrong answer looks like the Model's mistake; and because the obvious fix, asking a model to name the failing step, is an opinion that cannot be checked.

FlakeDx does not ask a model. It runs the Task k times through its own reference Agent, records everything on a Tape, and then asks the Environment directly, in experiments that cost **no model requests**. Every verdict carries its basis. A Model verdict names what varies, does not assign blame, and is printed with the chance that it is wrong.

![The HTML report of one offline Diagnosis](docs/report-screenshot.png)

_The HTML report of one offline Diagnosis of the seeded control Task `model-stochastic-a`, under its Policy Model (k = 6). No real Model was involved: the image shows the report, not a result._

## Quickstart

Node 25 only: `node --version` should start with `v25.`, and `npm ci` refuses another major. No key, and no network after `npm ci`.

```
git clone https://github.com/itsmeavanish/flakedx
cd flakedx
npm ci
node bin/flakedx.ts diagnose tasks/model-stochastic-a --out runs/first
```

The last command takes a few seconds when few Runs fail and up to about a
minute when many do. It prints one line per Run. The first line names the
Diagnosis directory, `runs/first/d-<id>`; the last line is its Attribution.

Expected: `attribution: model`. The Task is deterministic and its Policy Model decides differently on some Draw seeds, so about three Runs in ten fail. About one draw in 36 has no failure at all; the Diagnosis then says `not-flaky` and bounds the unseen failure rate. That is the honest answer for that draw. Run it again.

Open the report, replacing `<id>` with the twelve characters that follow `d-` in the first line it printed:

```
node bin/flakedx.ts show runs/first/d-<id>
```

It opens `report.html`, one file with no JavaScript, in the browser. `report.md` and `diagnosis.json` sit beside it.

For the whole offline path, three Diagnoses and the benchmark, in about three minutes: `bash demo/demo.sh` (Git Bash on Windows).

To check the code:

```
npm test
npm run typecheck
npm run lint
```

The suite takes about two minutes when the machine is otherwise idle, and needs
no network. Two of its tests run the command line at its default settings and
stop it after 60 s; on a machine busy with other work they can take longer than
that and fail.

## The method in six lines

1. **Reproduce.** Run the Task k times through FlakeDx's reference Agent, each in a fresh sandbox, recording every request, response, Action and Observation on a checksum-chained Tape.
2. **Re-verify.** Restore every Run's final workspace, passing and failing, and run the Verifier five more times. A verdict that changes means the Verifier is flaky.
3. **Re-execute.** Re-issue each failing Run's recorded Actions, twelve times, with the Environment live and no Model. Actions that now pass were not what failed.
4. **Probe.** Put each recorded question to the Environment again, and pool the answers with every answer already on the Tapes.
5. **Check for steering.** From the Tapes alone: did a failing Run get a different answer than passing Runs to the same question, and then take a different next Action?
6. **Decide** per failing Run, summarise for the Task, and write the evidence into one report.

Only the first line costs model requests. The Attribution is one of Environment (direct), Environment (indirect), Model, or mixed.

## Results

Every number is in [`docs/honest-numbers.md`](docs/honest-numbers.md).

| Setting | Task | Size | Result |
| --- | --- | --- | --- |
| Live, real Model: Groq `openai/gpt-oss-20b`, free tier. Agent profile a2 | `control-live-a` | 1 Diagnosis, k = 8 | 2 of 8 Runs passed. Attribution Model, 6 of 6 failing Runs; expected. 38 requests, 19,330 tokens, 232 s. |
| Live, Agent profile a2 | `flaky-verifier-a` | 1 Diagnosis, k = 8 | 5 of 8 Runs passed. Attribution Environment (direct), 3 of 3 failing Runs; expected. 16 requests, 4,472 tokens, 204 s. |
| Live, Agent profile a1 | `flaky-verifier-a` | 1 Diagnosis, k = 8 | 5 of 8 Runs passed. Attribution Environment (direct), 3 of 3 failing Runs; expected. 16 requests, 4,501 tokens, 91 s. |
| Offline: each Task's Policy Model | 4 seeded Tasks | 20 Diagnoses each, 80 in all | Attribution correct in 76 of 80 (95.00%; 95% Wilson 87.84% to 98.04%). All 4 misses read `not-flaky` on a draw in which every Run passed. |

### The honest numbers

- The live evidence is **three Diagnoses of two Tasks**. It shows the method working end to end on a real Model for two causes of flakiness, a flaky Verifier and a Model that decides differently from one Run to the next. It does not show accuracy.
- **The control is the first Task at more than one Step, and its failure is a slip the Task's own wording invites.** Seven of its eight Runs computed the right total, 93.84. Six of them replied with it instead of writing the file. The procedure says that, in each verdict.
- **The control's tuning measurement was a lucky draw.** Its setting passed 4 of 5 when measured and 2 of 8 when it counted. Both are on the record.
- The first live Diagnosis was recorded under Agent profile a1, which was later found to resend the provider's `reasoning` field. It stays in the repository labelled a1.
- The offline benchmark measures the procedure against Policy Models the project's author wrote. It is **a regression test at scale, not an accuracy on real Models.**
- Across three runs of the offline benchmark, 220 Diagnoses, none was given the wrong cause. In 12 of them every Run passed, where about 6 were expected. No dependence was found and none is ruled out.
- The procedure was reviewed from outside before submission, by a separate agent session given the code and the brief to find where it says more than it measured. Eighteen findings came back. Fifteen are fixed and three are open; the devlog says which, and why.
- The reference Agent itself caused a flake. With the history profile a1 sent, the provider refused 5 of 9 second-turn generations; without the `reasoning` field, 0 of 9.
- The HTML report has been checked by agents reading screenshots from two Chromium browsers. No human had looked at it when this was written.

## How this was built

This project was built with an AI coding agent: ZCode, running the GLM-5.4 model by Z.ai. The agent wrote most of the code, the tests and the documents, ticket by ticket, from a plan it produced with the author. Many tickets were implemented by separate agent sessions, each working in its own git worktree. The author directed the work, reviewed each pull request, ran the three checks and made the decisions. The full statement is in [`docs/ai-use-declaration.md`](docs/ai-use-declaration.md).

> **Author to confirm.** The paragraph above is the statement the author is to confirm or correct before submission.

The project's standard is that a claim is a measurement. A number is either in [`docs/honest-numbers.md`](docs/honest-numbers.md) or it is not said. What disappointed is kept: draws the procedure cannot read, a cost line that was not true, a test of the project's own that failed once and was not diagnosed, and the eighteen places an independent review found the procedure saying more than it measured.

### One trade-off

FlakeDx runs **its own reference Agent** instead of recording an existing harness such as Claude Code or Codex (ADR-0002).

Given up: the ability to diagnose anyone's real agent. Every report says which Agent profile it describes.

Bought: control of the loop between the Model and the Tools, which the experiments need. To hold the Model's decisions still while the Environment moves, FlakeDx must be the thing that issues the Actions. To hold the Environment still, it must be the thing that records the answers.

The cost is on the record. The reference Agent is part of the apparatus, so its own behaviour can be the flake: profile a1 resent the provider's `reasoning` field, and the provider then refused more than half of the Model's second-turn generations. An importer for transcripts recorded elsewhere is a possible later addition, not this version.

## Related work

- **Failure attribution by model judgement.** Who&When, TRAIL and AgentDebugX ask a model to read a record and name the failing step. FlakeDx's first decision record (ADR-0001) is to refuse that: every claim must be the measured result of an experiment.
- **Failure attribution by intervention.** Causal Agent Replay, ReplayRCA and CausalFlow change a step of the Run and execute forward again, and AgenTracer builds its training data that way. They are the nearest work to this one, and the difference is which side is held still: they vary the Agent's decisions and measure the Outcome, while FlakeDx holds the decisions exactly as recorded and moves the Environment under them.
- **Recording agent harnesses.** OrcaReplay already records third-party harnesses such as Claude Code, Codex CLI and opencode (ADR-0002), which is why FlakeDx does not compete on recording. agrepl records and replays an agent's network traffic, not a harness.
- **Flaky tests.** DeFlaker and iDFlakies detect and classify tests that pass or fail on the same code; FlakeDx borrows the phrase and the question.
- **Reliability across runs.** tau-bench introduces pass^k over repeated trials; "Towards a Science of AI Agent Reliability" measures consistency across runs; "How Consistent Are LLM Agents?" measures whether the same agent picks the same tools twice.

Every identifier was re-checked against arXiv, OpenReview and Crossref on 2026-12-26. The references are in [the written report](docs/report/report.md).

## Limitations

- Results describe FlakeDx's reference Agent and no other agent. The repository ships profile a2; two live Diagnoses are under it and one under a1.
- The live control is one Diagnosis, and its pass rate is 0.25: thin for a Model verdict at k = 8, where every Run failing about once in ten leaves a `systematic` Attribution. Its failure is also a slip the Task's own instruction invites. A better control is still wanted.
- "Model" means nothing in the Environment was shown to differ between passing and failing. It names what varies and does not assign blame. It includes anything behind the model API.
- Every Model verdict prints a Detection limit. Twelve failed replays bound the replay pass rate at about 22%, not at zero.
- Timing is untested until Paced replay exists. State outside the sandbox and the time of day are never tested.
- A steered Step is observed on the Tape, not tested. The Frozen world that would test it is a later tier.
- The procedure cannot call a flake it never sees. When every Run passes it says `not-flaky` and bounds the unseen failure rate.
- Tasks are small, at most five Steps. Live, there is one provider and one Model, the samples are small, and every rate carries its interval.

## Where to read more

| What | Where |
| --- | --- |
| The written report, with its threats to validity | [`docs/report/report.md`](docs/report/report.md), and `docs/report/report.pdf` (`npm run report:pdf` prints it again) |
| Every measured result, including the ones that disappoint | [`docs/honest-numbers.md`](docs/honest-numbers.md) |
| What broke and how it was found, as it happened | [`docs/devlog.md`](docs/devlog.md) |
| The raw artifacts every number is read from | [`docs/evidence/`](docs/evidence/) |
| The demo script, what to say while it runs, and the slides | [`demo/`](demo/) |
| A two-minute pitch, and the hard questions with answers | [`docs/pitch-and-questions.md`](docs/pitch-and-questions.md) |
| The AI-use declaration | [`docs/ai-use-declaration.md`](docs/ai-use-declaration.md) |
| The plan, the contracts and the tickets | [`.scratch/flakedx-v1/`](.scratch/flakedx-v1/) |
| The vocabulary every document uses | [`CONTEXT.md`](CONTEXT.md) |
