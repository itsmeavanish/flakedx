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
