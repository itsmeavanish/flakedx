# 18 — The Volatile steering task

**What to build:** The first Task diagnosed as Environment (indirect). An opaque tool answers the same question with materially different content, the Policy Model acts on the answer, and FlakeDx shows both that the failing run got a different answer than passing runs and that it took a different next Action. This is the steered path proven end to end.

**Blocked by:** 13 — The control task, end to end

**Status:** done

- [x] The seeded Task `volatile-steering-a` loads cleanly: an opaque task tool whose answer is materially different on some draw seeds, and a Policy Model that applies the answer
- [x] The volatile call happens before any Action changes the workspace, so passing and failing Runs share its Request key
- [x] A failing Run's Actions produce a failing workspace on their own: no Scripted replay passes
- [x] A fixed-seed diagnosis yields Environment (indirect), with the volatile call as the Deciding step
- [x] The report shows the Answer split and the Reaction split beside the steered Step
- [x] The Task is included in the offline benchmark and in the devlog

## How each criterion was verified

Verified by running, not by reading. 487 tests pass (482 on `main`; this ticket adds five); `npm run typecheck` and `npm run lint` are clean, on Windows.

1. **The Task loads cleanly, and its two parts do what the class needs.**
   - `src/task/manifest.test.ts`, "the seeded Task volatile-steering-a loads cleanly": `loadTask` accepts it. `maxSteps` is 3 (ask, pin, answer); the workspace tools are `write_file` alone; there is no command; `taskTools` is `tools`; `expected` reads `{ attribution: environment-indirect, decidingStep: { tool: lookup_runtime, occurrence: 1 }, via: steered }`, the first Task to expect the `steered` route. The workspace template holds only the Verifier: nothing in it is executable.
   - `src/tools/task-tools.test.ts`: the opaque tool answers one question with exactly two contents. Both are successes; only `recommended` differs (`4.21.0` against `4.19.2`). The answer follows the draw seed (1 and 2 reach the registry's primary, 3 and 5 a stale replica), 322 of the first 1,000 draw seeds are stale (32%; exactly 30% over uniform seeds by construction), and the tool leaves every sandbox it answers in exactly as it found it.
   - `src/agent/policy.test.ts`: the Policy Model makes three Model calls (the registry asked, the version written, a final answer). Told `4.21.0` it writes `4.21.0`; told `4.19.2` it writes `4.19.2`. The Action is worked out from the Observation and not remembered: told `9.9.9` it writes `9.9.9`, and an answer with no version in it gets no write. On an error it does not ask again and pins nothing.
   - Checked by mutation: a policy that always pins `4.21.0`, and a tool that never answers stale, each fail both end-to-end tests and their own unit test.
2. **The volatile call comes first, so its Request key is shared.** In the fixed-seed Diagnosis below, all six Runs' `lookup_runtime` calls carry the same `preStateDigest`, their `postStateDigest` equals it (the call reads and writes nothing), and `experiments/probe.json` holds exactly one Request key with twelve recorded answers: six from Runs at Step 1, six from replays.
3. **No Scripted replay passes.** `diagnosis.replays` reads 0 of 3 passed for each failing Run. Each replay's Tape is read too: it re-issued `lookup_runtime` then `write_file` of `4.19.2`. In 3 of the 6 replays the registry's primary answered `4.21.0` the second time, and all 6 failed: no Model is consulted, so the recorded write stands.
4. **A fixed-seed diagnosis yields Environment (indirect), the volatile call as the Deciding step.** `src/diagnose/verdicts.test.ts`, on services seed 1 with k = 6:

   | Reading | Outcome |
   | --- | --- |
   | Stage 0 | pass, pass, pass, fail, pass, fail: 2 of 6 failed |
   | Stage 1a | the Verifier is stable; 0 of 6 verdicts moved over five re-checks each |
   | Stage 1b | 0 of 3 replays passed, twice |
   | Stage 2 | 1 Request key, semantic; 12 recorded and 3 live answers, each one of the two |
   | Attribution | Environment (indirect), 2 of 2 failing Runs |
   | Deciding step | kind `steered`, Step 1, `lookup_runtime` (call 1), for both failing Runs; they agree |

   Each verdict's basis is the three measured lines (the verdict reproduced, the replays, "material key lookup_runtime (call 1) at Step 1 steered: answer split and reaction split"). The evidence carries the failing Run's answer, every passing Run's answer to the same Request key, and what each Run did next. The test ends with `assertMatchesManifest`, `assertSection18Shape` and `assertReportPresents`. The whole cost is Stage 0's: 18 requests.
5. **The report shows both splits beside the steered Step.** The exact block is pinned for each failing Run: "An Answer split and a Reaction split both sit here", then `Answer split — the failing Run's answer` with the stale JSON, `Answer split — a passing Run's answer to the same Request key (…)` once per passing Run with the current JSON, then `Reaction split — what the failing Run did next` with the `write_file` of `4.19.2`, and `Reaction split — what passing Run … did next` once per passing Run with `4.21.0`. Counts confirm the stale answer is only ever on the failing Run's side. The report also says the failing Runs agree: `lookup_runtime (call 1)`.
6. **Offline benchmark and devlog.** `flakedx bench offline` does not exist on `main` yet (ticket 15). What "included" can mean now is true: the Task sits in the seeded directory `tasks/` with its `expected` Diagnosis, which is what the benchmark will discover and score; `docs/honest-numbers.md` has its row under "Offline, Policy Models"; and `docs/devlog.md` has the entry "ticket 18: the first Environment (indirect)".

The Task's other two readings are pinned by a second test, the way ticket 13 pinned the control's. Services seed 4, k = 6: six pass, `not-flaky`, Stage 0 alone. Services seed 2, k = 2: both Runs are answered by the stale replica and fail, and the Attribution is `systematic` with both verdicts Model. The Probe still classifies the key semantic, with both answers in its pool, but an Answer split and a Reaction split are each a comparison against a passing Run and there is none; each Model verdict carries `Step 1: volatile key lookup_runtime (call 1) is semantic, but was not shown to steer: no comparison (no passing Run asked the same Request key)` and a Detection limit over 14 trials (3 replays, 3 live probes, 8 recorded answers).

## The seeds the tests rely on

- **The registry's draw:** `ctx.rng.int(10) < 3` is a stale answer, from the rng the Sample forks under the tool's own name, `createRng(drawSeed).fork('lookup_runtime')`. Draw seeds 1 and 2 answer `4.21.0`; 3 and 5 answer `4.19.2`.
- **Services seed 1**, for a fresh Diagnosis (which draws its id first, then each Sample's id and draw seed): with k = 6 the draw seeds are 1808276861, 1853241372, 2087512065, 1498449034, 2161032076, 1405669093, giving pass, pass, pass, fail, pass, fail. The replay-seed pool then has the six replays' lookups answered stale, current, stale, current, current, current.
- **Services seed 4**, k = 6: six passes. **Services seed 2**, k = 2: two fails; its replays' lookups draw stale, stale, stale, current, stale, current.
- The rule (`int(10) < 3`, the sibling Tasks' own way of drawing three in ten) and the tool's name were fixed before any seed was looked at, and seed 1 with k = 6 is the seed and the k the siblings' tests already use. Nothing was tuned to make it land.

## As built

`tasks/volatile-steering-a/` is committed:

- `flakedx.task.json`: id `volatile-steering-a`, `maxSteps` 3, workspace tools `write_file` alone, no command, `taskTools ./tools`, Verifier `node verify.mjs`, `drawSeed` 20261227, `expected { attribution: environment-indirect, decidingStep { tool: lookup_runtime, occurrence: 1 }, via: steered }`, `policy ./policy.mts`. The instruction says to call the tool exactly once and not again, which is the shape spec section K asks a Task to have for the live pass.
- `tools/lookup_runtime.mts`: the opaque tool, a task tool. It stands for a package registry that a stale replica sometimes answers: well-formed JSON, a success, only `recommended` different. It writes nothing.
- `policy.mts`: asks the registry once, then writes the version it was told to `runtime.txt`. No draw of its own.
- `workspace/verify.mjs`: deterministic; requires `runtime.txt` to hold exactly `4.21.0`.

The end-to-end tests live in `src/diagnose/verdicts.test.ts` beside the other seeded Tasks', closed by the same three shared checks.

## Deviations

1. **The opaque tool is a task tool, not a named command.** The ticket says "an opaque task tool" and this is the first seeded Task to carry one: every earlier Task's opaque tool was a child process. Its randomness comes from the rng the Sample forks under the tool's name, as contracts section 8 provides, and it is the only source of variance in the Task. A consequence for whoever writes the next instance: the tool's name is part of the Task's behaviour, because the stream is forked under it.
2. **One wording changed in production code**, test-first, and it changes no decision. `src/report/markdown.ts`: the steered Deciding step printed its evidence unlabelled. Each half now carries the split's name ("Answer split — …", "Reaction split — …"). The first real steered report is where it showed. The Diagnosis JSON is unchanged.
3. **One fixed-seed reading does not match the Task's expectation, and is kept.** With no passing Run there is nothing to compare a failing Run against, so the Attribution is `systematic` and each verdict Model, with the volatile key named in each caveat as not shown to steer. That is the procedure's table followed exactly. It was not bent to make the Task look right; the reading is pinned by a test and recorded in `docs/honest-numbers.md`. At the Task's 30% stale rate the draw has probability 0.3^k: 9 in 100 at k = 2, 6 in a million at the default k = 10.
4. **The offline benchmark has no command yet** (ticket 15 is open). Inclusion is recorded as the Task's place in `tasks/` with its `expected` Diagnosis, plus its row in `docs/honest-numbers.md`.
5. **No CLI test for this Task.** The CLI was run once by hand at the default ask (k = 10, 12 replays, 20 live probes), on the system rng: 7 of 10 passed, 3 of 3 failing Runs steered, 0 of 12 replays each, 30 requests. One draw, not a fixed seed, so it is in the devlog and not in a test.
6. **One commit landed with two lint errors** (`no-regex-spaces`, in the new end-to-end test): the test was committed after `npm test` and `npm run typecheck` but without `npm run lint` over it. The full lint before the push found them; the next commit fixes them. Nothing was pushed in between.
7. **`origin/main` was merged into the branch** before the PR, at the orchestrator's request (profile `a2`, the refused-generation fix). No conflicts; the three commands were run again after it.

## Contract additions

Recorded here, where tickets 09 to 13 recorded theirs, for section 23.

1. **Markdown, a steered Deciding step (section 21).** Each half is named: `Answer split — the failing Run's answer`, `Answer split — a passing Run's answer to the same Request key (<sampleId>)` once per passing Run in the Answer split, then `Reaction split — what the failing Run did next` and `Reaction split — what passing Run <sampleId> did next` once per passing Run that asked the key.
2. **No module interface changed.** `expected.via: "steered"` has existed since ticket 09 and is first exercised by a Task here.

## What this does not show

- The steered Step is observed on the Tape, not tested: the Frozen world is a later tier, and the report carries no caveat saying so, because the spec asks for caveats beside Model verdicts only.
- The Policy Model never doubts a version and never asks twice, because it was written that way. A real Model might do either. Nothing here is a result about real Models.
- The steered section of the Markdown report lists every passing Run once in each split. At k = 10 with 3 failing Runs that is 7 answers and 7 next Actions per failing Run: complete, and long.
