Status: ready-for-agent

# Spec: FlakeDx v1

This spec says what to build and why. `contracts.md` beside it pins the shapes that separate pieces of work must agree on. Together they describe the whole job. Vocabulary is `CONTEXT.md` at the repository root.

## Problem Statement

A developer gives an AI agent a task and it passes 7 times out of 10. Nothing tells them why.

- Tracing tools show one run. They cannot say whether the next run will differ, or what makes it differ.
- Failure-attribution tools ask a model to read a trace and name the failing step. That is an opinion: unchecked, token-priced, and blind to the judge's own blind spots.
- So teams rerun failures and hope. They cannot tell whether to fix the environment (a flaky test, a tool that answers differently each time, a random verifier), the prompt or model, or nothing at all.

The project author needs a final-year project that proves depth with honestly measured results, before December 31, on a Windows laptop, with free model tiers whose daily allowance is about 100 requests.

## Solution

FlakeDx is a command-line tool that answers "why is this agent task flaky?" by experiment. After the initial Runs, every experiment it performs costs no model requests.

1. **Reproduce.** Run the task k times through FlakeDx's own reference Agent, recording everything on a Tape.
2. **Re-verify.** Restore every Run's final workspace and run the Verifier five more times. A verdict that changes means the Verifier is flaky.
3. **Re-execute.** Re-issue each failing run's exact recorded Actions in a fresh Environment. Actions that now pass were not what failed.
4. **Probe.** Ask the Environment each recorded question twenty more times, and pool the answers with every answer already on the Tapes.
5. **Check for steering.** From the Tapes alone: did a failing run get a different answer than passing runs to the same question, and then take a different next Action?
6. **Decide per failing run**, then summarise, name the Deciding steps, and write the evidence into a report.

A seeded benchmark with fake Models measures the procedure against known causes at no cost. A control class with a volatile tool that the Model ignores is included because it is the only control that can fail.

## User Stories

### Running and recording

1. As a developer, I want to point FlakeDx at a task folder and have it run the task k times unattended, so that I can reproduce a flaky failure.
2. As a developer, I want every execution to start from a fresh copy of the task's workspace, so that runs never contaminate each other.
3. As a developer, I want every model request, response, Action, Observation and file change recorded, so that I can inspect exactly what happened.
4. As a developer, I want Tapes checksum-chained and content-addressed, so that accidental corruption is detected and a Diagnosis can cite its evidence.
5. As a developer, I want to use any OpenAI-compatible provider by setting an environment variable, so that I am not locked in.
6. As a developer, I want FlakeDx to respect provider limits and a request budget I set, so that a free tier is usable without being throttled or billed.
7. As a developer, I want an interrupted diagnosis to resume where it stopped, so that a quota reset does not waste finished work.
8. As a developer, I want live progress showing requests used against the budget, so that I know how long I can leave it running.
9. As a developer, I want executions the apparatus could not complete marked Void and replaced, so that provider problems are not miscounted as task failures.
10. As a developer, I want the Agent to stop after a configurable number of Steps, so that a looping Model cannot burn the budget.
11. As a developer, I want the Model able to run only the fixed commands a task declares, never arbitrary shell text, so that a confused Model cannot damage my machine.
12. As a developer, I want child processes to never receive my API key and key values scrubbed from Observations, so that sharing a Diagnosis is safe.
13. As a developer, I want every failure to land in exactly one category (retry, Void, fail, incomplete, abort), so that the tool behaves predictably when things go wrong.

### Diagnosing

14. As a developer, I want FlakeDx to tell me whether the task is flaky, with an exact upper bound on the unseen rate when every Run has the same Outcome, so that I do not chase ghosts or mistake a rare pass for impossibility.
15. As a developer, I want the Verifier re-run on every Run's final workspace, passing and failing, so that a Verifier that randomly fails good work or randomly passes bad work is caught.
16. As a developer, I want a failing run's Actions re-issued in a fresh Environment, so that I learn whether the actions or the Environment failed.
17. As a developer, I want each recorded question asked of the Environment again, with those answers pooled with every answer already recorded, so that rare and slow volatility is not missed.
18. As a developer, I want the Attribution: Environment (direct), Environment (indirect), Model, or mixed.
19. As a developer, I want the verdict decided per failing run, so that a task with two different causes is reported as mixed rather than forced into one.
20. As a developer, I want "Environment (indirect)" claimed only when a failing run got a different answer than passing runs and then acted differently, so that a volatile tool the Model ignores is not blamed.
21. As a developer, I want every Model verdict printed with its Detection limit and caveats, so that I know what it does not rule out.
22. As a developer, I want the Deciding step named for each failing run, so that I can go straight to the place that matters.
23. As a developer, I want FlakeDx to say "no deciding step" when there is none, so that nothing is papered over.
24. As a developer, I want every claim shown beside the experiment that produced it, so that I can judge it myself.
25. As a developer, I want a partial, clearly labelled report when the budget runs out, so that I still learn what was established.
26. As a developer, I want a suggested next action for each cause, so that the Diagnosis is actionable.
27. As a developer, I want to run only the stages that cost no model requests, so that I can check the Environment for free.

### Reporting

28. As a developer, I want a single self-contained HTML report with no JavaScript, so that I can open it or send it and anyone can explore it safely.
29. As a developer, I want a JSON Diagnosis and a short Markdown summary, so that I can compare diagnoses or post them in CI.
30. As a developer, I want every Run shown as a timeline of Steps, Actions and Observations.
31. As a developer, I want a Deciding step shown as the failing observation beside the passing one.
32. As a developer, I want the report to state its caveats and limitations, so that I do not over-trust it.
33. As a developer, I want the report to show cost in requests, tokens and time.
34. As a developer, I want the report safe to open even when a tool printed HTML, so that a hostile observation cannot run code in my browser.

### Benchmark and evaluation

35. As a benchmark author, I want to define a Task as a folder with a manifest, so that tasks are self-contained and versionable.
36. As a benchmark author, I want task tools and Verifiers to draw randomness through a documented child contract, so that Seeds are reproducible.
37. As a benchmark author, I want to declare the expected Attribution and Deciding step in the Task, so that scoring is automatic.
38. As a benchmark author, I want to supply a Policy Model for a Task, so that the whole pipeline runs with no network.
39. As a researcher, I want an offline benchmark that runs each seeded task many times over fresh draw seeds and reports a confusion matrix with intervals, so that the procedure is measured with real sample sizes.
40. As a researcher, I want the offline result labelled as a measurement against each task's stated model of behaviour, so that it is not mistaken for accuracy on real Models.
41. As a researcher, I want a control class with a volatile tool the Model ignores, so that a false accusation can actually be caught.
42. As a researcher, I want a live pass on real Models with n stated, so that it is shown whether real Models behave as the policies assume.
43. As a researcher, I want benchmark runs resumable across quota windows, so that they finish.
44. As a researcher, I want every number in the write-up generated from result files, so that none is remembered wrongly.

### Submission

45. As the project author, I want a README with a pitch, a screenshot, a quickstart, the method, the results, and a "how this was built" section disclosing AI assistance.
46. As the project author, I want a written report with a threats-to-validity section, exportable to PDF.
47. As the project author, I want a demo script with an offline path that needs no network, so that the demo works on the day.
48. As the project author, I want a slide deck, not only an outline.
49. As the project author, I want a devlog of what broke and how I found it, written as it happens.
50. As the project author, I want a two-minute pitch and the hard questions I can answer, so that I am prepared for a depth probe.
51. As the project author, I want the AI-use declaration my institution requires, separate from the README.

### Engineering

52. As a contributor, I want a one-command test run that needs no network.
53. As a contributor, I want every test deterministic, so that the test suite itself never flakes.
54. As a contributor, I want strict TypeScript, a lint, a typecheck and the tests enforced in CI on Linux and Windows.
55. As a maintainer, I want zero runtime dependencies.
56. As a maintainer, I want the procedure expressed as a pure decision over experimental results, so that the logic is unit-tested without running anything.

### Later tiers

57. As a developer, I want failing runs' Actions re-issued with the Model's original pauses restored, so that a timing race is told apart from a Model problem.
58. As a developer, I want the Model run again inside a frozen world built from passing runs' recorded answers, so that a steered Step is tested rather than only observed.
59. As a developer, I want all Runs aligned side by side with Departures marked.
60. As a developer, I want Transplant experiments against a Control fork, so that a Deciding-step claim for a Model verdict is falsifiable.
61. As a developer, I want FlakeDx to say "no single deciding step" when no Transplant changes the outcome.

## Implementation Decisions

ADR-0001, ADR-0002 and ADR-0003 are treated as binding for this plan. Their status is proposed until the project author accepts them.

Shapes, defaults and formats live in `contracts.md` and are not repeated here.

### A. Toolchain

TypeScript, strict, erasable syntax only, run directly by Node 25 with no build step. Zero runtime dependencies. Node's built-in test runner. CI on Linux and Windows, activated when the repository reaches GitHub. No line-ending conversion anywhere, so digests match across systems. A filesystem retry helper, because antivirus software locks fresh files on Windows. An MIT licence.

### B. Task

A directory with a manifest (instruction, workspace template, ignore rules, enabled workspace tools, named commands, task tools, Verifier, base draw seed, optional declared volatile fields, optional expected Diagnosis, optional Policy Model). The Model never supplies shell text: opaque commands are named, fixed, and zero-argument.

### C. Sandbox and state

A fresh sandbox per Sample under a short root. Confinement that handles Windows specifics. Snapshots of file paths and content hashes, restorable to the byte, taken at start, around every opaque call, and at the end. Modification times are not preserved and the report says so. Time and randomness are injected services; child processes receive them through environment variables.

### D. Tools

Workspace tools always run for real. Named commands and task tools are opaque. Every tool error becomes an error Observation and is recorded. Nothing crashes the Agent loop except the apparatus itself.

### E. Tape

An append-only, checksum-chained event log per Sample, with content-addressed blobs for large payloads, a schema version, and torn-tail tolerance on read. Secrets never reach it.

### F. Agent and Model port

A deliberately simple loop that executes Actions one at a time and never retries, repairs or reorders a Model decision. A malformed decision is the Model's mistake and is returned to it as an error Observation. Transport problems are the apparatus's and follow the error taxonomy. Provider-specific fields on a Model response are preserved and resent verbatim. The Agent profile (system prompt, Observation rendering, sampling) is a versioned constant recorded on every Tape. Two fake Models: the Policy Model for benchmark tasks and the Tape Model for tests.

### G. Providers, limits, budget, resume

Groq first; Gemini later. A limiter keyed by provider and model; a daily ledger that persists across processes; one table that puts every failure in exactly one category. A per-Diagnosis budget for its lifetime. A Diagnosis directory that resumes without repeating finished Samples, refuses when the Task or the tool version has changed, and is protected by a lock.

Free-tier facts checked on 2026-12-22 and to be re-verified: Groq lists 10 requests per minute, 100 per day, 8,000 tokens per minute and 200,000 tokens per day for its free models, with 429 responses carrying a wait hint and rate-limit headers. Gemini publishes no free-tier numbers. A day-one experiment sends requests until one 429 arrives and records what the headers really mean.

Because the daily allowance binds, the design goal is few requests, not fast requests: low reasoning effort, capped Observations, capped output, and every stage stating its cost before it runs.

### H. Experiments

- **Verifier replay**: restore a Run's final workspace, run the Verifier, repeat five times from a fresh restore and a fresh draw seed each time.
- **Scripted replay**: re-issue a Run's recorded Actions in order on a fresh sandbox with the Environment live and no Model. Twelve per failing run.
- **Paced replay** (later tier): a Scripted replay that also restores the Model's original pauses.
- **Probe**: restore a Request key's pre-state and execute the tool live, twenty times on failing-path keys and five elsewhere, fresh seed and restore each time.
- **Playback, Cassette, Frozen world** (later tiers), as defined in `CONTEXT.md` and `contracts.md`. Playback checks Observations and state digests only, never the Verifier's verdict.

### I. Statistics

95% confidence throughout. A proportion with Wilson's interval. One exact one-sided bound function, used for every bound in the report. A Detection-limit function. Later tiers add Fisher's exact test, Newcombe's interval, Holm's correction and a sample-size calculation. There is no early-stopping rule.

### J. The Diagnosis procedure

The procedure is a pure function from persisted experimental results to a Diagnosis, so every row below is unit-tested without running anything.

**Stage 0, Reproduce** (costs model requests). Collect k valid Runs (default 10; the live benchmark uses 8). Voids are replaced. Let f be the number of failing Runs. Print the exact upper bound on the unseen Outcome's rate, in both directions.

| Finding | Result |
| --- | --- |
| f = 0 | Not flaky at k. Report the bound. Stop. |
| otherwise | Continue. A task where every Run fails is not yet called systematic, because the next two stages can prove otherwise. |

**Stage 1a, Re-verify** (no model requests). For every Run, passing and failing: five Verifier replays.

| Finding | Result |
| --- | --- |
| A Run's original verdict and its five repeats are not all equal | That Run is verifier-unstable. The Verifier is flaky on that workspace. |

**Stage 1b, Re-execute** (no model requests). For each failing Run, twelve Scripted replays with fresh draw seeds.

| Finding | Result |
| --- | --- |
| Any replay passes | The Run's Actions can succeed. The Environment decided its Outcome. |
| None passes | The Run's Actions fail on their own. Report the exact bound on the replay pass rate. |

**Stage 2, Probe and pool** (no model requests). Probe every Request key on a failing Run's path, and up to thirty others. For each key, pool its live answers with every answer recorded for it on any Tape, and classify it: intermittent, semantic, cosmetic, stable, or unprobed. Material means intermittent or semantic.

**Steering evidence** (from the Tapes, no requests). For each failing Run F and each material key at a Step of F:

- an **Answer split** exists when a passing Run asked the same Request key and recorded a materially different answer;
- a **Reaction split** exists when F's next Action differs from the next Action of every passing Run that asked the same Request key;
- the Step is **steered** when both exist. If no passing Run asked the same key, there is no comparison.

**Verdict, per failing Run** (first match wins):

| Condition | Verdict |
| --- | --- |
| The Run is verifier-unstable, or any of its replays passed | Environment (direct) |
| A material key on its path is steered | Environment (indirect) |
| otherwise | Model |

**Attribution for the Task:**

| Situation | Attribution |
| --- | --- |
| f = 0 | not-flaky |
| Every Run failed and no failing Run has an Environment verdict | systematic |
| Every failing Run has the same verdict | That verdict |
| Failing Runs have different verdicts | mixed, with the counts |
| Stopped before a verdict was possible | undetermined |

**What every Model verdict carries.** It names what varies; it does not assign blame. Beside it, always:

- the Detection limit computed from the number of replays, live probes and recorded answers at the failing-path keys;
- every volatile key on the path that was not shown to steer, and why (no comparison, no Answer split, or no Reaction split);
- every cosmetic key on the path, with the note that a language model may react to variation that carries no information;
- unprobed keys, and material keys seen only on passing paths;
- the limits of the method: timing is untested until Paced replay exists; state outside the sandbox and the time of day are never tested.

**Deciding step, per failing Run:**

| Verdict | Deciding step |
| --- | --- |
| Environment (direct), verifier-unstable | None. The workspace was not the difference; the Verifier was. |
| Environment (direct), a replay passed | The earliest Step whose material difference from the Run appears in every passing replay and in no failing replay. If there is none, the separating set: the Steps that differ in every passing replay but also in some failing replay. |
| Environment (indirect) | The earliest steered Step. |
| Model | None found in this tier. |

The report lists the Deciding steps of all failing Runs and says so when they disagree.

**Incomplete.** If the budget or a daily limit stops the Diagnosis, it is marked incomplete, names the stage reached, keeps the numbers gathered, and gives an Attribution only where the evidence is decisive.

### K. Benchmark

Six Seeded classes. Each task is small: at most five Steps, so a Run is at most six requests.

| Class | Seed | Expected Attribution | Expected Deciding step |
| --- | --- | --- | --- |
| Flaky Verifier | The Verifier fails a correct result at random | Environment (direct) | None |
| Intermittent tool | A named command errors on about 30% of calls and the Verifier requires what it produces | Environment (direct) | That command's call |
| Model stochasticity (control) | None. A deterministic task the Policy Model gets right about 70% of the time | Model | None |
| Volatile steering | An opaque tool answers the same question with different content and the policy acts on the answer | Environment (indirect) | That tool's call |
| Model plus bystander (control) | Model stochasticity plus a volatile tool the policy ignores | Model | None |
| Systematic defect | An opaque tool deterministically hides information the task needs | Systematic | None |

Design rules:

- The first three classes are the spine; the other three follow.
- In the Intermittent class, a failing Run's Actions are sufficient to pass; only the Environment's response decides.
- In the Volatile class, the volatile call happens before any Action changes the workspace, so that passing and failing Runs share a Request key.
- The Verifier and named commands take randomness only from the child contract's seed.
- For the live pass, each task makes the opaque tool the only route to a required, unguessable value, and the instruction says to call it once and not retry.

**Offline evaluation.** Every seeded task runs with its Policy Model over fresh draw seeds, N replicates each, and the score is a confusion matrix of expected against actual Attribution with intervals. It measures the procedure against each task's stated model of behaviour. It is never described as accuracy on real Models.

**Live evaluation.** Named tasks run with the live Model, as many replicates as the budget allows, and the result is reported as whether the live Model behaved as the policy assumes, with n stated. The live pass starts with the Flaky Verifier task (which does not depend on how the Model behaves) and the control.

### L. Report

JSON, Markdown and one HTML file with no external assets and no JavaScript. All Model and tool text is escaped for its context. Every rate carries its interval. Every claim sits beside its experiment.

### M. Command line

`diagnose`, `bench offline`, `bench live`, `bench report` and `show`. Grammar and exit codes are in `contracts.md`.

### N. Documentation and submission artifacts

README; report (with threats to validity) and a PDF export; demo script; slide deck; devlog; honest numbers including negatives; two-minute pitch and hard questions; the institution's AI-use declaration; redacted live Diagnosis directories committed as evidence; a quickstart checked on a clean machine; an optional recorded demo.

## Testing Decisions

### What a good test is here

It asserts behaviour through a public interface. It is deterministic: clock, randomness and waiting are injected. It needs no network. Pure modules run in milliseconds.

### Seams

One seam: the Model port, replaced by the Policy Model or the Tape Model. Nothing else is doubled: sandboxes are real directories, tools and child processes really run, Tapes, Probes and statistics are the real ones, because the product is a measuring apparatus and the tests must exercise the apparatus. The provider adapter's own tests use a local HTTP server and injected sleeping.

End-to-end tests override k and the replay counts downwards so that each runs in seconds; the defaults themselves are exercised by the offline benchmark.

### What is tested

| Area | Approach |
| --- | --- |
| Statistics | Published values and closed forms |
| Procedure | Table-driven over synthetic results: every row of every table, mixed verdicts, no-comparison cases, incomplete cases |
| Canonical form | A corpus of pairs labelled equal, cosmetic and material, including every declared field |
| Confinement | Windows cases: alternate data streams, reserved names, trailing dots, junctions, case |
| Child contract | Tree kill on timeout, captured output caps, no secrets in the environment, fresh seed per invocation |
| Tape | Round trip, torn tail, tamper detection, Step derivation |
| Agent | Malformed decisions recorded and returned, transport failures become Voids, the Step limit holds, provider fields round-trip |
| Provider adapter | Each row of the error taxonomy, driven by a local server |
| Resume | Stopped at each stage, resumed without repeating a Sample; refusal on a changed Task hash |
| End to end | **The core tests.** Each seeded class runs `diagnose` with its Policy Model and must produce its expected Attribution and Deciding step, with zero network |
| Report | Structure of the HTML and JSON; escaping of hostile text |
| Scoring | Synthetic results scoring to known values |

Tests never call a real provider. One opt-in smoke script makes a single real request per configured provider.

### Cannot be tested offline, and is said so

Real provider behaviour and error shapes, real Model behaviour, token accounting against a real limit. The HTML report is opened once by hand in a browser.

## Out of Scope

- Recording third-party harnesses through a proxy (ADR-0002).
- Any Model judging, explaining or grading traces (ADR-0001).
- A server-backed or interactive web application.
- Multi-agent systems, parallel tool execution, streaming.
- Fine-tuning, embeddings, vector search.
- Flakiness caused by state outside the sandbox, by the time of day, or behind the model API.
- Publishing to npm or a hosted service.
- Claiming results for any Agent other than FlakeDx's reference Agent.

## Further Notes

### Sized by work, not by days

One **unit** is roughly one focused ticket of medium size. Tiers are cumulative cut lines: whatever is finished is a coherent whole. Counts are estimates with at least 30% uncertainty, deliberately higher than a first guess.

| Tier | Adds | Units, cumulative |
| --- | --- | --- |
| Walking skeleton | Toolchain; Task; sandbox and snapshots; workspace tools, named commands, task tools; Agent and Model port; Tape; Groq preset with limiter, ledger, budget and resume; `diagnose` up to Stage 0 with JSON and Markdown | about 9 |
| Spine | Statistics; Verifier replay; Scripted replay; Probe and canonical form; pooling; steering evidence; the procedure; Deciding steps; HTML report; offline benchmark; the first three seeded tasks; a live pass on two tasks; all submission artifacts | about 24 |
| Tier 1 | Paced replay; the other three seeded tasks; Playback and `replay`; the offline benchmark at 100 or more replicates with a confusion matrix; second instances; a live pass on four tasks | about 33 |
| Tier 2 | Gemini preset; Cassette; Frozen world; Stage 3, descriptive only; Fisher, Newcombe, Holm, sample size | about 42 |
| Tier 3 | Alignment; Transplants with Control forks; two-world contrast | about 53 |
| Tier 4 | Twin test; tool-denial probe; order-dependence; suggested canonicaliser; transcript importer; GitHub Action; WebAssembly kernel; public-data validation | about 65 |

The spine is a complete and honest project: it says whether the Model or the Environment is responsible, and where, for two causes of flakiness, with a measured procedure and a control that can fail.

### Request arithmetic on a free tier

A five-Step Run is six requests. At k = 8, Stage 0 costs about 48 requests plus replacements. Everything after Stage 0 in the spine costs none.

Tokens bind before requests: at roughly 3,000 tokens per request, Groq's 200,000 tokens per day allow about 66 requests, under the 100-request cap. Low reasoning effort and capped Observations keep each request small. Tuning one live task takes about 80 requests, because each look at its pass rate is a Stage 0.

The spine's live pass (two tasks, tuned) is about 260 requests: three to four days of allowance on one Model. Three consequences, none of them a schedule:

1. **Live recording works first.** The walking skeleton exists so the daily allowance is being used from the first day.
2. **Smoke tests use a second Model.** If the day-one experiment shows limits are per model, tuning on a second model leaves the benchmark model's allowance intact.
3. **The live pass resumes by design.**

### Decisions made on the project author's behalf

Each can be vetoed now, cheaply:

1. A separate repository at `C:\dev\flakedx`.
2. TypeScript, zero runtime dependencies, Node's built-in test runner.
3. The reference Agent instead of a proxy (ADR-0002); pinning only opaque tools (ADR-0003).
4. Every experiment after the initial Runs costs no model requests.
5. Named fixed commands instead of a shell.
6. The verdict is decided per failing run; "mixed" is a first-class Attribution.
7. Environment (indirect) requires an Answer split and a Reaction split.
8. A Model verdict always carries its Detection limit and caveats.
9. Offline results are a confusion matrix over many replicates, labelled as a simulation.
10. No numeric accuracy target is promised for the live pass; results are reported with n.
11. The HTML report has no JavaScript.
12. Groq first; Gemini later. The frozen world is not in the spine.
13. ADRs stay proposed until the project author accepts them.

### Threats to validity, carried into the report

- Results describe FlakeDx's reference Agent and small free-tier Models.
- "Model" means nothing in the Environment was shown to differ. It includes anything behind the model API.
- The offline benchmark measures the procedure against the author's own model of each class.
- Sample sizes are small live; every rate carries its interval.
- Twelve failed replays bound the replay pass rate at about 22%, not zero.
- Timing is untested until Paced replay; state outside the sandbox and the time of day are never tested.
- Modification times are not restored.
- A volatile tool can steer a Model without leaving an Answer split, when passing and failing Runs never share a Request key.

### Related work to cite

Causal Agent Replay (arXiv 2606.08275), ReplayRCA (arXiv 2610.41025), CausalFlow (arXiv 2605.25338), AgenTracer (arXiv 2509.03312), Who&When (arXiv 2505.00212), TRAIL (arXiv 2505.08638), AgentDebugX (arXiv 2607.18754), Towards a Science of AI Agent Reliability (arXiv 2602.16666), Behavioural reproducibility in tool-calling (arXiv 2605.28840), OrcaReplay, agrepl (arXiv 2607.16200), tau-bench (arXiv 2406.12045), and the flaky-test literature (DeFlaker, iDFlakies). Identifiers are to be re-checked against the sources before the report cites them.
