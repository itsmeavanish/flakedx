# FlakeDx: attributing the flakiness of an AI agent task to the Model or to the Environment by experiment

Avanish Upadhyay, 26 December 2026. The evidence this report cites was recorded on 25 and 26 December 2026 and is committed under `docs/evidence/`; every number in it is also in `docs/honest-numbers.md`.

## Abstract

An AI agent given the same task passes on some runs and fails on others, and the record of any single run does not say why. FlakeDx is a command-line tool that attributes that flakiness to one of two sources, the Model's decisions or the Environment's responses, by experiment rather than by a model's opinion about a record. It runs the Task k times through its own reference Agent, records every request, response, Action and Observation on a checksum-chained Tape, and then runs experiments that cost no model requests: it restores each Run's final workspace and runs the Verifier again, re-issues each failing Run's recorded Actions with no Model involved, puts each recorded question to the Environment again, and reads from the Tapes whether a failing Run was answered differently from passing Runs and then acted differently. Every verdict carries its basis. A Model verdict names what varies, does not assign blame, and is printed with a Detection limit.

The procedure was measured on four seeded Tasks against Policy Models written by the project's author. Across three runs at 20 replicates per Task, 220 Diagnoses, it named the expected Attribution in 208, and each of the twelve misses was a draw in which no Run failed, which it reported as not flaky. Those numbers are a regression test against the author's own model of each class, not an accuracy on real Models. On a real Model there are three live Diagnoses of two Tasks: one with a flaky Verifier, Environment (direct), as expected; and a control whose Model decides differently from one Run to the next, Model, as expected. The report states what each result does and does not show. It also records the faults the work exposed in the measuring apparatus itself, one of them a flake caused by the reference Agent, and the eighteen findings of an independent review of the procedure, fifteen of them fixed before this was written.

## 1 Introduction

### 1.1 The problem

A developer gives an AI agent a task and it passes 7 times in 10. Nothing tells them why. Tracing tools show one run; they cannot say whether the next run will differ, or what makes it differ. The best-known tools that attribute a failure ask a model to read a record and name the failing step [2, 3]. That is an opinion: it cannot be checked, it costs tokens, and it has the judging model's blind spots. A newer group attributes by intervention instead, changing a step of the run and executing forward again [7–10]; section 2 says where FlakeDx stands beside them. So teams rerun failures and hope, without knowing whether to fix the Environment (a flaky test, a tool that answers differently each time, a random verifier), the prompt or the Model, or nothing at all.

### 1.2 Why it is hard

A flake is a difference between runs. One run's record cannot show a difference, however complete it is.

Two sources of variation are entangled. The Model decides what to do from what the Environment last said. When an opaque tool answers the same question with different content, a Model can do the right thing with a wrong answer, and the final workspace then looks like the Model's mistake. Section 4.1 describes a Task built on exactly that.

The judge is the weak point of the obvious solution. A model asked "which step failed?" produces an answer that cannot be checked against anything, and the obvious way to check it is to ask another model.

Measurement costs requests. The free tier of the one provider used here allows about 100 requests a day [1]. Because the daily allowance binds, the plan's design goal is few requests, not fast ones.

### 1.3 What FlakeDx does differently

FlakeDx refuses to let a model judge. Its first decision record (ADR-0001) is that every claim it makes must be the measured result of a controlled experiment: a verdict that did or did not reproduce, Actions that passed or failed when re-issued, answers that did or did not differ when a question was repeated. The Model under test never comments on its own failures, and no second model grades a Tape.

The price of that position is control. To hold one source of variation still while the other is allowed to move, FlakeDx must own the loop that alternates between the Model and the Tools. So it ships its own reference Agent and records natively, rather than proxying an existing harness (ADR-0002). The consequence is stated on every report: a Diagnosis describes FlakeDx's reference Agent and no other agent.

### 1.4 Contributions

1. A diagnosis procedure, expressed as a pure function from persisted experimental results to a Diagnosis, with a verdict for each failing Run and an Attribution for the Task (section 3).
2. An apparatus that makes those experiments possible: a fresh sandbox for every Sample, snapshots that restore to the byte, a checksum-chained Tape, a reference Agent that never retries or repairs a Model decision, and an error taxonomy in which the apparatus's own failures are Voids and are never counted as the Model's (section 3.2).
3. A benchmark of four seeded Tasks, each with a Policy Model and a known expected Diagnosis, and an offline benchmark that scores Diagnoses against those expectations with intervals (section 4). Four recorded runs are committed: one at N = 1 per Task and three at N = 20, 220 Diagnoses between the three at N = 20.
4. Three live Diagnoses of two Tasks on a real Model (sections 5.1 and 5.3), reported with what they do not show, and the experiment that found a defect in the reference Agent (section 5.2).
5. The negative results, kept rather than smoothed over: draws the procedure cannot read, a cost line that was not true, a test of the project's own that failed once and was not diagnosed, and the eighteen places an independent review found the procedure saying more than it measured (section 5.5).

### 1.5 What this report does not claim

It does not claim an accuracy on real Models. The live evidence is three Diagnoses of two Tasks. The offline numbers measure the procedure against models of behaviour that the same author wrote as wrote the procedure. It does not claim anything for any agent other than FlakeDx's reference Agent. The first live Diagnosis was recorded under the reference Agent's first profile, a1, which was later found to have a defect; the other two were recorded under a2, the profile the repository ships.

## 2 Related work

The works below are the ones the plan names (`.scratch/flakedx-v1/spec.md`, "Related work to cite"). Their identifiers, titles and venues were checked against arXiv, OpenReview and Crossref on 26 December 2026; where a page could not be opened, the entry rests on an index and on a second source.

**Failure attribution by model judgement.** Who&When [2] and TRAIL [3] ask a model to read a record of a run and name the failing step, and AgentDebugX [4] does so in its attribution step, beside detecting, recovering and re-running. That is the approach ADR-0001 sets aside: the answer is an opinion, it costs tokens, and it inherits the judging model's blind spots. FlakeDx replaces the judgement with experiments whose results a reader can re-run.

**Failure attribution by intervention.** Causal Agent Replay [7], ReplayRCA [8] and CausalFlow [9] are the nearest work to this one, and AgenTracer [10] builds its training data the same way. Each changes a step of the run, an action swapped or a do-operation applied, executes forward again and measures how the Outcome moves. These are experiments, not judgements, and the position of ADR-0001 is theirs. The difference is which side is held still. They vary the Agent's decisions and measure the Outcome. FlakeDx holds the decisions exactly as the Tapes recorded them and moves the Environment under them, which is the only way to ask whether a Verifier, a tool's answer or the Environment's own state was what varied.

**Recording and replaying agent harnesses.** OrcaReplay [5] records third-party harnesses, among them Claude Code, Codex CLI and opencode; its replay still executes the recorded tool calls for real. agrepl [6] is a transport-layer proxy that records an agent's HTTP and LLM traffic and replays it offline; it was evaluated on five small workloads and captures network I/O only, not a harness. FlakeDx therefore does not compete on recording: it needs control of the loop more than it needs breadth of harnesses (ADR-0002).

**Reliability and reproducibility of agents.** Towards a Science of AI Agent Reliability [11] defines consistency as behaving the same across runs, and "How Consistent Are LLM Agents?" [12] measures whether the same agent picks the same tools, in the same order, with the same arguments, when invoked twice. Both are model-side. FlakeDx asks the next question: whether a difference between runs is the Model's doing or the Environment's.

**Benchmarks for tool-using agents.** tau-bench [13] measures whether an agent completes a task, and introduces pass^k, a consistency metric over repeated trials. FlakeDx is not a benchmark of that kind: its Tasks are small and built so that the cause of any flakiness is known in advance, and what is scored is the Diagnosis.

**Flaky tests.** DeFlaker [14] and iDFlakies [15] are named for the literature on tests that pass and fail on the same code. The vocabulary of this project follows it: a Task is flaky when repeated Runs produce different Outcomes.

## 3 Method

### 3.1 Terms

A **Task** is a reproducible unit of work for an agent: an instruction, a starting workspace, the Tools the agent may use, and the way success is judged. The **Verifier** is the part of a Task that judges a finished workspace as a pass or a fail; that judgement is the **Outcome**. The **Agent** reads the instruction, consults the **Model**, and invokes Tools until it decides the Task is finished. The **Environment** is everything outside the Model that the Agent interacts with: the workspace, the Tools and the Verifier.

One execution of a Task by the Agent in a freshly prepared Environment, with everything observed during it, is a **Run**. A **Step** is one decision by the Model together with the Actions it requested and the Observations they returned. The record of one Run is its **Tape**: an append-only, checksum-chained event log. It detects accidental corruption; it is not a cryptographic proof.

A **Tool** whose result follows entirely from the workspace, such as reading or writing a file, is a workspace tool. A Tool whose result cannot be derived from the workspace alone, such as running a command or calling a network service, is an **opaque tool**. Only opaque tools can be volatile.

There are two **Factors** behind a Run's Outcome: the Model's decisions and the Environment's responses. A Factor is **pinned** in an experiment when it is reproduced from the Tapes of earlier Runs, and **live** when it happens again for real.

### 3.2 The apparatus

**Tasks are directories.** A manifest gives the instruction, a workspace template, the workspace tools enabled, the named commands, the Verifier, a base Draw seed, an optional expected Diagnosis and an optional Policy Model. The Model never supplies shell text: an opaque command is named, fixed and declared by the Task, and the Agent chooses which command to run, never what it contains.

**Every Sample gets a fresh sandbox.** A Sample is one execution of a Task, whether an original Run or part of an experiment. The workspace is copied from the template for each one. Paths are confined to the sandbox, with Windows-specific cases handled: alternate data streams, reserved names, trailing dots, junctions and case. Snapshots of file paths and content hashes are taken at the start, before and after every opaque call, and at the end, and a restore makes the sandbox equal to the snapshot. Modification times are not restored, and the report says so.

**Time and randomness are injected.** Nothing reads the system clock or `Math.random`. Each Sample has its own Draw seed, recorded on its Tape; a named command, a Verifier or a task tool receives a fresh one for every invocation through the child-process contract. Child processes receive an allowlist of operating-system variables and never an API key.

**The Tape.** Every event is `{ seq, prev, hash, t, step, kind, data }`: `hash` is the SHA-256 of the event's canonical JSON and `prev` is the previous event's hash. Every hash is rechecked on read. Steps are derived from the events, not stored.

**The reference Agent.** The loop executes one Model decision at a time, in the order given, and never retries, repairs or reorders a decision. A decision that cannot be executed is a Malformed decision: it is returned to the Model as an error Observation, recorded on the Tape, and the Step counts. A generation the provider itself refused counts as one, because the request was sound and the Model's output was not usable. The Agent's fixed behaviour, its **Agent profile**, is versioned and recorded on every Tape. Profile a1 resent the provider's assistant message whole, its `reasoning` field included; profile a2 does not resend that field (section 5.2).

**What the apparatus cannot complete is a Void.** A transport failure, an unreadable response or a response cut off by a length limit makes the Sample a Void. A Void has no Outcome, is never counted, and is replaced. Three consecutive Voids while collecting Runs abort the Diagnosis.

**The report.** A Diagnosis is written as JSON, as Markdown and as one HTML file with no JavaScript and no external asset. Model and tool text is escaped for its context, so the page is safe to open whatever a tool printed. Appendix B shows the HTML report of one offline Diagnosis.

### 3.3 The procedure

The procedure is a pure function from persisted experimental results to a Diagnosis, so every row of every table below is unit-tested without running anything.

**Stage 0, Reproduce (costs model requests).** Collect k valid Runs; k defaults to 10 and the live pass uses 8. Let f be the number of failing Runs. If f is 0 the Task is not flaky at k; the report gives the exact one-sided upper bound on the unseen failure rate and stops. The Model is never asked why.

**Stage 1a, Re-verify (no model requests).** For every Run, passing and failing, restore the final workspace and run the Verifier five more times, each from a fresh restore and a fresh Draw seed. The workspace is pinned and the Verifier is live. A Run is verifier-unstable when its original verdict and its five repeats are not all equal.

**Stage 1b, Re-execute (no model requests).** For each failing Run, re-issue its recorded Actions in order on a fresh sandbox, with the Environment live and no Model, twelve times. The Model's decisions are pinned and the Environment is live. If any replay passes, the Run's Actions can succeed and the Environment decided its Outcome. If none passes, the report gives the exact bound on the replay pass rate.

**Stage 2, Probe and pool (no model requests).** Probe every Request key on a failing Run's path and up to thirty others: restore the state the question was asked in and execute the tool live, twenty times on failing-path keys and five elsewhere. Pool each key's live answers with every answer recorded for it on any Tape. Two answers are equal when their canonical forms and the workspace states they produced are equal; the canonical form masks timestamps, durations, identifiers, paths and any field the Task declares volatile. A key is **intermittent** when its answers include both an error and a success, **semantic** when they differ materially, **cosmetic** when only the raw text differs, **stable**, or **unprobed**.

**Steering evidence (from the Tapes, no requests).** For each failing Run and each material key on its path, an **Answer split** exists when a passing Run asked the same Request key and recorded a materially different answer. A **Reaction split** exists when the failing Run's next Action differs from the next Action of every passing Run that asked that key. The Step is **steered** when both exist. If no passing Run asked the same key there is nothing to compare with.

**Verdict, per failing Run.** The first row that matches wins.

| Condition | Verdict |
| --- | --- |
| The Run is verifier-unstable, or any of its replays passed | Environment (direct) |
| A material key on its path is steered | Environment (indirect) |
| Otherwise | Model |

**Attribution for the Task.**

| Situation | Attribution |
| --- | --- |
| f = 0 | not-flaky |
| Every Run failed and no failing Run has an Environment verdict | systematic |
| Every failing Run has the same verdict | That verdict |
| Failing Runs have different verdicts | mixed, with the counts |
| Stopped before a verdict was possible | undetermined |

**What a Model verdict carries.** It names what varies and does not assign blame. Beside it, always: the Detection limit computed from the number of replays, live probes and recorded answers at the failing Run's keys; every volatile key on the path that was not shown to steer, and why; every cosmetic key on the path; the unprobed keys; and the limits of the method. Since the failure of the live control (section 5.3) it also names the earliest Step at which the failing Run differs from every passing Run that reached it, and says that this is a difference and not a demonstrated cause.

**What an Environment (indirect) verdict carries.** One caveat: its steered Step is observed on the Tape and not tested. The Frozen world, in which the Model decides afresh while opaque Tools answer from the Cassette, is the experiment that would test it, and it does not exist in this version.

**Deciding step, per failing Run.** For a Run that is verifier-unstable there is none: the Verifier was the difference. For a Run one of whose replays passed, it is the earliest Step whose material difference from the Run appears in every passing replay and in no failing replay. For a steered Run it is the earliest steered Step. For a Model verdict none is found in this version; a Transplant, which forks a failing Run and substitutes a passing Run's Step, is what would make such a claim testable, and it is a later tier.

**Cost.** The cost lists every Model request and token and the time every Sample took, all stages alike. What cannot be counted is named in words beside the cost and never folded into a number that reads as the whole.

### 3.4 Statistics

Confidence is 95% throughout. A proportion carries Wilson's score interval. One exact one-sided bound function is used for every bound in the report: with 12 failed replays the replay pass rate is at most 0.2209, and with 6 Runs all passing the unseen failure rate is at most 0.3930 (with 8, 0.3123). The Detection limit is the smallest rate of Environment misbehaviour that a number of repetitions would still have missed: `1 - 0.5^(1/n)` is missed half the time and `1 - 0.05^(1/n)` in 19 of 20 Diagnoses. Over 20 repetitions those are 0.03406 and 0.13911. There is no early-stopping rule.

### 3.5 Why no model requests after Stage 0, and what it buys

A Run of at most five Steps costs at most six requests, so Stage 0 at k = 8 costs about 48 requests before replacements. Everything after it runs on the Tapes and in sandboxes. Three things follow.

The cost of a Diagnosis is known before it starts, and is bounded by Stage 0.

The experiments can be repeated for nothing. A Diagnosis that stops on the daily allowance resumes without repeating a finished Run, and a stage whose record is not trusted runs again at no request.

The verdict does not depend on a judge. It is decided by the table in section 3.3 from results that a reader can recompute from the committed files.

What it does not buy is coverage. The experiments only re-ask questions the Model already asked; a Model made to decide again might ask something new. Timing is not tested, because the replays run back to back and Paced replay does not exist in this version. And a Model verdict is a residual: it says that nothing in the Environment was shown to differ, within a Detection limit that it prints.

### 3.6 Design decisions and their trade-offs

**Diagnose by experiment, never by model judgement (ADR-0001).** Given up: fluent explanation. A Model verdict cannot say why the Model did what it did; it can say where the Run differed and what was not shown. Bought: every claim is a measurement, and FlakeDx can report "not shown" and a Detection limit instead of inventing a cause.

**The reference Agent instead of proxying harnesses (ADR-0002).** Given up: the ability to diagnose anyone's real agent. Bought: control of the loop, so that one Factor can be pinned while the other is live, and so that every decision is recorded where it is made. The cost is not hypothetical. The reference Agent is part of the apparatus, and in this project it caused a flake of its own (section 5.2). Every report names the Agent profile it describes.

**Pin only opaque tool responses; rebuild state from snapshots (ADR-0003).** Given up: a fully pinned Environment, in which even file reads would be served from a recording. Bought: real state bugs stay visible, because workspace tools always execute against the real sandbox; and a flaky Verifier stays visible in every experiment, which is how it gets recognised. The cost: a frozen world can still surprise a Model with a question it never asked before.

The three records carry the status `proposed`: by the plan, they stay so until the project's author accepts them.

## 4 Benchmark design

### 4.1 Seeded classes

A Seed is a cause deliberately built into a Task so that the correct Diagnosis is known in advance. The plan defines six Seeded classes; the first four exist.

| Class | Seed | Expected Attribution | Expected Deciding step | Built |
| --- | --- | --- | --- | --- |
| Flaky Verifier | The Verifier fails a correct result at random | Environment (direct) | None | yes, `flaky-verifier-a` |
| Intermittent tool | A named command errors on about 30% of calls and the Verifier requires what it produces | Environment (direct) | That command's call | yes, `intermittent-tool-a` |
| Model stochasticity (control) | None: a deterministic Task the Policy Model gets right about 70% of the time | Model | None | yes, `model-stochastic-a` |
| Volatile steering | An opaque tool answers the same question with different content and the policy acts on the answer | Environment (indirect) | That tool's call | yes, `volatile-steering-a` |
| Model plus bystander (control) | Model stochasticity plus a volatile tool the policy ignores | Model | None | no |
| Systematic defect | An opaque tool deterministically hides information the task needs | Systematic | None | no |

Each Task is small, at most five Steps. In the Intermittent class a failing Run's Actions are sufficient to pass; only the Environment's response decides. In the Volatile class the volatile call happens before any Action changes the workspace, so that passing and failing Runs share a Request key and can be compared.

The Volatile steering Task shows why the two Factors are hard to tell apart. Its opaque tool stands for a package registry that a stale replica sometimes answers; both answers are successes, and only the recommended version differs. The Policy Model asks once and writes the version it was told. On a failing workspace the Verifier says `expected 4.21.0, found "4.19.2"`: read the workspace alone, and the Model pinned the wrong version. Read the Tape, and the Model did the right thing with the answer it got.

### 4.2 The control that can fail

`model-stochastic-a` is the control. Its Environment is deterministic: its tools answer the same question with the same text and its Verifier judges the same workspace the same way. Its Policy Model reads two files and writes their product, and on about three Draw seeds in ten it writes a plausible wrong product instead, taking the first rate listed rather than the rate of the method the order names. The only thing that can vary a Run's Outcome is the Policy Model's own draw.

It is the only control that can fail. A procedure that blamed the Environment for everything would call this Task Environment, and the benchmark would show it.

### 4.3 Policy Models, and the circularity they carry

A Policy Model is a fake Model, supplied by a Task, that behaves by a fixed rule with recorded randomness. It is the Task author's statement of how a Model behaves in that class. The offline benchmark measures the procedure against that statement. The author of each Policy Model is the author of the procedure, and wrote both from the same understanding. The offline numbers therefore say that the procedure reads four models of behaviour as their author expected. They are a regression test at scale. They are not an accuracy on real Models, and no sentence in this report calls them one.

### 4.4 The offline protocol

`flakedx bench offline` walks the seeded directory and runs every seeded Task N times, each replicate a complete Diagnosis at the defaults (k = 10, twelve Scripted replays, 20 and 5 Probe repetitions) on fresh Draw seeds from the system's random source, so each run is one draw and not a fixed seed. `flakedx bench report` reads the result files and nothing else, and prints a confusion matrix of expected against actual Attribution with intervals, the Deciding step agreement, and the cost.

A replicate is scored only if its Diagnosis reached the stage it was asked for. It is correct when its Attribution equals the manifest's expectation. That rule has a consequence the record keeps in view: a replicate in which every Run passes reads `not-flaky`, and is scored incorrect against any expectation. For a Task seeded to fail three Runs in ten, ten passes in a row has probability `0.7^10`, 2.8% at k = 10. No procedure can call a flake it never sees, so the score is a floor for that reason alone. The benchmark does not correct for it, and section 5.4 lists every such replicate.

### 4.5 The live protocol

The live pass uses Groq's free tier and the Model `openai/gpt-oss-20b`. Each Task is tuned before it is recorded: a tuning look is Stage 0 only, at about five requests a Run. A Task is recorded at k = 8, every stage, under a request budget, only if its pass rate sits strictly between zero and one; otherwise the attempt and the adjustment go in the devlog and the next setting is measured. The Diagnosis directory is committed as evidence after a scan for secrets and account identifiers.

## 5 Results

Every number in this section is in `docs/honest-numbers.md`, and the raw artifacts are under `docs/evidence/`. Appendix A gives the command that regenerates each table.

### 5.1 Live, real Model: a flaky Verifier

The first live Diagnosis ran `flaky-verifier-a` eight times against `openai/gpt-oss-20b` on Groq's free tier, under Agent profile a1. The Task is a one-step file write. The Verifier is seeded to fail about 30% of the time.

| Measure | Value |
| --- | --- |
| Runs | 8 (0 Voids) |
| Passed / failed | 5 / 3 |
| Observed failure rate | 0.375 (interval 0.137 to 0.694) |
| Verifier verdicts that did not reproduce | 6 of 8 Runs (3 failing, 3 passing) |
| Failing Runs whose Actions passed when re-issued | 3 of 3 (10 of 12 replays each) |
| Attribution | Environment (direct), 3 of 3 failing Runs |
| Deciding step | None: the Verifier was the difference |
| Expected | Environment (direct), no Deciding step |
| Cost | 16 requests, 4,501 tokens, 91 s |

What this shows: the method working end to end on a real Model for one cause of flakiness, with the expected answer, for 16 requests of a daily allowance of about 100.

What it does not show: accuracy. One Task, one Diagnosis, n = 1. The Diagnosis is itself a random draw: with 8 Runs and a Verifier that fails about 30% of the time, a failure rate of 0.375 is consistent with the seed. The Model was not challenged: the Task is a one-step file write, so the result says nothing about how FlakeDx behaves on a hard task. That is why the control Task matters (section 5.3).

Two details are worth more than the headline. Three passing Runs were unstable too: re-checking only the failing Runs would have reported a smaller problem than exists. And the replay pass rate is 10 of 12 per Run against a Verifier seeded at about 30% failure; twelve is a small number, and the interval on 10 of 12 is wide.

The Diagnosis is committed under `docs/evidence/live-2026-12-25-flaky-verifier-a/`, and its Tapes say `a1`.

**Recorded again under a2, 26 December 2026.** The same Task, another draw, under the profile the repository ships, from one `flakedx bench live` command that recorded the control too.

| Measure | Value |
| --- | --- |
| Runs | 8 (0 Voids) |
| Passed / failed | 5 / 3 |
| Verifier verdicts that did not reproduce | 7 of 8 Runs (3 failing, 4 passing) |
| Failing Runs whose Actions passed when re-issued | 3 of 3 (9, 7 and 8 of 12 replays) |
| Attribution | Environment (direct), 3 of 3 failing Runs |
| Expected | Environment (direct), no Deciding step |
| Cost | 16 requests, 4,472 tokens, 204 s |

The counts are the a1 recording's by coincidence. The Verifier accepted each failing Run's workspace in 3 or 4 of its 5 re-checks, the direction the seed is built for. The evidence is under `docs/evidence/live-2026-12-26/flaky-verifier-a/`.

### 5.2 A defect in the reference Agent, found by experiment

Tuning the live control Task produced a refusal rate that depended on which turn it landed on. Under profile a1, three of six Runs of the control's first candidate had a generation refused by the provider on their second turn, and all three recovered and passed. With an earlier aborted Diagnosis that made 4 refusals in 7 second-turn requests, and none in 27 requests at any other turn.

A rate that depends on the turn is not noise. The reference Agent resent the provider's assistant message whole, its `reasoning` field included, so the question was whether the project's own request caused the refusals. One canned second-turn request was sent over and over, one request per trial, the Model sampled afresh each time, alternating between two shapes of the history.

| Arm | History sent | Refused | Rate (95% Wilson) |
| --- | --- | --- | --- |
| A | as profile a1 sent it, `reasoning` included | 5 of 9 | 0.5556 (0.2667 to 0.8112) |
| B | the same request, without `reasoning` | 0 of 9 | 0.0000 (0.0000 to 0.2991) |

The arms alternated in time, so a deploy at the provider would have fallen on both alike. Under the null, all five refusals landing in arm A has probability 1/68.

What this shows: resending the `reasoning` field is what provoked the refused generations seen in the Runs. The decision that followed is profile a2, which never resends the provider's reasoning; the reasoning is kept on the Tape.

What it does not show: the size of the difference, because nine trials per arm is small and the intervals are wide and overlap slightly at their ends; why it is the second turn and never a later one, since under a1 the later turns carried the same field and were refused 0 times in 21; and anything about other providers. The run stopped at 19 of the 30 allowed requests, on a per-minute rate limit, between trials, so both arms have exactly nine.

That a2 holds in the real Agent loop was then measured: over 24 requests in 5 Runs of the control's second candidate, no generation was refused, the second turns included.

What this nearly was: without the experiment, the live control would have been a Task made flaky by FlakeDx's own Agent and reported as the Model's doing. Two things caught it. The clustering on one turn was visible only because the Tape keeps every Step. And "a Model verdict names what varies, not blame" had been written into the method before any of this happened; here what varied was on the project's own side of the line.

### 5.3 The live control

The control Task, `control-live-a`, is a pricing Task with traps, meant to sit at the edge of what the Model can do: three files to read, a total with packs, a note line and a discount. Each setting of its difficulty knob was measured before the next was written. The measurements below were stopped after Stage 0, as tuning looks are: none is a Diagnosis.

| Setting | Profile | k | Passed | Cost | Reading |
| --- | --- | --- | --- | --- | --- |
| A backordered line, a repeated SKU, a discount just missed, waived shipping | a1 | 6 | 6 of 6 | 33 requests, 17,141 tokens, 220 s | too easy to be the control |
| Prices per pack, a partial pack billed whole, a note line, the discount crossed | a2 | 5 | 4 of 5 | 24 requests | thin: about one Diagnosis in six would see no failure |
| Shipping per pack, and a second required file | a2 | 6 | 1 of 6 | 27 requests, 15,012 tokens, 180 s | too hard, and by the same slip: every failing Run replied without writing |

The second setting is flaky on its own, from the Model's own decision, and is the one recorded. All five of its tuning Runs worked out the right total, 93.84. The failing Run read the three files, computed the right total, and then replied with it as text instead of writing `total.txt`. A Model-side decision in a deterministic Environment: the control this Task was meant to be. The third setting did not make the Model reason worse: four of its five failing Runs computed the right total, 118.84, and replied with it. It only made the slip likelier, and a Task that fails five in six draws every Run failing about once in four at k = 8, ((5/6)^8 is 0.233), where the Attribution is `systematic`.

**The Diagnosis, 26 December 2026, k = 8, every stage, under a2.**

| Measure | Value |
| --- | --- |
| Runs | 8 valid (0 Voids replaced; 1 Sample discarded unfinished) |
| Passed / failed | 2 / 6 |
| Pass rate | 0.2500 (95% Wilson 0.0715 to 0.5907) |
| Verifier verdicts that did not reproduce | 0 of 8 Runs |
| Failing Runs whose Actions passed when re-issued | 0 of 6 (0 of 12 replays each) |
| Request keys probed | 0: nothing opaque was asked |
| Attribution | Model, 6 of 6 failing Runs |
| Deciding step | None expected, none named. Each verdict names Step 4, a reply with no tool call, where both passing Runs called `write_file` |
| Expected | Model, no Deciding step |
| Detection limit | Over the 12 replays of each Run: a misbehaviour rate below 0.0561 would be missed half the time, below 0.2209 about once in 20 |
| Cost | 38 requests, 19,330 tokens, 232 s |

What this shows: the first live Model verdict, and the first live Task at more than one Step. Seven of the eight Runs computed the right total, 93.84; six of them replied with it as text and never called `write_file`. The Verifier was stable on all eight final workspaces. The six failing Runs' Actions failed on their own in 72 replays. Nothing opaque was asked that could have steered. What is left is the Model's own decision, and each verdict says what it was.

What it does not show: accuracy, because it is one Diagnosis. And three things give it less weight than the table suggests.

- **The tuning measurement was the lucky draw.** The setting passed 4 of 5 when measured and 2 of 8 when it counted. Five Runs could not have told; the two intervals overlap at their ends.
- **The Task's wording invites the slip.** The instruction ends "Then reply with a short summary and no tool calls", and the failing Runs do only that. A control whose failure its own instruction does not invite would be a stronger one.
- **The pass rate is thin for a Model verdict.** At 0.25, a Diagnosis at k = 8 draws every Run failing about once in ten (0.75^8 is 0.100), and the Attribution is then `systematic`, which shows no Model verdict.

The Diagnosis was also interrupted. After seven Runs the provider could not be reached, a transport failure. The benchmark never runs a failed replicate again, so the resume was by hand; it collected the eighth Run, the one that computed a different total, 107.64. A resume never repeats a finished Run, and the discarded Sample's four requests are in the cost while its time is not.

The evidence is under `docs/evidence/live-2026-12-26/control-live-a/`.

### 5.4 Offline, Policy Models

**These results measure the procedure against each Task's Policy Model. They are a regression test at scale, not an accuracy on real Models.** Four runs are recorded: one at N = 1 per Task, on four Tasks; two at N = 20 per Task, the first on three Tasks and the second on four, after the fourth was merged; and a third at N = 20 per Task on 26 December, after an independent review of the procedure (section 5.5) changed what it decides in three places.

| Measure | N = 1, four Tasks | N = 20, three Tasks | N = 20, four Tasks | N = 20, four Tasks, after the review's fixes |
| --- | --- | --- | --- | --- |
| Replicates | 4; 4 scored, 0 not scored | 60; 60 scored, 0 not scored | 80; 80 scored, 0 not scored | 80; 80 scored, 0 not scored |
| Attribution correct | 4 of 4 (100.00%; 95% Wilson 51.01% to 100.00%) | 56 of 60 (93.33%; 84.07% to 97.38%) | 76 of 80 (95.00%; 87.84% to 98.04%) | 76 of 80 (95.00%; 87.84% to 98.04%) |
| `flaky-verifier-a` | 1 of 1 | 20 of 20 (100.00%; 83.89% to 100.00%) | 18 of 20 (90.00%; 69.90% to 97.21%) | 20 of 20 (100.00%; 83.89% to 100.00%) |
| `intermittent-tool-a` | 1 of 1 | 17 of 20 (85.00%; 63.96% to 94.76%) | 19 of 20 (95.00%; 76.39% to 99.11%) | 18 of 20 (90.00%; 69.90% to 97.21%) |
| `model-stochastic-a` | 1 of 1 | 19 of 20 (95.00%; 76.39% to 99.11%) | 19 of 20 (95.00%; 76.39% to 99.11%) | 18 of 20 (90.00%; 69.90% to 97.21%) |
| `volatile-steering-a` | 1 of 1 | not on that tree | 20 of 20 (100.00%; 83.89% to 100.00%) | 20 of 20 (100.00%; 83.89% to 100.00%) |
| Stage 0 | 13 of 40 Runs failed | 177 of 600 failed (29.5%) | 221 of 800 failed (27.6%) | 234 of 800 failed (29.25%) |
| Wall-clock | about 54 s | 13 min 20 s | 17 min 5 s | 23 min 56 s |
| Cost | 100 requests, 1,500 tokens, 6.2 s across Samples | 1,400 requests, 21,000 tokens, 100.4 s across Samples | 2,000 requests, 30,000 tokens, 133.5 s across Samples | 2,000 requests, 30,000 tokens, 1,353.2 s across Samples |

The confusion matrix of the last run, printed by `flakedx bench report` from the result files and nothing else:

| expected \ actual | not-flaky | environment-direct | environment-indirect | model | Correct (of the row) |
| --- | --- | --- | --- | --- | --- |
| environment-direct | 2 | 38 | 0 | 0 | 38 of 40 scored (95.00%; 95% Wilson 83.50% to 98.62%) |
| environment-indirect | 0 | 0 | 20 | 0 | 20 of 20 scored (100.00%; 95% Wilson 83.89% to 100.00%) |
| model | 2 | 0 | 0 | 18 | 18 of 20 scored (90.00%; 95% Wilson 69.90% to 97.21%) |
| All | 4 | 38 | 20 | 18 | 76 of 80 scored (95.00%; 95% Wilson 87.84% to 98.04%) |

**The last run moved no headline, and that is no clean bill for the fixes.** 76 of 80 again, the second run's total by coincidence, and the four misses are again all-pass draws. The review's findings turn on inputs none of the seeded Tasks has: a Step with two Actions, a Run cut off at its Step limit, a Verifier that passes wrong work. This benchmark could not have caught them, and did not. Each fix is pinned by a test built on that input.

**Every replicate off the diagonal is one reading.** Ten Runs, ten passes, Stage 0 the last stage, `not-flaky`, with the unseen failure rate at most 0.2589. Across the three runs at N = 20 there are twelve: 8 of 120 expected Environment (direct), 0 of 20 expected Environment (indirect), and 4 of 60 expected Model. Expected: an Attribution. The procedure cannot call a Task flaky when every Run passes, and it did not.

**There were more of them than three in ten predicts: about twice.** Twelve seen in 220 replicates (5.45%; 95% Wilson 3.15% to 9.29%) against 6.2 expected at the Tasks' design rate and 6.9 at the failure rate observed. Two checks were made on the first 140, neither conclusive at that size: the count of failures per replicate fits a binomial (dispersion 1.09 on 133 degrees of freedom), and the Draw seed generator was simulated directly, 200,000 groups of ten child seeds on five seeds, with an all-pass share of 2.80% to 2.88%. A third check, reported in the devlog, found no difference between Draw seeds from a fresh stream and from a long one. No dependence was found and none is ruled out. At N = 100 per Task the two rates are about 3 against about 6, which a run at that size can tell apart.

**No replicate was given the wrong cause.** Wherever a Run failed, the Attribution was the expected one: 112 of 112 for Environment (direct), 40 of 40 for Environment (indirect), 56 of 56 for Model. The Deciding step agreed in all 94 replicates in which both the Task and the Diagnosis name one. `volatile-steering-a` was never read `systematic`, the draw that needs every Run answered by the stale replica: `0.3^10`, 6 in a million.

**A run at N = 1 says almost nothing.** Per Task, n is 1. The interval on 1 of 1 is 20.65% to 100%: the run is consistent with a procedure that is right one draw in five. Pooled, 4 of 4 gives 51.01% to 100%. It is kept in the record because it is what a first run looks like.

What these results do not show: that the procedure works on real Models, which the Policy Models are not; that it works on Tasks with more than one cause at once, on more than five Steps, or on any cause other than the four seeded; and whether the all-pass excess is chance, because 220 replicates cannot say.

### 5.5 What was got wrong

The devlog keeps each of these as it happened. They are summarised here because a measuring instrument's own faults are results.

**The first live run voided three Samples in a row.** The provider's Model answers a tool call with no `content` key, where OpenAI always sends `content: null`. The parser required one. Three Samples became Voids and the guard aborted the Diagnosis, exactly as the taxonomy says. The local-server tests could not have found this, because every stub body was written by hand. Four live requests bought the fixture that pins the real shape.

**A refusal the provider made was misfiled, in the direction that hides things.** The provider refused a generation whose tool name carried a channel marker, with HTTP 400. FlakeDx filed it as an apparatus failure: "the provider refused a request this apparatus built". The request was well formed; what failed validation was what the Model generated. The error table had assumed a 400 means our request was bad. It does not always. It is now a Malformed decision, returned to the Model, and the Step counts.

**The flake was ours.** Section 5.2.

**The cost line said "all Samples" and counted the Runs.** A Diagnosis's cost was built from Stage 0's directory alone. The re-checks of stage 1a and the replays of stage 1b were counted nowhere. The cost now covers every Sample, names what cannot be counted, and says "across all Samples" only while nothing is missing.

**The procedure said more than it measured, in eighteen places.** Before this report was written the procedure was reviewed from outside, by a separate agent session given the code and that one brief. Two verdict rules were wrong: a Reaction split counted an Action the Model had requested before the answer existed, and a Verifier that passes wrong work was reported in the words of one that fails good work. Two reports described experiments that had not run: a Stage 1a that could restore no workspace printed "the Verifier is stable", and Stage 2 printed a limit over repetitions that never happened. A Detection-limit sentence read as the opposite of its meaning, and a Model verdict's limit counted each replay twice. A resume could pool the Runs of two Agent profiles under one Attribution, and trusted a replay record over the Tape beside it. Two of the faults were in the test suite's own fixtures, which is why the suite could not see them. Fifteen are fixed. For the lenient Verifier the claim was corrected and the reviewer's proposed rule was not adopted. Three are open, and section 6 says which.

**The benchmark's result file disagreed with its own summary.** The live control was interrupted by a transport failure and resumed by hand. The next `bench live` then reported it "complete; correct 1 of 1 scored", and left its result file saying "0 scored, 1 not scored" with the failure still named, because the file was written only after a replicate ran. `bench report` reads the file. It is written now whenever nothing ran and a replicate finished by hand is complete on disk, with a test.

**An Environment (indirect) verdict carried no caveat**, though its whole claim is read off the Tape. Every one now carries the caveat in section 3.3.

**A Model verdict could only say "Model".** The live control's one failure was a Run that had worked out the right total and said it instead of writing the file, and the report could not say so. It now names where the Run differed.

**One test of the project's own failed once and was not diagnosed.** In one full run of the suite, with three agents each running a suite in another worktree at the same time, a test that had passed on every run before failed: "a generation the provider refuses reaches the loop as the Model's own malformed decision". It passed three times alone and in two further full runs. Which assertion failed was not captured, so the cause is not known; the likeliest is a real timer in a test that races a local socket under load. It is recorded because "it passed when I ran it again" is exactly the evidence this project exists to refuse.

**The HTML report has not been looked at by a person.** It has been rendered by two Chromium browsers and read as screenshots by the agents that built it. No human has looked at the page at the time of writing.

## 6 Threats to validity

**Construct validity: what "Model" means.** A Model verdict means that nothing in the Environment was shown to differ between passing and failing. It includes anything behind the model API, and it includes the reference Agent's own behaviour, as section 5.2 shows: a Model verdict would have blamed the Model for what the Agent's profile caused. A Model verdict names what varies. It does not assign blame, and the sentence that says where a Run differed is a difference, not a demonstrated cause.

**Internal validity: the apparatus is part of the measurement.** The reference Agent, its profile version and the provider's decoding sit between the Model and the Tape. The first live Diagnosis was recorded under a profile later found defective, and it stays in the repository labelled a1. The same Task was recorded under a2 on 26 December and agreed.

**Internal validity: three findings of the review are open.** A bound printed to four places is rounded to the nearest, so it can sit up to 0.00005 below itself, in the tool's favour. A failing replay that fails *differently* from its Run defeats a separating set. And a Deciding step by the replay route names every Action of its Step, where one by the steered route names the Action whose answer differed.

**Construct validity: the live control is thin, and its wording invites its failure.** It passed 2 of 8, with an interval from 0.07 to 0.59, and its instruction ends by asking for a reply with no tool calls, which is what its failing Runs gave. The procedure's verdict on it is right, and the Task is a weaker demonstration of a Model verdict than a control whose failure no instruction invites would be.

**Internal validity: the Draw seed generator.** All-pass replicates appeared about twice as often as independence predicts (section 5.4). Three checks found no dependence, and none is conclusive at this size.

**Internal validity: the offline score is a floor.** A replicate in which every Run passes is scored incorrect against any expectation. At k = 10 and a Task that fails three in ten that is 2.8% of replicates by design, and 12 of 220 were seen. None is corrected for.

**External validity: one Agent, one Model, one provider, small Tasks.** Results describe FlakeDx's reference Agent and a small free-tier Model on Groq. Tasks have at most five Steps and one opaque tool. Each seeded Task carries one Seed, so the `mixed` Attribution is exercised by the procedure's table-driven tests and by no seeded Task. Nothing is known about other harnesses, other Models, other providers' reasoning fields, multi-agent systems or parallel tool calls.

**External validity: the benchmark measures the author's own models.** Each Policy Model was written by the author of the procedure, from the same understanding. The offline result says the procedure reads those models as their author expected.

**Conclusion validity: the samples are small.** The live evidence is three Diagnoses of two Tasks. The turn-2 experiment has nine trials per arm. The offline benchmark has 20 replicates per Task in each of its runs. Every rate in this report carries its interval, and several of those intervals are wide.

**Conclusion validity: what twelve replays bound.** Twelve failed replays bound the replay pass rate at about 22%, not at zero. A Model verdict's Detection limit says the same thing from the other side.

**Construct validity: steering is observed, not tested.** An Environment (indirect) verdict rests on a correlation across two Runs with different Draw seeds: a different answer and a different next Action together. Nothing made the Model decide again on the same answers. The Frozen world that would is a later tier, and every such verdict carries the caveat.

**Construct validity: what is never tested.** Timing is untested until Paced replay exists. State outside the sandbox and the time of day are never tested. Modification times are not restored by a snapshot. A volatile tool can steer a Model without leaving an Answer split, when passing and failing Runs never share a Request key. And when every Run gets the same wrong answer there is no passing Run to compare a failing Run with: the Attribution is `systematic`, each verdict is Model, and each caveat names the volatile key as not shown to steer.

**Reproducibility: what is and is not on the record.** The offline tables are regenerated from committed result files. The Diagnosis directories of the offline runs were not kept: for four Diagnoses that was 3.2 MB and 956 files, most of it sandbox copies. The cost lines in the offline result files were recorded before the cost was made complete and count Stage 0's time only. The duration in a cost line is the time inside Samples, not the wall time: one Diagnosis took 58 s by the clock for 19 s of Tape, and where the rest went was not found. The reported timings are one machine's, with other work running beside it.

**Researcher degrees of freedom.** For `volatile-steering-a` the record states that the rule and the tool's name were fixed before any seed was looked at, and that its services seed 1 with k = 6 is the seed and the k the sibling Tasks' tests already used. One fixed-seed draw that does not match its Task's expectation is kept in the record and pinned by a test rather than replaced. The all-pass replicates are listed, not dropped. The ADRs are marked `proposed` and await the author's acceptance.

## 7 Conclusion

FlakeDx answers "is it the Model or the Environment?" for a flaky agent task by experiment, and it says what each answer rests on. The experiments that decide a verdict cost no model requests, which is what makes the method runnable on a free tier of about 100 requests a day. On four seeded Tasks the procedure gave the expected Attribution in 208 of 220 Diagnoses and never named the wrong cause; the twelve misses were draws in which no Run failed. Those figures are a regression test against the author's own Policy Models. On a real Model there are three live Diagnoses of two Tasks, each with the expected Attribution and none expensive: a flaky Verifier, and a control whose Model decides differently from one Run to the next.

The project's most useful result may be the one it did not set out to find. Its own reference Agent made a Task flaky, and would have been reported as the Model's doing, had the Tape not shown refusals clustering on one turn. The method's habit of naming what varies rather than assigning blame is what turned that into a finding about the instrument. The same habit is why the procedure was reviewed from outside before this report was written: eighteen findings came back, and they are in section 5.5 rather than smoothed over.

The next steps are the ones the limits name: Paced replay, so timing can be tested; the Frozen world, so a steered Step can be tested rather than observed; Transplants, so a Deciding step claimed for a Model verdict can be falsified; the offline benchmark at 100 or more replicates per Task, to settle the all-pass excess; a live control whose failure its own instruction does not invite; and the three open findings of the review.

## 8 AI use

The code, the tests and this report were written mostly by an AI coding agent (ZCode, running the GLM-5.4 model by Z.ai), ticket by ticket, from a plan the agent produced with the author. The author directed the work, reviewed each pull request, ran the checks and made the decisions. The full statement is in `docs/ai-use-declaration.md`, and `README.md` says how the project was built. **The author is to confirm this paragraph.**

## References

Checked against arXiv, OpenReview and Crossref on 26 December 2026 (section 2).

1. The free-tier limits of the Groq provider, measured on 2026-12-24 and recorded in `docs/devlog.md`.
2. Zhang, S. et al. Which Agent Causes Task Failures and When? On Automated Failure Attribution of LLM Multi-Agent Systems. ICML 2025. arXiv 2505.00212.
3. Deshpande, D. et al. TRAIL: Trace Reasoning and Agentic Issue Localization. arXiv 2505.08638, 2025.
4. Zhu, K. et al. AgentDebugX: An Open-Source Toolkit for Failure Observability, Attribution, and Recovery in LLM Agents. arXiv 2607.18754, 2026.
5. OrcaReplay [computer software]. Continuum-AI-Corp (the OrcaRouter team), 2026. https://github.com/Continuum-AI-Corp/OrcaReplay. Apache-2.0.
6. Mudasiru, R. Deterministic Replay for AI Agent Systems. arXiv 2607.16200, 2026.
7. Shah, J. Causal Agent Replay: Counterfactual Attribution for LLM-Agent Failures. arXiv 2606.08275, 2026.
8. Canale, J., Soulis, F. ReplayRCA: Measuring Post-hoc Diagnosis and Live Oversight of Agent Failures by Counterfactual Replay. arXiv 2610.41025, 2026.
9. Bonagiri, A. et al. CausalFlow: Causal Attribution and Counterfactual Repair for LLM Agent Failures. arXiv 2605.25338, 2026.
10. Zhang, G. et al. AgenTracer: Who Is Inducing Failure in the LLM Agentic Systems? ICLR 2026. arXiv 2509.03312.
11. Rabanser, S. et al. Towards a Science of AI Agent Reliability. ICML 2026. arXiv 2602.16666.
12. Yagubyan, A. How Consistent Are LLM Agents? Measuring Behavioral Reproducibility in Multi-Step Tool-Calling Pipelines. arXiv 2605.28840, 2026.
13. Yao, S., Shinn, N., Razavi, P., Narasimhan, K. τ-bench: A Benchmark for Tool-Agent-User Interaction in Real-World Domains. ICLR 2025. arXiv 2406.12045.
14. Bell, J., Legunsen, O., Hilton, M., Eloussi, L., Yung, T., Marinov, D. DeFlaker: Automatically Detecting Flaky Tests. ICSE 2018, pp. 433–444. doi:10.1145/3180155.3180164.
15. Lam, W., Oei, R., Shi, A., Marinov, D., Xie, T. iDFlakies: A Framework for Detecting and Partially Classifying Flaky Tests. ICST 2019, pp. 312–322. doi:10.1109/ICST.2019.00038.

## Appendix A. Regenerating every number

All commands run from the repository root, offline, with Node 25. The `*` is
expanded by bash (Git Bash on Windows); in PowerShell or cmd, name the four
result files in its place.

```text
npm ci
node bin/flakedx.ts bench report docs/evidence/offline-2026-12-25-n1/*/result.json
node bin/flakedx.ts bench report docs/evidence/offline-2026-12-25-n20-3-tasks/*/result.json
node bin/flakedx.ts bench report docs/evidence/offline-2026-12-25-n20-4-tasks/*/result.json
node bin/flakedx.ts bench report docs/evidence/offline-2026-12-26-n20-4-tasks/*/result.json
node bin/flakedx.ts bench report --markdown docs/evidence/offline-2026-12-26-n20-4-tasks/*/result.json
node bin/flakedx.ts bench report docs/evidence/live-2026-12-26/*/result.json
```

The first four print the tables of section 5.4 from the result files alone; the confusion matrix in this report is the Markdown the fifth prints, and the sixth prints the live table of two Tasks. The live numbers are in `docs/honest-numbers.md` and are read from `docs/evidence/live-2026-12-25-flaky-verifier-a/`, `docs/evidence/live-2026-12-26/control-live-a/` and `docs/evidence/live-2026-12-26/flaky-verifier-a/` (each a Diagnosis directory, with its result file beside it) and `docs/evidence/turn2-rejection-2026-12-25.txt`. Every Run's Outcome and Draw seed of the offline runs is in the `draws.txt` of each directory.

The report's own page is exported with the same browser that took Figure 1's screenshot:

```text
npm run report:pdf
```

It prints `docs/report/report.pdf` from `docs/report/report.md` through headless Edge or Chrome, with no dependency and no network.

## Appendix B. The HTML report of one offline Diagnosis

![The HTML report of one offline Diagnosis](../report-screenshot.png)

_Figure 1. The HTML report of one offline Diagnosis of the seeded control Task `model-stochastic-a`, under its Policy Model, with k = 6: 4 of 6 Runs passed and the Attribution is Model. No real Model was involved, and the image is a screenshot, not a measurement. The headline carries the pass rate with its interval; each stage states its result and what it shows; the failing Run's verdict carries its basis, its Detection limit, and where the Run differed from the passing Runs._
