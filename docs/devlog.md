# FlakeDx devlog

## 2026-12-24 — ticket 06: the Groq day-one experiment

`npm run smoke:groq` ran twice against the real Groq free tier (two of the
three requests the day allowed; the third stays unspent). Both runs made
exactly one non-streaming request with one tool declared, on
`openai/gpt-oss-20b`, and both returned a usable decision:

- run 1: `text: "ok"`, usage 135 input + 23 output, `stopReason: end`
- run 2: `text: "ok"`, usage 135 input + 17 output, `stopReason: end`

The body shape is accepted as built: `max_tokens: 1024`,
`reasoning_effort: "low"`, `tools` with `tool_choice: "auto"`, no
`temperature`, nothing streamed. The preset's wire format needs no change.

What a real response's headers actually show:

```
x-ratelimit-limit-requests: 100
x-ratelimit-limit-tokens: 8000
x-ratelimit-remaining-requests: 99   (then 98)
x-ratelimit-remaining-tokens: 7634   (then 7664)
x-ratelimit-reset-requests: 14m24s  (then 28m48s)
x-ratelimit-reset-tokens: 2.745s    (then 2.52s)
```

Reading them:

- **rpd 100 confirmed.** `limit-requests` is 100, `remaining-requests`
  decremented once per request and matches the local ledger exactly, and
  `reset-requests` counts down in minutes — a daily window, not a per-minute
  one.
- **tpm 8000 confirmed.** `limit-tokens` is 8000 and `reset-tokens` counts
  down in seconds — the per-minute token window.
- **rpm 10 not visible.** No per-minute request header exists on a success;
  the only request limit the headers name is the daily 100. Whether a hidden
  per-minute request cap exists is unknowable until a 429 is provoked, which
  is not worth an allowance to do. The preset keeps rpm 10 as the documented,
  conservative value: the limiter's capacity-one bucket paces one request per
  6 s, which cannot breach any per-minute cap, hidden or not. If a future
  live run shows a 429 naming an RPM limit, correct the preset then.
- The headers Groq sends (`x-ratelimit-reset-requests: 14m24s` style) are not
  parsed by the client: a 429's `retry-after` header and its body's "try again
  in Ns" are the waits the taxonomy reads, and the headers' own reset format
  is only evidence.

One apparatus bug found by the smoke itself: calling `process.exit(0)` on
Windows races libuv's closing of the keep-alive socket and can trip
`Assertion failed: !(handle->flags & UV_HANDLE_CLOSING)` *after* everything
succeeded, turning a passing smoke into exit 127. The script now ends by
draining the event loop with `process.exitCode` instead. Recorded here
because the same trap waits for any future script that exits with a socket
recently closed.

## 2026-12-25 — the first live `diagnose`, and the bug it found

After ticket 07 merged, `flakedx diagnose examples/hello-live --k 1` ran the
whole chain live for the first time (CLI → Groq → agent → tape → report).
Three Samples in a row came back **Void, reason `unparseable-body`**, and the
three-consecutive-Voids guard aborted the Diagnosis exactly as the taxonomy
says.

The tape showed a well-formed request (messages, tool schemas). One probe
request reproduced the response: Groq's gpt-oss models answer a tool call
with **no `content` key at all** — OpenAI always sends `content: null` —
plus a `reasoning` field. The parser required `content` to be a string or
null and voided on `undefined`.

Fix, test-first: the observed body is now a fixture in the parser tests
(content omitted, `reasoning` present, real usage figures), and a missing
`content` reads as null (`text: content ?? null` keeps the port's
`string | null`). Suite 371.

What the incident is worth: the local-server tests in ticket 06 could not
have found this, because we authored every stub body ourselves and wrote
`content: null` out of OpenAI habit. The provider differs from the habit in
exactly one omitted key. Four live requests (three voids + one probe) bought
the whole class of provider-shape bugs: the fixture now pins the real shape.

Cost so far today: 5 of 100 requests (3 voided runs, 1 probe, and the rerun
below).

The rerun, after the fix: **the first live Run passed.** k=1, 2 requests,
740 tokens, 6.8 s — gpt-oss-20b called `write_file`, the verifier confirmed
`note.txt`, exit 0. Total spent today: 6 of 100.

## 2026-12-25 — the first live Diagnosis

With tickets 01 to 13 merged, `flakedx diagnose tasks/flaky-verifier-a --k 8
--provider groq` ran the whole method against a real Model: gpt-oss-20b did
the task eight times, and every experiment after that cost no model requests.

| Stage | Result |
| --- | --- |
| 0, Reproduce | 5 of 8 Runs passed, 3 failed |
| 1a, Re-verify | the Verifier is flaky: 6 of 8 verdicts did not reproduce over five re-checks each |
| 1b, Re-execute | all 3 failing Runs' recorded Actions passed when re-issued (10 of 12 replays each) |
| 2, Probe | no opaque tool in this Task, so nothing to probe |
| Attribution | Environment (direct), 3 of 3 failing Runs, by the Verifier |

Cost: 16 requests, 4,501 tokens, 91 s. The Diagnosis is committed as
evidence under `docs/evidence/`.

Two things in it are worth more than the headline. First, the three failing
Runs were not the only unstable ones: three *passing* Runs were unstable too.
A Verifier that randomly rejects correct work makes passing a matter of luck,
and re-checking only the failing Runs would have missed that. Second, the
per-Run count: the re-issued Actions passed 10 of 12 times, so the Workspace
was right about 83% of the time and wrong about 17%, against a Verifier
seeded to fail about 30% of the time. Small samples; the intervals in the
report say so.

The diagnosis directory was copied to `docs/evidence/` after a scan found no
key material in it (0 matches for the key's prefix).

## 2026-12-25 — the model-account cutoff, and an empty `node_modules`

Ticket 12's implementing agent stopped on a model-account limit after its
thirteenth commit and before its report. Resuming it found `node_modules`
empty: five test files failed on `Cannot find package 'fast-check'`, and
typecheck and lint printed Windows' "not recognized as a command". None of
that was a code fault. After `npm ci`, 469 tests passed.

Lesson recorded for the next cutoff: an empty `node_modules` looks like a
broken build. Check it before reading a single test failure.


## 2026-12-25 — a tool name grew a channel marker

Tuning the live control Task (a pricing task with traps, meant to sit at the
edge of what gpt-oss-20b can do) stopped the Diagnosis on its second request.
Groq answered 400:

```
{"error":{"message":"Tool call validation failed: tool call validation failed: attempted to call tool 'read_file<|channel|>commentary' which was not in request.tools","type":"invalid_request_error","code":"tool_use_failed","failed_generation":"{\"name\": \"read_file<|channel|>commentary\", \"arguments\": {\"path\":\"cart.txt\"}}"}}
```

The Tape shows what led to it. The first request was fine: the Model called
`read_file` on `rules.txt` and got the file. On the second request, with one
tool call and its Observation in the history, the Model generated a tool name
with a harmony channel marker inside it: `read_file<|channel|>commentary`. The
provider refused the generation instead of returning it.

FlakeDx filed it as an apparatus failure: "the provider refused a request this
apparatus built". That was wrong, and wrong in the direction that hides
things. The request was well formed and was processed; what failed validation
was what the Model generated. An agent on this stack really does fail this
way, so the honest filing is the one the error table already has for content
that is not a usable decision: a Malformed decision, returned to the Model,
the Step counting. Contracts section 12 said "HTTP 400 → apparatus, abort",
and this response sat between that row and the malformed-decision row. The
table had assumed a 400 means our request was bad. It does not always.

Fix, test-first (ticket 24): the exact body is a fixture; a 400 with
`code: tool_use_failed` and a readable `failed_generation` now parses to a
decision with no Action and `malformed.reason` `provider-rejected`, carrying
the provider's message and the generation it refused. The provider reports no
usage for it. The body is kept as text on the Tape, so it is never resent as
if it were an assistant message. The Model hears the reason as a user message
and continues. Any other 400, or one whose generation cannot be read, is
still an apparatus failure. Suite 480.

What this does not yet say: how often it happens. One occurrence in 24 live
requests so far is not a rate. If it is intermittent, it is a real cause of
flakiness on this Model and serving stack, and the live Runs will show it as
Runs that lose a Step. If a Run fails because of it, the Attribution will
name the Model, which is right about what varies and says nothing about
blame between the model's weights and the provider's decoding of its output.
A follow-up request that carries an empty assistant turn has not been sent
live yet; the next live Run is its first test.

Cost of the finding: 2 requests (both spent on a Diagnosis that recorded no
valid Run).

## 2026-12-25 — the flake was ours

The control candidate did its job of being easy: `control-live-a`, a pricing
task with four traps, passed **6 of 6** under profile a1 (k = 6, Stage 0 only;
33 requests, 17,141 tokens, 220 s). Too easy to be a control.

It did show something else. Three of the six Runs had a generation refused by
the provider on their **second** turn, and all three recovered and passed.
With the aborted Diagnosis from the afternoon that makes 4 refusals in 7
second-turn requests — and none in 27 requests at any other turn.

A refusal rate that depends on which turn it is is not noise. Before building
the control on it, I asked whether our own request causes it. The reference
Agent resends the provider's assistant message whole, its `reasoning` field
included. So `scripts/turn2-rejection.ts` sends one canned second-turn request
over and over — one request per trial, the Model sampled afresh each time —
alternating between two shapes of the history:

| Arm | History sent | Refused by the provider |
| --- | --- | --- |
| A | as profile a1 sent it: `reasoning` included | **5 of 9** = 0.56 (95% Wilson 0.27 to 0.81) |
| B | the same request, without `reasoning` | **0 of 9** = 0.00 (95% Wilson 0.00 to 0.30) |

The arms alternated in time, so a deploy or another backend at the provider
would have fallen on both alike. Under the null, all five refusals landing in
arm A has probability 1/68. The run stopped at 19 requests on a per-minute
429 (the limiter in a new process does not know what the previous process
sent in the last minute). Output: `docs/evidence/turn2-rejection-2026-12-25.txt`.

**Resending the `reasoning` field is what provokes the refused generation.**
It is the Model's scratchpad for the turn it was made in. A history that
carries it is one the Model was not trained to continue, and on this stack it
answers by mangling the tool name.

Decision: **profile a2** (ticket 25). The reasoning is kept on the Tape and
never resent. The profile's own rule made the version bump unavoidable — "a
change to anything here is a new version" — and it is the right outcome: the
first live Diagnosis under `docs/evidence/` says `a1` on its Tapes and stays
exactly as recorded.

What this nearly was: without the experiment, the live control would have
been a Task made flaky by FlakeDx's own Agent and reported as the Model's
doing. That is the error this project exists to prevent, about to be made by
the project. Two things caught it. The refusal clustering on one turn was
visible only because the Tape keeps every Step. And "Model names what varies,
not blame" was written into the method before any of this happened; here
what varied was on our side of the line.

What is not known. Why the second turn and never a later one: under a1 the
later turns carried the same field and were refused 0 times in 21. Whether
other providers' reasoning fields behave this way (none tested). Nine trials
per arm is a small sample: the intervals above are wide, and they say the
arms differ, not by how much.

Cost of the thread: 54 requests of the day's 74 used so far.

## 2026-12-25 — a2 holds, and the control finds its own flake

The second candidate for the live control ran under profile a2: k = 5, Stage
0 only, 24 requests. Two things came back.

**a2 holds in the real loop.** Not one generation was refused in 24 requests,
the second turns included. Under a1 the second turn had been refused more than
half the time.

**The candidate is flaky on its own.** The first one passed 6 of 6, so the
rules got harder: prices are per pack with a partial pack billed whole, one
cart line is a note, one is backordered, and the discount threshold is
crossed. This one passed **4 of 5**.

The Tape says what the one failure was, and it was not arithmetic. All five
Runs worked out 93.84, packs and skips and discount alike. The failing Run
read the three files, computed the right total, and then **replied with it as
text** instead of writing `total.txt`. A Model-side decision in a deterministic
Environment: the control this Task was meant to be.

What it does not show: the rate. One in five is a small number (the interval
on the failure rate runs from 0.04 to 0.62), and at one in five a Diagnosis at
k = 8 sees no failure about once in six. So the k = 8 Diagnosis that gets
committed will not be recorded on this candidate alone: a harder setting —
shipping per pack, and a second file the Task requires — is measured first,
and whichever setting sits nearer the middle is the one recorded. The tuning
is the difficulty knob ticket 16 asks for; each setting is kept in the
history.

The day closed at 98 of 100 requests.

## 2026-12-25 — ticket 18: the first Environment (indirect)

`tasks/volatile-steering-a` is the fourth seeded Task and the first whose
correct answer is Environment (indirect). Its opaque tool is a task tool,
`tools/lookup_runtime.mts`, standing in for a package registry. On three draw
seeds in ten a stale replica answers with the previous release. Both answers
are successes (well-formed JSON, no error) and neither says which it is; only
`recommended` differs, `4.21.0` against `4.19.2`. The Policy Model has no draw
of its own: it asks once and writes the version it was told to `runtime.txt`.
The Verifier is deterministic and wants `4.21.0`.

At services seed 1, k = 6, with the replay and Probe counts shrunk to 3 as the
spec lets a test do:

| Stage | Result |
| --- | --- |
| 0, Reproduce | 4 of 6 Runs passed, 2 failed |
| 1a, Re-verify | the Verifier is stable: 0 of 6 verdicts moved |
| 1b, Re-execute | 0 of 3 replays passed, for each failing Run |
| 2, Probe | 1 Request key, semantic |
| Attribution | Environment (indirect), 2 of 2 failing Runs |
| Deciding step | Step 1, `lookup_runtime` (call 1), steered; both Runs agree |

Cost: 18 requests, all Stage 0's. The Deciding step carries both splits. The
Answer split: the failing Run was told `4.19.2`, every passing Run `4.21.0`.
The Reaction split: the failing Run then wrote `4.19.2`, every passing Run
`4.21.0`.

Four things in it are worth more than the headline.

**The failure looks like the Model's mistake.** On a failing workspace the
Verifier says `expected 4.21.0, found "4.19.2"`. Read the final workspace
alone and the Model pinned the wrong version. Read the Tape and the Model did
the right thing with the answer it got. That is the whole class, and it is why
the verdict asks for both splits: the Answer split shows the Environment spoke
differently, and only the Reaction split shows that the Model's Action went
with it.

**No replay can pass, and a replay's Tape says why.** A Scripted replay
re-issues the recorded Actions with no Model. It asked the registry again, and
in 3 of the 6 replays the primary answered `4.21.0`. The next Action was still
the recorded write of `4.19.2`, and all 6 failed: a right answer that arrives
after the Model has acted cannot undo the Action it caused. That is what
separates this class from the Intermittent tool, whose failing Actions pass
when re-issued (on this same services seed and k: 3 of 3 replays for one
failing Run, 2 of 3 for the other). There the Actions were enough and the
answer was not. Here the answer got into the Actions.

**The report did not name its own evidence.** The steered Deciding step said
"An Answer split and a Reaction split both sit here" and then printed the
answers and the next Actions with no word saying which was which. This Task
produced the first real steered report, and that is where it showed. Each
half now carries the split's name. Words only: the same evidence in the same
order, the Diagnosis JSON unchanged.

**When every Run gets the stale answer, FlakeDx says systematic.** Services
seed 2, k = 2: both Runs were answered by the replica, both failed. The Probe
still classified the key semantic, with both answers in its pool (two of the
six replays were answered by the primary, and failed all the same). But an
Answer split and a Reaction split are each a comparison against a passing
Run, and there was none. Each verdict is Model, with the caveat `Step 1:
volatile key lookup_runtime (call 1) is semantic, but was not shown to steer:
no comparison (no passing Run asked the same Request key)`. The procedure
followed its table exactly and I did not bend it: claiming steering with
nothing to compare against is the kind of claim ADR-0001 refuses. At a 30%
stale rate this draw has probability 0.3^k: 9 in 100 at k = 2, 7 in 10,000
at k = 6, 6 in a million at the default k = 10. Both it and the all-pass
reading are pinned by a test, so the limit is on the record and not in a
footnote.

What is not shown:

- The steered Step is observed on the Tape, not tested. The Frozen world that
  would test it is a later tier, and the report carries no caveat saying so:
  the spec asks for caveats beside Model verdicts, and this is none.
- The Policy Model never doubts a version and never asks twice, because it was
  written that way. A real Model might do either. Nothing here is a result
  about real Models.
- Through the CLI at the default ask (k = 10, 12 replays, 20 live probes), on
  the system rng, so one draw and not a fixed seed: 7 of 10 passed, 3 of 3
  failing Runs steered, 0 of 12 replays each, 30 requests.
- The steered section of the Markdown report lists every passing Run once in
  each split. At k = 10 that was 7 answers and 7 next Actions for each of 3
  failing Runs. Complete, and long.

One thing for whoever writes the next instance: a task tool's randomness is a
stream forked under the tool's own name, so the name is part of the Task's
behaviour. Rename `lookup_runtime` and other draw seeds go stale; every pinned
outcome here would move.

## 2026-12-25 — a Model verdict says what the Model did

The one failure of the day's last measurement was the interesting kind: the
Model had worked out 93.84, all five Runs had, and this one **said it**
instead of writing the file. A Model verdict, said plainly, would have read
"Model, no Deciding step found" — true, and useless to anyone who did not
open the Tape.

An Environment verdict names its Deciding step. A Model verdict now names the
earliest Step at which the failing Run differs from every passing Run that
reached it, and what each side did there:

- a reply where every passing Run acted
- a different Action
- a decision that could not be executed
- the Step limit, where every passing Run went on

For today's Run the report will say: at Step 4 this Run replied with no tool
call — "The order total is **93.84**." — where every passing Run that reached
it wrote `total.txt`. The Run's own words and the passing Runs' tool calls
are both the Model's text, so they sit in a fence.

It describes and does not decide. The sentence beside it says so: the earliest
difference is read from the Tapes; it is a difference, not a demonstrated
cause. Steps compare by position, the way a Run's own replays do.

Two things the tests caught while building it. A decision can talk and act at
once, so "a Step's text" is kept only where the Step made no tool call — the
contract wording was wrong before the code was. And a spread leaked a helper
field into a pinned shape; the shapes are pinned so that it would.

## 2026-12-25 — the evidence scanner, and a flaky test of our own

Before evidence is committed it has to be shown free of secrets, and until
now that was a grep typed by hand. `scripts/scan-evidence.ts` replaces it. It
searches for the real key's value (read from the environment, never printed),
for any token shaped like a provider key, and for account identifiers — a
Groq 429 names the organisation, and a body copied verbatim carries it. A
finding names the file, the line and what matched, never the value. On the
156 files committed under `docs/evidence/` it finds nothing, with the real
key searched for.

The pure part is tested with planted material; the script itself was checked
the same way, on a scratch directory with a key-shaped token and an
organisation id in it.

And one for the record. In one full run of the suite on this machine — with
three agents each running a suite in another worktree at the same time — one
test failed that had passed on every run before: "a generation the provider
refuses reaches the loop as the Model's own malformed decision". It passed
three times alone and in two further full runs. I did not capture which
assertion failed, so I cannot say what it was: the likeliest cause is a real
timer in a test that races a local socket under load. It is written down
because a project about flaky tests should not shrug at one of its own, and
because "it passed when I ran it again" is exactly the evidence this project
exists to refuse.

## 2026-12-25 — ticket 27: the cost counts every Sample, and a steered verdict says what it did not test

Ticket 18 left two things in its report that were not quite true, and wrote
both down. This ticket fixes them. No verdict, Attribution or Deciding step
moved on any seeded Task.

**The cost said "all Samples" and counted the Runs.** A Diagnosis's `cost` and
`tapes` were built from Stage 0's directory alone. Through the CLI at the
default ask, on `main`, one Diagnosis of `volatile-steering-a` (k = 10, one
failing Run) printed:

```
- duration: 10.7 s across all Samples
```

with 10 Tapes in its list. The directory held 22: the ten Runs and the one
failing Run's twelve Scripted replays, 19.2 s of Tape in all. The fifty
Verifier re-checks of stage 1a and the twenty live probes of stage 2 were on
no Tape at all. I resumed that same directory on this branch. Same ten Runs,
same twelve replays (stage 1b's record was reused), the same verdict:

```
- duration: 24953 ms across all Samples: stage 0's 10 Runs (10735 ms), stage 1a's 50 Verifier re-checks (5698 ms), stage 1b's 12 Scripted replays (8442 ms), stage 2's 20 live probes (78 ms)
```

22 Tapes listed. I added the parts up from the files by hand, with none of
the product's code: 19177 ms on the Tapes, 5698 in `reverify.json`, 78 in
`probe.json`, 24953 in all. A fresh run at the default ask (k = 10, four
failing Runs, all four steered, 58 Tapes) printed `12159 ms` over 1427, 4757,
5917 and 58.

Four things in it are worth more than the headline.

**Two stages leave no Tape, by an earlier decision.** Ticket 09 chose the
experiment record over a Tape for each re-check, and ticket 11 followed for
each live repetition, so nothing on the disk said how long they took. They now
record it: a Run's `reverify.json` entry sums its five re-checks, each from
its restore to its Verifier's exit, and a key's `probe.json` entry sums its
live repetitions, on the injected clock as a Tape measures a Sample. A record
written before the field carries none. It is not trusted on resume and the
stage runs again, as for any record that does not match; that is what the
resume above did with stages 1a and 2, at no request.

**What cannot be counted is said, not rounded in.** A stage writes its record
once, at its end, so a stage that began and died leaves its executions on no
record. A Sample a crash left unfinished has requests charged and no recorded
time. Neither is in the number now, and `cost.uncounted` names each in a
sentence the report prints under the cost; while it is not empty, the line
reads "across the Samples that are recorded" and never "all Samples". Tested
through the orchestrator by making stage 2 die on a resume.

**The first version of the line did not add up.** In seconds to one decimal
the resumed Diagnosis printed `25.0 s` over parts of 10.7, 5.7, 8.4 and 0.1.
Each was a correct rounding; together they made 24.9. The line is in whole
milliseconds now, as the JSON is, and the end-to-end test asserts that the
parts sum to the whole as printed.

**The duration is the time inside Samples, not the wall time.** The first run
above took 58 s by the clock on the wall for 19 s of Tape; resumed, its two
Tape-less stages took 7 s. I did not find where the rest went, and the line
does not claim it.

**A steered verdict carried no caveat.** Every Model verdict says what it does
not rule out. An Environment (indirect) verdict said nothing, though its whole
claim is read off the Tape: a failing Run got a different answer and took a
different next Action. The spec asks for caveats beside Model verdicts, and
that is what was built. The claim is still a correlation across two Runs with
different draw seeds, and nothing made the Model decide again on the same
answers. Every Environment (indirect) verdict now carries this, beside the
verdict and in the Diagnosis's own list:

> The steered Step is observed on the Tape, not tested: the Answer split and
> the Reaction split show a different answer and a different next Action
> together, not that the answer is what changed the Action. A Frozen world,
> where the Model decides afresh and the Environment answers from the
> Cassette, is the experiment that would test it, and it does not exist in
> this version.

It carries no Detection limit: that stays a Model verdict's.

What is not shown:

- The caveat is the same sentence beside every steered Run. It names the
  limit of the verdict's kind, not of one Run; a Model verdict's caveats are
  still its own, key by key.
- The version stayed `0.1.0`, as it did when tickets 10 to 12 changed the
  Diagnosis shape. Contracts section 17 reserves a minor bump for a change a
  Diagnosis shape depends on, and this is one. I left the number for the
  orchestrator to decide: bumping it refuses every existing Diagnosis a
  resume.
- The Diagnosis under `docs/evidence/` was recorded by the earlier shape and
  stays as recorded, like the `a1` Tapes.
- Nothing here is a result about real Models.

## 2026-12-25 — ticket 15: eighty Diagnoses, and what they do not say

`flakedx bench offline` walks `tasks/`, runs every seeded Task N times against
its Policy Model on draw seeds of its own, and writes one result file per
Task. `flakedx bench report` reads those files and nothing else. At the
default ask — k = 10, 12 Scripted replays, 20 and 5 Probe repetitions — N = 20
per Task is 80 Diagnoses in 17 minutes, with no network.

| Task | Expected | Correct of 20 |
| --- | --- | --- |
| `flaky-verifier-a` | Environment (direct) | 18 |
| `intermittent-tool-a` | Environment (direct) | 19 |
| `model-stochastic-a` | Model | 19 |
| `volatile-steering-a` | Environment (indirect) | 20 |
| all | | 76 of 80 (95.00%; 95% Wilson 87.84% to 98.04%) |

Where both the Task and the Diagnosis name a Deciding step, they agreed in 39
of 39.

Every replicate off the diagonal is the same reading. Ten Runs, ten passes,
Stage 0 the last stage: the Diagnosis says not flaky, with the unseen failure
rate at most 0.2589. The Task was seeded to fail about three Runs in ten; ten
passes in a row is not a misattribution, it is a draw. At the 27.6% Stage 0
failure rate the benchmark drew, it has probability 3.9%, so about three of
eighty replicates were expected and four came. A Task that is flaky three
times in ten looks healthy four times in a hundred at k = 10. No procedure can
call a flake it never sees, and the score is a floor for that reason alone.

No replicate was given the wrong cause: nothing expected of the Environment
was called the Model's, or the reverse. With eighty replicates that leaves
such a misreading's rate anywhere up to 3.7% (95%, one-sided). This is a
regression test at scale, not an accuracy: each Policy Model was written by
the project's author from the same understanding as the procedure, and a real
Model is under no such obligation.

The result files are committed under `docs/evidence/offline-2026-12-25-*`,
with every off-diagonal replicate's Diagnosis beside them. The Diagnosis
directories themselves were not kept. The cost lines in them were recorded
before ticket 27 and count Stage 0's time only.

The implementing agent built and tested all of this and was cut off by an
account limit before writing this entry or closing the ticket. The numbers
are from its runs, re-read from the result files.

## 2026-12-25 — ticket 14: the HTML report, opened in a browser

Ticket 14's last criterion is that the page is opened once by hand and the
result recorded here. What was opened: `runs/d-c5d6778745bb/report.html`, the
Diagnosis of the seeded Task `intermittent-tool-a` (k = 6, max-stage 2,
services seed 1, no provider, so no request and no ledger entry). Attribution
Environment (direct), 2 of 6 Runs failed. The file is 22 KB, one page, no
script, nothing loaded from anywhere.

The hand was the implementing agent's, not a person's. No human has looked at
the page at the time of writing; the window is open on this machine for
whoever does. Two browsers were used:

| Browser | Version | How |
| --- | --- | --- |
| Microsoft Edge | 159.0.4402.78 | headless, screenshot |
| Brave | 159.1.101.68 | headless, screenshot; then for real, through `flakedx show` |

Brave is this machine's registered default for `.html`. Both are Chromium, so
their agreement is not evidence about Firefox or Safari.

What was seen:

- The sections in the ticket's order, and a contents box whose nine links
  each jump to their section.
- Every rate beside its interval: `0.6667 (95% Wilson interval 0.3000 to
  0.9032)`, next to a bar with the interval marked on it.
- Under Deciding steps, the failing Run's answer on the left (`exit code 1`,
  `build failed: the report compiler timed out`) and a passing replay's on the
  right (`exit code 0`), with the basis above them: "differs from the Run in
  every passing replay and in no failing replay (9 passing, 3 failing)".
- Each Run as a timeline of folded Steps. Opening one shows that Step's own
  words and that Step's Observation: "What the Model said", the Action, its
  Arguments, the Observation. Nothing from the Steps before it.
- At 620 px wide the side-by-side falls into one column and nothing is cut off.
- A 360-character token with no space in it, put into a Step's Arguments in a
  scratch copy, wraps inside its box instead of widening the page.

The two headless screenshots of the page's top, Edge's and Brave's, hash the
same (SHA-256 `020bf723…81e2`): same fonts, same engine, same pixels.

**The check found a bug the tests had passed over.** The first real
`flakedx show` printed the three paths, said `Opening …`, exited 0, and opened
nothing. The opener started `cmd` without `detached`, and on Windows a child
that is not detached is ended with its parent; the CLI exits a moment later,
before `start` has handed the file to the browser. `launch` had answered
`ok: true` because it was true: `cmd` had started. It was the wrong thing to
be sure of.

Fixed with `detached: true`, and a regression test that builds a launcher with
the CLI's shape, one that exits at once, and waits for the file `start` was
asked to write. After the fix `node bin/flakedx.ts show runs/d-c5d6778745bb`
exited 0 and a Brave window opened, titled `FlakeDx Diagnosis d-c5d6778745bb -
Intermittent tool, instance A`.

Not checked from here, because it cannot be seen in a screenshot: the hover
title on a folded Step, focus rings for keyboard use, and how the page prints.

### Looked at again

A second pair of eyes, after the implementing agent was cut off mid-review:
`runs/d-5064e7501342/report.html`, the control Task `model-stochastic-a`
under its Policy Model (k = 6), rendered by headless Edge
(`--headless=new --screenshot`) and read as the image.

What was seen, top to bottom: the byline (Task, hash, what was asked, that it
is complete); a contents box of nine links; the headline — "Flaky: 1 of 6
Runs failed. Attribution: Model" — with the pass rate beside its bar and its
interval, and the one-sided bounds under it; the Experiments table, each stage
with its counts, its rate and interval on a bar, and what it shows; Verdicts;
Deciding steps; the start of the Runs.

The Verdicts table is where the page earns its keep. The failing Run's
Model verdict carries its basis, its Detection limit, and then, in words:
"Where it differed: at Step 2 this Run took a different Action from every
passing Run that reached it (5 passing Runs)." Beside it, in two boxes, this
Run wrote `total.txt` with `126` and the passing Runs wrote it with `210`.
The report says in a sentence that it is a difference and not a demonstrated
cause. Nothing had to be opened but the one file.

One cosmetic thing, not changed: in a narrow window the Run column of that
table breaks the sample id across two lines.

Still not checked from here: the hover title on a folded Step, focus rings,
and how the page prints. And still no human has looked at it: both looks were
an agent reading a screenshot.

## 2026-12-26 — ticket 16: `bench live`, the offline machinery with a real Model behind it

`flakedx bench live <task-dir>...` runs the Tasks it names, each as one
Diagnosis at k = 8 and every stage, and leaves what `bench offline` leaves: a
result directory with one result file per Task beside the Diagnosis
directories that are its replicates. It is the same code path as the offline
benchmark with one thing swapped, the Model that answers. Nothing was built
twice.

What is new is what has to differ when a request costs something:

- **A Task it names must say what Diagnosis is expected of it.** A live
  Task has no Policy Model to be seeded with, so the manifest's `expected` is
  what a result is scored against. A Task without one is refused before any
  request is made: a result that could not be scored is not a result.
- **The budget is each Diagnosis's own.** `--max-requests N` is the cap of
  every Diagnosis, not of the run. A Diagnosis stopped by the budget or by the
  day's allowance is left as it is (exit 3), and the same command again
  finishes it where it stopped. A finished one is never run again.
- **A live result file says it is live.** `mode: 'live'`, the provider and the
  model, and its own label: "live: each replicate is one Diagnosis against a
  real Model", with the sentence that each number comes from the Diagnoses
  listed and no others. The reader refuses a live file that borrows the
  offline label, an offline file that names a provider, and a live one that
  names none.
- **`bench report` scores live files, and never beside offline ones.** Live
  files pool with each other. A live file and an offline one in one table
  measure different things, so the table refuses to pool them and names each
  file as what it is. The table's first lines follow the files: title, label
  and sentence are the live ones, and the line saying what one replicate was
  now names the Model: "Each replicate is one Diagnosis against
  groq/openai/gpt-oss-20b at k = 8, …".

**The grammar is not the one the contract pinned.** Section 20 had written
`bench live <task-dir>... [--k N] [--max-requests N] [--resume <result-dir>]`.
As built it is `[--provider NAME] [--model ID] [--k N] [--max-requests N]
[--out DIR]`. Two reasons. `bench offline` already resumes from `--out`: the
result directory is the resume directory, so `--resume` would have been a
second name for the same thing. And ticket 16 asks for the Model's name to be
recorded with the evidence, so the flags that choose it belong here as they
belong to `diagnose`. Defaults: provider `groq` (the `diagnose` default),
k 8 (spec section J), `--out runs/bench/live`. The contract is amended.

**A test caught a mistake of mine on the way.** While rewording the refusal
above I dropped the condition that the two files' modes must differ, and for
a few minutes `bench report` refused every pair of result files whatever they
were. The ticket 15 tests, written days before for another purpose, failed
at once. The new tests had not: each of them gave the reader two files of one
kind or two of different kinds, never two offline ones that should have been
pooled. The case that was missing was already covered, by the older tests.

The nine new tests run against a local HTTP server standing for the
provider, a placeholder key, and a ledger in a scratch directory: no request
leaves the machine and the real ledger is not touched. One of them spawns the
bin entry the way a user runs it: `bench live` at k = 2 makes exactly two
charges; the same command again makes none and says so; `bench report` of the
file alone prints the live table. The suite is 651 tests.

Both ways a live Diagnosis can stop are driven against the stub. The budget:
one request allowed and two Runs asked for, so the second cannot start. The
day's allowance: a scratch ledger with one request left stops the second Run
at the wall, which is `daily-limit` and exit 3 like the budget; the clock is
moved past UTC midnight, and the same command then finishes that one Run and
counts it alone, yesterday's charges reading as what they are.

**What it has not done.** It has not been run against a real Model. There is
no live result file anywhere yet: the k = 8 evidence of the control and of
the Flaky Verifier Task is the next step, and it waits for the request window.

## 2026-12-26 — ticket 17: the submission artifacts, each one run

The README, the written report and its PDF, the demo, the slides, the pitch and
the hard questions, the AI-use declaration, and the quickstart followed on a
clean clone. Nothing here is a result about FlakeDx's procedure. The entry is
about what running each artifact showed, because three of them were wrong
until they were run.

**The PDF.** The report's source is Markdown under `docs/report/`. With no
runtime dependency to render it, `npm run report:pdf` does three things: the
report module's new `renderDocument` turns the Markdown into one HTML page
with its own A4 print stylesheet; the page is written to a temporary directory;
headless Edge or Chrome prints it with `--no-pdf-header-footer`, because the
default header carries the date and the footer the local path with it. Run on
2026-12-26:

```
report: docs\report\report.md (8232 words, title: FlakeDx: attributing the flakiness …)
pdf: docs\report\report.pdf (426066 bytes, 15 pages)
browser: C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe (Skia/PDF m159; A4, no header or footer)
```

I read all 15 pages back as images. What I saw and changed: a full-page figure
left page 4 half empty, so the screenshot moved to Appendix B where a page of
its own is natural; and the last reference sat alone at the top of a page, so
ordered lists no longer split. What the PDF does not have: page numbers.
Headless Edge's flag-based print cannot add them, and its default footer, the
only other way, prints the local path.

The renderer has 18 tests, and my own tests found four real bugs in it before
anyone else could: a `null` alignment printed as `text-align:null`, an emphasis
closer that did not skip a backslash escape, a link destination that stopped at
an escaped or balanced parenthesis, and a paragraph left inside a list item.
Emphasis runs are paired the way Markdown pairs them (nesting, three
delimiters, a run that both opens and closes); that took three attempts, and
each attempt's failure is a test that stayed.

**The screenshot** is headless Edge's, of the HTML report of one offline
Diagnosis of `model-stochastic-a` under its Policy Model (k = 6, 2 of 6 failed,
Attribution Model). 175,399 bytes, 1280 by 1700. I read it as an image before
keeping it. No real Model was involved, and the README says so under it.

**The demo.** `demo/demo.sh` runs three Diagnoses at k = 10, one per verdict
kind, then the committed live evidence, then the benchmark at one replicate per
Task and the committed table at N = 20. Timed five times, each in one run:

| Run | Beat 2 | Beat 3 | Beat 4 | Beat 6 | Whole |
| --- | --- | --- | --- | --- | --- |
| 1 | 29 | 13 | 60 | 80 | 182 s |
| 2 | 15 | 10 | 16 | 88 | 130 s |
| 3 | 63 | 15 | 14 | 50 | 143 s |
| 4 | 31 | 20 | 20 | 56 | 128 s |
| 5, `--quick` | 45 | 16 | 20 | 1 | 82 s |

Under the five minutes the ticket allows, every time. The two beats with a
Probe are the ones that move.

Four things in it are worth more than the timings.

**The first full run did not finish.** A `\'` inside single quotes shifted
every quote in the rest of the file by one, and bash stopped at the last line:
`unexpected EOF while looking for matching '` after the last table had printed.
`bash -n` finds it in a moment, as I checked afterwards. I had not run `bash -n`
before that first run. I ran it before every run after.

**Running it showed the draw the ticket had only warned about.** In run 2 the
control's first Diagnosis drew ten passes out of ten and said `not-flaky`; in
run 3 the intermittent tool did. Both are 2.8% draws and the script draws
again, once. And in run 4 the one-replicate benchmark scored 3 of 4:
`volatile-steering-a` drew ten passes in its single replicate and the table
read `expected environment-indirect, read as not-flaky: 1 of 1 (100.00%)`. The
talk track had said "read the table: four of four". It now says what to do
when the table says three, which by the all-pass rate the committed runs saw
happens about one time in five. A demo script that assumes the draw is a
script that is wrong one time in five.

**The terminal output was a wall.** Five failing Runs print five verdicts and
five Deciding steps. The script now prints the first failing Run's, and folds
the passing Runs' entries after the first, because those are the same words
with other sample ids. The fold itself was wrong twice: first it unfolded on
the same line it folded, then it folded the passing Run's next Action, which is
the half of a Reaction split that matters.

**A mangled line, committed.** Changing the printed range of the committed
table by a script outside the editor left one `sed` reading from nowhere and
the next printing the whole file. Harmless, and not what the line said. It is
fixed in the next commit, and it is here because the change went in without
the output being read.

**The quickstart, on a clean clone.** Twice, each from a fresh
`git clone C:/dev/flakedx` into `.scratch/tmp/clean-clone/`, at `b8a2e63`.
The README under test was copied in untracked, because the ticket is not
merged; every command after the clone line is the README's own, run from that
directory and logged verbatim.

The first run passed every step, and I changed the README anyway. `git clone …
&& cd flakedx` is not a line PowerShell accepts, and PowerShell is the default
shell on the machine this project was written on. The two commands are on two
lines now.

The second run, on the corrected README, with every command and its time:

| Step | Result |
| --- | --- |
| `node --version` | `v25.2.1` |
| `npm ci` | 100 packages, 27 s |
| `node bin/flakedx.ts diagnose tasks/model-stochastic-a --out runs/first` | `diagnosis d-5868d6c8cddf: collecting 10 valid Runs …`, 4 of 10 failed, `attribution: model`, 47 s |
| `node bin/flakedx.ts show runs/first/d-5868d6c8cddf` | the three paths, then `Opening … with the platform's default opener.`, exit 0 |
| `npm test` | **640 of 642**, 296 s, exit 1 |
| `npm run typecheck` | exit 0 |
| `npm run lint` | exit 0 |

Two things to take from it. The Diagnosis took 47 s where the first clone's
had taken 8 s, so the README's "well under a minute" became "a few seconds when
few Runs fail and up to about a minute when many do". And the suite failed:

```
✖ the default ask on intermittent-tool-a: a full Diagnosis with the command’s call as the Deciding step (60251.9357ms)
✖ the default ask on model-stochastic-a: the control through the CLI, with the default Detection limit and no provider key in reach (60328.1273ms)
  AssertionError [ERR_ASSERTION]: stderr: 
  null !== 0
ℹ tests 642
ℹ pass 640
ℹ fail 2
ℹ duration_ms 296382.5004
```

`null` is a child that was killed. Both tests are in `src/cli/spawn.test.ts`,
and its helper stops the command line after a fixed time:

```ts
const timer = setTimeout(() => child.kill(), 60_000);
```

The machine was busy: 18 `node.exe` processes, none of them mine, and 3.2 GB
free of 16.5. Timed at that moment in my own worktree, the default ask of
`intermittent-tool-a` with one failing Run took 42 s, where it had taken 15 s
to 18 s an hour before. So the likeliest cause is a wall-clock limit of 60 s
on real work, on a machine four times slower than usual. In the first clone
the same suite had passed 642 of 642 in 155 s. That is "it passed when I ran it
again", which this devlog has already said is no evidence; what I can say is
the mechanism (a kill at 60 s, visible as a `null` exit code with empty stderr)
and that I did not reproduce it under controlled load. I did not change the
test: it is an earlier ticket's, and how long a spawned command line should be
allowed is its author's decision. The README now says the suite can fail this
way on a busy machine.

Whether a browser window opened on `show` cannot be seen from an agent session.
The CLI printed that it opened one, and exited 0.

**The report's numbers.** Every table in the report that comes from the offline
benchmark is either `flakedx bench report`'s own output or was checked against
it: I regenerated the three tables from the committed result files and
compared them line by line with `docs/honest-numbers.md`. They agree. I also
recounted Stage 0 from each `draws.txt`: 221 of 800 and 177 of 600 failed, as
recorded.

**One number in an earlier entry does not check.** The ticket 14 entry, "Looked
at again", says the failing Run wrote `total.txt` with `126`. The Policy Model
of `model-stochastic-a` can write only `120` (three items at the first rate
listed, 40) or `210` (three at express, 70), and nothing under that Task has
changed since it was committed (`9642fe8`). The Diagnosis that entry describes
was not kept, so I cannot say what was on its page; every Diagnosis of the Task
I ran today wrote `120`. The entry is left as written. I take `126` to be a
slip of the hand that typed it.

**A run of all-pass draws, checked and not reproduced.** During this ticket I
drew the control at k = 10 through the CLI five times, on the system rng:
10/0, 10/0, 9/1, 7/3, 8/2. Two all-pass Draws in five, and six failures in
fifty Runs. Under the Task's design (three in ten failing, Runs independent)
six or fewer failures in fifty has probability 0.0025, and two all-pass Draws
in five has 0.0074. That is the same direction as the all-pass excess in
`docs/honest-numbers.md`, so before writing it down I looked for a cause.

The one difference I could think of between these Draws and the benchmark's:
every `diagnose` is a fresh process, so its Draw seeds come from the start of a
random stream, where the benchmark's come from a long one; and the committed
check simulated only the long one. So I simulated both with the real
`createRng`, mimicking the CLI's draws (twelve for the Diagnosis id, then
twelve and a Draw seed per Sample), 50,000 Diagnoses of ten each:

| Where the Draw seeds come from | Failures | All-pass |
| --- | --- | --- |
| a fresh root per Diagnosis, as the CLI does | 29.98% of 500,000 | 2.71% of 50,000 |
| one long root, as the benchmark does | 29.98% | 2.79% |
| uniform Draw seeds, the design | 30.05% | 2.73% |

No difference. The generator reads as designed in both patterns, and my two
Draws in five were a small sample. It is recorded because it was checked and
came back negative, and because the excess in the committed runs is still
open: nothing here explains it or rules anything out.

What is not shown:

- Nothing in this entry is a result about real Models.
- The live control at k = 8 is still not recorded. The report, the README, the
  slides and the pitch each say so where the number would go.
- The related-work identifiers are as the plan lists them. I did not re-check
  them, having stayed off the network apart from `npm ci`.
- The quickstart's clone line names GitHub; it was not exercised, only the
  clone from the local repository was.
- Still no human has looked at the HTML report.

### Added at the end of the same day

The entry above was written in the night. Three things happened later on the
same date that changed what these documents say, and each has its own entry
below. This is what each did to this ticket's artifacts.

**The live control is recorded**, in "ticket 16: the live pass on two Tasks".
Two of eight passed, Attribution Model on all six failing Runs, as expected.
The first "not shown" bullet no longer stands. The README's results table,
the report's section 5.3, slide 8 and the demo's beat 5 carry it, and the
sentences that said the number would go there are gone from each. The control
is thinner than it was tuned to be, 2 of 8 against a tuning draw of 4 of 5,
and its own instruction invites the slip it diagnoses; each document says so
beside the number.

**The review is answered**, in "the procedure reviewed from outside".
Fifteen of the eighteen findings are fixed, with a test each, and the
benchmark ran a third time on the fixed code: 76 of 80 again, the same four
all-pass reads. The report's benchmark table gained a column for it and pools
the three runs at 220 Diagnoses, and its list of what was got wrong is ten
items, from eight.

**The identifiers are checked.** A separate agent session, with the network,
checked all fourteen cited works against arXiv, OpenReview and Crossref: all
exist, and all eleven arXiv identifiers are right. Three descriptions were
wrong and are corrected: agrepl records an agent's network traffic, not
harnesses, and ADR-0002 carries a dated amendment for the sentence that said
otherwise; OrcaReplay is what records third-party harnesses, among them
Claude Code, Codex CLI and opencode; and one title was not exact. The venues
and DOIs came from the same lookup. The third bullet no longer stands either.
No human has checked them: the check was an agent's.

**The PDF, printed again.** 10,042 words, 18 pages, 465,628 bytes. I read all
eighteen pages as images, and the two the last reprint changed, again. Two
things came of it.

One number in a sentence did not match its neighbour. Section 3.4 said that
with 8 Runs all passing the unseen failure rate is at most 0.3930. 0.3930 is
the bound at 6 Runs, the tuning measurement's draw; at 8 it is 0.3123. The
sentence was in the committed report before tonight. It gives both now.

And the references left half a page empty. They are fifteen, and the night's
fix for a lone last reference, a list that never splits, no longer let them
fit. Lists split between items again, with the last item kept with the one
before it, and the pages were read after the change to see that it did:
thirteen on one page, two on the next.

**The model's name, and where it is.** Every document says the live Diagnoses
ran against `openai/gpt-oss-20b`. The Diagnosis report's own header does not:
it says `model: groq (preset default)`, which is what was asked for. What
answered is on every Tape: the first event of each of the 25 committed live
Samples carries `modelIdentity: groq/openai/gpt-oss-20b`. I checked because a
name that every document repeats and no artifact records would be a claim.

**The runbook's line was not followed.** `docs/live-run.md` opens with "Do
not run it from an agent session", written before the first recording. Every
live recording was made by an agent session, at the author's request. The
line stays as written, with a dated note under it, and the AI-use declaration
says the same.

**The quickstart, on a clean clone of the pushed branch.** Once more, at
`7f0aed7`, cloned from GitHub this time and not from the local repository.
The clone line is the README's with two additions, `-b ticket/17-submission`
and a directory, because the ticket is not merged and the README's line
clones `main`; every command after it is the README's own, run from that
directory and logged verbatim. The clone had no `node_modules` and no `.env`.

| Step | Result |
| --- | --- |
| `node --version` | `v25.2.1` |
| `npm ci` | 100 packages, 9 s |
| `node bin/flakedx.ts diagnose tasks/model-stochastic-a --out runs/first` | `diagnosis d-2e59666b772c`, 4 of 10 failed, `attribution: model`, 15 s |
| `node bin/flakedx.ts show runs/first/d-2e59666b772c` | the three paths, then `Opening … with the platform's default opener.`, exit 0, 1 s |
| `npm test` | **698 of 698**, 129 s, exit 0 |
| `npm run typecheck` | exit 0, 8 s |
| `npm run lint` | exit 0, 12 s |

The whole quickstart took 174 s, and its log holds no key-like string. The
suite passed this time, where the night's clone failed two of its 642 on a
machine that was busy. That is "it passed when I ran it again": the night's
mechanism stands as the likeliest one, and nothing more. The suite is 698
tests now, from 642: the review's fixes, the benchmark's and the renderer's.
Whether a browser window opened on `show` cannot be seen from an agent
session, as before. So the fourth bullet above is half met. The clone from
GitHub worked, and the README's line names no branch: unmerged, it would
have cloned `main`, without this ticket.

The renderer's tests are 19: the figure and its caption came with the
screenshot. Nothing else in the entry above was changed.

## 2026-12-26 — the procedure reviewed from outside: eighteen findings

Before the submission is written up, the procedure got the review a claim
needs. A separate agent session (PR #14) was given the specification, the
contracts and the code, and one brief: find where the procedure says more
than it measured. It found eighteen places. Each finding names the lines it
lives on, the smallest input that shows it, and a script that runs that input.
Three of the scripts run Tasks end to end. One takes the real profile-a1 code
out of this repository's history and resumes its Diagnosis with today's. The
review is at `.scratch/flakedx-v1/reviews/procedure-review.md`; the answer to
it is PR #16.

Fifteen are fixed. Three are not, and say why at the end.

### Where a verdict was wrong

**The Reaction split counted an Action the Model had asked for before the
answer existed (findings 1 and 3).** A Step is one decision and the Actions it
asked for. When the call whose answer differed was not the last Action of its
Step, the split took the next Action of that Step as "what the Model did
next". That Action was requested in the same response as the call; the loop
had not run the call yet. So a failing Run whose answer differed, and whose
write beside the call differed too, was Environment (indirect). The
reviewer's end-to-end Task puts a `write_file` beside the lookup, its content
drawn from the Model's own rng: 5 of 10 Runs failed, and all 5 were called
steered at Step 1. In the first of them the failing Run had the *good* answer.

The same function skipped every later Step without Actions. A Run cut off at
its Step limit, or one whose next decision was malformed, read "nothing — the
Run ended"; and `null` differs from every Action, so that was a Reaction split
as well.

A reaction is now the Model's next decision, and only in a later Step. A Run
that ended there, stopped at its Step limit, or whose next decision could not
be executed has no Reaction split, and the Model verdict's caveat says which of
the three it was. On the malformed case I went further than the review asked.
It proposed counting it as a reaction, wrongly made. A decision that produced
no Action shows nothing on a Tape that changed with the answer, so it is no
reaction. The reviewer's Step-limit fixture made me choose: after the fix it
read Model, but its Run's next decision was malformed rather than absent.

### Where a true rule said something false

**A Verifier that passes wrong work (finding 2).** The Verifier route is the
first row of the verdict table: a failing Run whose verdict did not reproduce
is Environment (direct). That covers two opposite situations. A Verifier that
fails good work, like the seeded Flaky Verifier. And one that usually fails
the workspace but sometimes lets it through: the re-checks mostly *confirm*
the failure, and the report still said "The workspace was not the difference;
the Verifier was", sending the reader to fix a Verifier while the wrong answer
stayed.

The review proposed that the route require a majority of contradicting
re-checks. I did not adopt it. In the re-checks alone a Verifier that fails
good work and one that passes bad look the same; which one it is turns on
whether the work is right, and only the Verifier says that. A majority rule
trades one misreading for its mirror image at about the same rate, and makes
the seeded Flaky Verifier Task, Environment (direct) by design, come out wrong
in about one replicate in six. By the project's own definition the Verifier's
draw is what made the Outcome vary, so the route holds either way. The
reviewer says the same in their own section 4: the rule is the spec author's
to settle.

What was false was the claim. The Deciding step now states the split, most
re-checks accepted the workspace or most confirmed the failure, and in the
second case the verdict carries a caveat that a lenient Verifier can let wrong
work through, so the work may be the Model's. Of the reviewer's six pin tests,
the one for this finding is the one that stays red.

The suite's shared fixture had hidden it. Every unstable Run in the tests
flipped two of five re-checks, a minority: every "flaky Verifier" in the suite
was a lenient one. It now flips three, the seeded direction, and the lenient
case has a test of its own.

### Where a report described an experiment that did not run

**Stage 1a over nothing (finding 4).** When a Run's final workspace cannot be
restored, Stage 1a records zero re-checks for it. Any Verifier that rewrites a
file the snapshot held does this: a log, a lockfile. With nothing unstable the
section printed the whole experiment, "Every Run's final workspace was
restored and the Verifier ran five more times", "The Verifier is stable", and
a rate of unstable verdicts over nothing, because `flakyVerifier` was `false`
whenever nothing was unstable, including when nothing could be checked. It is
`null` there now, the Diagnosis carries which Runs were not re-checked, and
both reports write the section from the counts: "3 of 4 Runs re-checked …; 1
Run could not be restored", and never "every Run" or "stable" while one is
missing.

**Stage 2 over repetitions that never happened (finding 8).** The section
opened with "Every recorded question to an opaque tool was asked of the
Environment again" whether or not any was, and printed "Detection limit over
20 live repetitions" taken from the configuration. The seeded
`flaky-verifier-a` asks no opaque tool at all, and printed a limit over
nothing. The opening sentence is written from the counts now, and the limit is
over the live repetitions that ran, and absent when none did.

Two of these were in the suite's own fixtures, which is why the suite could
not see them. One test pinned "over 3 live repetitions" above a fixture that
had run two. Another pinned a limit for a Task where nothing is ever asked.
Both fixtures were built the way the code thought. The review says so in its
own section on tests that share the implementation's assumptions.

### Where a number was wrong

**The Detection-limit sentence read backwards (finding 6).** "A rate of 0.2209
would be missed in 19 of 20 diagnoses." One verb governed both numbers, so the
sentence said the opposite of what `at95` means: `(1 − 0.2209)^12` is 0.05, so
that rate is *found* in 19 of 20. The HTML page's own limit section said it
correctly, beside a verdict row that said it wrongly. Five tests pinned the
sentence word for word. It errs against the tool, which is the forgiving
direction, and it was in every report and in the committed live evidence.

**Each replay counted twice (finding 7).** A Model verdict's limit is over its
replays, its live probes and the recorded answers at its path's keys. The
Probe's pool holds each replay's answer with the rest, so every replay was a
replay and also a recorded answer. The reviewer's run: a limit over 102 trials
where 90 executions had observed the key. Now each execution counts once, and
the sentence says which answers it takes, "the recorded answers at the Request
keys on this Run's path that were not a replay's". An end-to-end test had the
double count in its own comment, "two Runs' and six replays'", and pinned 14
trials where 11 executions ran.

### Where the apparatus trusted the wrong thing

**Two Agents under one Attribution (finding 5).** Every Tape has said which
Agent profile produced it since the format's first commit, and nothing under
`src/diagnose/` read it. The version gate did not see a profile change either:
the package has read 0.1.0 across a1 and a2. So a Diagnosis begun under one
profile could be finished under another, its Runs pooled under one pass rate,
its caveat naming only the profile running now. The reviewer showed it with
the real a1 code. A resume now refuses before it takes the lock, naming both
profiles: "3 of this Diagnosis's 3 Samples were recorded by FlakeDx's reference
Agent at profile a1, not by the reference Agent at profile a2 that is running
now".

**The replay record over its own Tapes (finding 10).** `state.json` is "a cache
derived from the Tapes on every resume, never trusted over them". The replays
were the one experiment with Tapes, and the one whose result came from a
record: its answers and its cost were read from the Tape, its outcome from
`replays.json`. One field edited from `fail` to `pass` moved a Run from Model
to Environment (direct) while the Tape beside it recorded a failing Verifier.
The outcome is read from the Tape now, and a record that disagrees with a
replay's Tape, or whose Tape cannot be read, makes the stage run again. It
costs no request.

### The smaller ones

- **What "material" rests on (finding 11).** The Probe classes a key by the
  canonical form of its answers, and that form lets a bare date, a long numeric
  id and a difference of case through. A tool that prints a request id makes
  its key semantic, and a steered verdict can follow from a number nobody
  needs to read. The class is right by the contract, and no report said so. One
  caveat per Diagnosis says it now. I put it once in the Diagnosis's caveats
  and not beside every steered verdict, as the review suggested: it is a
  property of the experiment, not of a Run, and five steered Runs would
  otherwise say it five times.
- A steered Deciding step named every Action of its Step, not the one whose
  answer differed (finding 12, the steered route).
- Where a passing Run had replied, the divergence said every passing Run "went
  on"; it says "did otherwise" (13).
- "Incomplete: stopped by stopped by a failure" (16).
- The Tapes legend pointed replay Tapes at `samples/`; they live under
  `experiments/replays/<Run>/<n>/` (17).
- "Run s-f2, Run s-f3 has no verdict" (18).
- A steered verdict on a Run whose Verifier could not be re-checked carried no
  word of the route that went untested, where the Model verdict on the same
  Run did (9).

### Not done

- **Finding 12, the replay route.** A Deciding step by that route still names
  every Action of its Step. Naming only the Actions whose answers differ needs
  a rule for a replay that never reached the Step, and it changes what the
  benchmark scores as `decidingActual`. Every committed Task has single-Action
  Steps, and the sentence is true as it stands. Open for the first Task that
  needs it.
- **Finding 14.** A Run's command times out; a passing replay succeeds; a
  failing one fails with another error. The failing replay differs from the
  Run, so the Step does not separate. The spec's sentence allows either
  reading, and the code keeps the looser one. Tightening it changes what a
  Deciding step is evidence of, and no committed Task needs it. Open.
- **Finding 15.** `fixed()` rounds to four places, to the nearest, so a printed
  bound can sit a little below itself: `failureBound(0, 12)` is 0.220922 and
  prints 0.2209. The most it can be out is 0.00005, and always in the tool's
  favour. A bound should be rounded outward, and that touches every pinned
  number in both reports. It is the first open item.

### What the review found correct

A review that listed only faults would say nothing about the rest. It ran
these as well as reading them. The statistics are exact: `rate`, `failureBound`
and `detectionLimit` match the contracts' reference values, and
`failureBound(0, n)` is `detectionLimit(n).at95`. The verdict table's order,
first match wins, decides every row of the Attribution table as specified. No
row reads a stage that did not run. A cosmetic difference is not an Answer
split as far as the masks reach. The reverify and probe records are validated
strictly on resume, the probe's against a fresh walk of the Tapes.

It also says what it did not check: the benchmark's scoring, the CLI, the
providers, the Tape's chain, the sandbox, the HTML's escaping, and any real
Model. In particular it could not measure how often a real Model puts another
Action beside an opaque call, the pattern finding 1 turns on. The committed
live Tapes hold no such Step, and they are eight Runs of a Task that needs one
write.

### Verified

Every fix was written test-first: a failing test at the finding's line, then
the change. The suite is 678 tests, from 651. The reviewer's nine
demonstration scripts run on the fixed branch, and none prints the sentence
its finding quoted. Five of their six pin tests pass; the sixth pins the
majority rule.

The offline benchmark was re-run at N = 20 per Task on the fixed code. The
first attempt I stopped myself, thirteen replicates in, having misread which
commit the branch sat on; the numbers in `docs/honest-numbers.md` are from one
clean run after it.

## 2026-12-26 — ticket 16: the live pass on two Tasks, under the Agent the repository ships

Both live Tasks were recorded at k = 8 and every stage with `flakedx bench
live`, from one command, in eight minutes.

| | `control-live-a` | `flaky-verifier-a` |
| --- | --- | --- |
| Runs | 2 of 8 passed | 5 of 8 passed |
| Verifier verdicts that did not reproduce | 0 of 8 | 7 of 8 |
| Failing Runs whose Actions passed when re-issued | 0 of 6 | 3 of 3 |
| Attribution | Model, 6 of 6 failing Runs | Environment (direct), 3 of 3 |
| Expected | Model | Environment (direct) |
| Cost | 38 requests, 19,330 tokens, 231.5 s | 16 requests, 4,472 tokens, 204.1 s |

**The control is the first live Model verdict, and the first live Task at
more than one Step.** Seven of its eight Runs computed the right total; six
of them replied with it instead of writing the file. The Verifier was stable
on all eight final workspaces, the six failing Runs' Actions failed on their
own in 72 replays, and nothing opaque was asked. Each verdict names where its
Run first differs: Step 4, a reply with no tool call, where both passing Runs
called `write_file`.

**The tuning measurement was the lucky draw.** Setting 2 had passed 4 of 5
the same afternoon. It passed 2 of 8 when it counted. Both are in the honest
numbers. And the Task's own wording invites the slip: "Then reply with a
short summary and no tool calls." The failing Runs do only that. A control
whose failure were not invited by its instruction would be a stronger one.
Setting 3, with a second required file, did not change the slip, only made
it likelier: 1 of 6 passed, and every failing Run replied without writing.

**The network failed in the middle, and then so did the benchmark.** After
seven control Runs the provider could not be reached, in a minute when the
same machine could not reach GitHub either. The Diagnosis stopped with a
transport failure. The benchmark never runs a failed replicate again, by
design, so I resumed it by hand; it collected the eighth Run in 36 seconds.
Then the same `bench live` command said "1 of 1 replicate(s) complete;
Attribution correct 1 of 1 scored", and left its result file saying "0
scored, 1 not scored" with the transport failure still named. The benchmark
had re-scored the replicate finished by hand for its closing line, and wrote
the file only after running one. `bench report` reads the file, so the table
disagreed with the run that wrote it. It is fixed, with a test built on a
Policy Model that fails once and recovers, and the result file committed is
the one the fixed benchmark wrote. No number in either Diagnosis changed.

The day's ledger closed at 97 of 100. Fifty-four requests are on the two
Diagnoses. Fourteen more were charged and are on none: the ledger counts
every wire attempt, and an attempt the provider declines to serve leaves no
Tape.

The evidence is under `docs/evidence/live-2026-12-26/`: 605 files, scanned,
0 findings.

## 2027-01-01 — external Agents through a Driver: tickets 01 to 06

Until today FlakeDx could diagnose one Agent: its own. An Agent written
elsewhere, on LangGraph or on LangChain, would have had to be rewritten onto
the reference loop before any Diagnosis could run, which is the one thing a
team with a flaky Agent in production cannot do. This entry is the first half
of the fix, the Node side: tickets 01 to 06 of `.scratch/flakedx-adapters/`.
The Python SDK an existing Agent installs is tickets 07 and 08, and the next
entry. The design is ADR-0004; the shapes are section 24 of `contracts.md`.

**The research said recording is the easy half.** LangChain's callbacks hand
out everything a Tape needs: every run with its name and its `run_id`, every
Model call and every tool call with its result, the exceptions. A callback
handler that prints them is an afternoon's work. It is not a Diagnosis.
FlakeDx's method is experiment: it refuses a Model call when the budget or
the Step limit is reached, it re-issues a Run's Actions with no Model behind
them, and it asks a tool the same question again in the same state. A handler
can only watch those things; it cannot do them. So the Adapter was drawn to
keep the two powers the method needs in FlakeDx's hands: the Agent runs as a
child process that asks before each Model call, and a tool FlakeDx must be
able to ask again is run by FlakeDx, not by the Agent.

**Three shapes were on the table, and the one chosen keeps one writer.**
Recording through callbacks and reading the trace afterwards would have left
FlakeDx unable to stop anything. Routing the Agent's Model calls through
FlakeDx's own provider client would have put FlakeDx inside the Agent's
process and made it responsible for a Model it does not own. The third is the
Driver: the Agent is a child under the child-process contract, with one more
variable naming a local channel, and its SDK reports in JSON lines; the
Driver turns each message into the events the reference loop writes. The
Tape's grammar is untouched, because the same code enforces it.

**A tool is proxied or observed, and the difference is the whole method.**
A proxied tool is invoked by FlakeDx, through a Tool runner that is the
Agent's own program: it is a `Tool` of the Sample's tool set, so a Scripted
replay and a Probe call it through the code they already have. An observed
tool is invoked by the Agent and only recorded. The runner takes the tool's
name and its arguments through files and never on a command line, because the
arguments are Model-supplied text.

**Replayability is the rule that keeps a false verdict off the report.** An
external Agent writes files with code of its own, between its tool calls.
Those writes are not Actions; a replay does not make them; the replayed
workspace is not the Run's. The Verifier fails the replay, and the report
would read "the Actions fail on their own", which is FlakeDx's sentence for
the Model. It would have been false. A Run is now replayed only when its
Actions are the whole of what it did to the workspace: no observed tool on
its path, no call to a tool the Task does not declare, and no snapshot
outside a proxied call's bracket that differs from the one before it. A Run
that fails the test gets no Model verdict, and its report says why.

**Three seeded Tasks, and each comes to the Attribution its manifest
declares.** A scripted Agent in Node speaks the protocol as an SDK will and
decides from `FLAKEDX_SEED`; its runner has a lookup and a publish tool.

| Task | Attribution | Deciding step | How it was decided |
| --- | --- | --- | --- |
| `external-intermittent-tool` | Environment (direct) | `publish`, 1st call | The Actions passed when re-issued; the Probe classes the tool intermittent |
| `external-model-stochastic` | Model | none | The Actions fail on their own; nothing was material |
| `external-volatile-steering` | Environment (indirect) | `fetch_rate`, 1st call | Steered at Step 1: the failing Run was told 99, the passing Runs 10; its next Action was `publish { total: "297" }` |

No network is involved: the tests patch `net.Socket.prototype.connect` to
throw, and assert at the end that nothing tried.

**The ordinary command, with its default counts.** `node bin/flakedx.ts
diagnose examples/external-agent/tasks/volatile-steering --out runs/external-1`
collected 10 Runs in 43 s, five passing and five failing; re-verified all ten
final workspaces, with the Verifier stable; re-issued the five failing Runs'
Actions 12 times each, and none passed; classified 3 Request keys, 1 of them
material; and said `environment-indirect`, 5 of 5. Its first line said
"(policy Model)", which is false for a Task that has none; it names the
external Agent and its profile now.

**The end-to-end run found two real bugs, and the Tape showed both.** The
first Diagnosis of the intermittent Task came out `undetermined`, and so did
the other two. The Tape held the reason on every Observation: the runner had
been started with the literal text `${FLAKEDX_TASK_DIR}` still in its path,
so every proxied call had failed with "program not found". The placeholder
is expanded in two places now, the Agent's argv and the runner's. The second:
once a Run was legitimately not replayed, `failureBound(0, 0)` threw in
`verdictBasis`, on a Run with no replays, a shape no Run had had before. The
three Tasks' tests cover the first and the observed-tool test the second.

**Closing the tickets against their own criteria found three more.** The
contract said the Agent's program is resolved at manifest load; the Driver
resolved it after the first snapshot, and no program in FlakeDx is resolved
at load. `runSample` resolves it now beside the Verifier's, and the Tape of
an Agent that cannot start holds `sample_started` and nothing else. The
contract put the tool call's files under the Sample's directory; they are
under the OS temp dir, hashed per call, and the contract says so now. And the
class assertions of the three Tasks were three tests that diagnosed the Tasks
a second time: they run on the first Diagnosis now, and the three Tasks take
20 s run alone where the six tests took about 100 s in a full run.

**The suite** is 807 tests from 698, with one skipped on Windows (a
Unix socket) and run in the Linux job.

**Not done.** The Python SDK and a real LangGraph Agent through it (07, 08).
A test of a Task with a proxied and an observed tool together, to show the
observed key taking no slot of the Probe's cap. The SDK executes one
instrumented call at a time, because the Tape's grammar has one call open at
a time; an Agent that issued parallel calls has them serialised, the
Diagnosis counts them, and the caveat says the Agent's own timing between its
calls is untested. The three Tasks live under `examples/`, so the
benchmark's default directory does not count them.
