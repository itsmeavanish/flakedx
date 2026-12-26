# The two-minute pitch, and the hard questions

Every number below is in `docs/honest-numbers.md` or was printed by the
software from the committed files. Where an answer admits a limit, the limit is
the answer as much as the rest of it.

## The two-minute pitch

About 300 words: about two minutes at a measured pace. The pauses are where the
examiner decides whether to believe the next part.

> An AI agent given the same task passes some runs and fails others. A tracing
> tool shows one run in detail. It cannot say whether the next run will differ,
> or what makes the difference. The tools that try ask a model to read the
> record and name the failing step. That is an opinion. It cannot be checked,
> and it has the judging model's blind spots.
>
> FlakeDx does not ask a model. It runs the task ten times through its own
> agent, recording everything. Then it questions the environment, in experiments
> that cost no model requests. It restores each run's final workspace and runs
> the verifier again. It re-issues each failing run's exact actions with no
> model involved. It asks each question again. And it reads the tapes for
> whether a failing run was answered differently from the passing runs and then
> acted differently.
>
> From those results it decides, for each failing run: the environment, directly
> or indirectly; or the model. Every verdict carries the experiments behind it.
> A model verdict does not assign blame. It says nothing in the environment was
> shown to differ, and it prints the chance that it is wrong.
>
> On a real model there are three live diagnoses of two tasks. In one, eight
> runs, five passed, a flaky verifier, the environment as expected, for
> sixteen requests of a day's allowance of a hundred. In the other, seven of
> eight runs worked out the right total, and six of those answered with it
> instead of writing the file: the model, as expected. Offline, on four seeded
> tasks, two hundred and twenty diagnoses gave the expected answer wherever a
> run failed.
>
> The result I value most is the one we did not look for. Our own reference
> agent was making a task flaky. The tapes showed it, and we fixed the
> instrument.

## The hard questions

### Isn't this just retrying?

Each experiment is a retry with everything else held still, and that is what
makes it an experiment. A retry tells you "it passed the second time". FlakeDx's
experiments each move one thing and no other:

- **Verifier replay.** The same final workspace, with the Verifier run five more
  times. If the verdict moves, the Verifier is flaky, whoever did the work.
- **Scripted replay.** The same recorded Actions, with no Model, twelve times.
  If they pass, the Actions were sufficient and the Environment decided the
  Outcome.
- **Probe.** The same question, put to the Environment again.

A retry that passes is read as "it works now". The live Diagnosis shows why
that reading is wrong. The three failing Runs' Actions passed when re-issued,
so a retry would have gone green; and three of the five passing Runs were
unstable too, so the green was luck. Retrying would have hidden a Verifier
that fails about 30% of the time.

Inside a Run the reference Agent never retries, repairs or reorders a Model
decision. A retry there would change the thing being measured.

### Why should I believe the Model verdict?

Believe it less than the others. The report says so itself: a Model verdict is
the one left when nothing in the Environment was shown to differ, and it is
printed with its Detection limit. In the demo's control, twelve failed replays
and nothing else means a misbehaviour rate of 0.0561 would still be missed half
the time, and 0.2209 about once in 20.

Three things support it, and each has a limit.

**The procedure refuses to claim.** On one draw of the Volatile steering Task
every Run got the same stale answer. There was no passing Run to compare a
failing Run with, so FlakeDx said `systematic`, gave each Run a Model verdict,
and named the volatile key in each caveat as not shown to steer. Nobody bent it
to make the Task look right. The draw is recorded and pinned by a test.

**There is a control that can fail.** `model-stochastic-a` has a deterministic
Environment and a Policy Model that is wrong on about three Draw seeds in ten.
A procedure that blamed the Environment for everything would call this Task
Environment, and the benchmark would show it. In 220 offline Diagnoses no
replicate was given the wrong cause.

**The project's own mistake is the strongest warning.** Under profile a1 a
Model verdict would have blamed the Model for a flake the reference Agent
caused. That is why "Model" includes anything behind the model API, why it
names what varies instead of assigning blame, and why every report names the
Agent profile it describes.

What you do not get: a demonstrated cause. The Transplant that would make a
Deciding step claimed for a Model verdict falsifiable is a later tier, and it
does not exist.

### What does a Model verdict even mean?

Exactly this: nothing in the Environment was shown to differ between passing
and failing Runs.

It does not mean the Model is bad, that the prompt is wrong, or that the
weights are at fault. It names what varies and does not assign blame. It also
says where the failing Run first differs from every passing Run that reached
it: a reply where the others acted, a different Action, a decision that could
not be executed, or the Step limit where the others went on. And it says that
this is a difference, not a demonstrated cause.

The live control shows the kind of thing it names. In six of its eight Runs the
Model read the three files, worked out the right total, 93.84, and then replied
with it as text instead of writing `total.txt`. Each of the six verdicts says
so: Step 4, a reply with no tool call, where the passing Runs called
`write_file`.

It is always printed with its Detection limit and its caveats: what it does not
rule out, key by key.

### Your reference Agent is not my agent.

True, and every report says so: "Results describe FlakeDx's reference Agent
(profile a2), not any other agent."

It is a recorded decision, not an oversight (ADR-0002). To hold one Factor
still while the other moves, FlakeDx must control the loop that alternates
between the Model and the Tools. A proxy over Claude Code or Codex could only
be half-pinned.

The repository is the proof that the distinction matters. Profile a1 resent the
provider's `reasoning` field, and the provider refused 5 of 9 second-turn
generations; without the field, 0 of 9. Profile a2 does not resend it. A
Diagnosis describes one Agent profile, and only that one.

What I claim for your agent: nothing. What transfers is the questions to ask of
it. Is the Verifier stable on this workspace? Do these Actions pass when
re-issued? Does this tool answer the same way twice? An importer for transcripts
recorded elsewhere is a possible later addition, and not this version.

### The numbers are tiny.

They are.

- Live: three Diagnoses of two Tasks, eight Runs each. The control passed 2 of
  8, where its tuning measurement had passed 4 of 5: the tuning draw was the
  lucky one. And its instruction invites the slip it diagnoses.
- The turn-2 experiment: nine trials per arm.
- Offline: 20 replicates per Task, 220 Diagnoses over three runs.

Every rate carries its interval, and several are wide. The live pass rate of
0.6250 runs from 0.3057 to 0.8632; the control's, 0.25, runs from 0.07 to 0.59.
The offline 76 of 80 runs from 87.84% to 98.04%. With 220 replicates and no
wrong cause, such a misreading's rate is anywhere up to 1.4% (95%,
one-sided).

The record does not round in the project's favour. A run at one replicate per
Task, which scored 4 of 4, is kept, with the note that its interval is 51.01%
to 100% and that it is consistent with a procedure that is right one draw in
five. Twelve all-pass replicates are listed, not dropped, where about six were
expected, with the three checks that found no dependence and the statement
that none is ruled out.

What would make the numbers less tiny is already planned and costs no network:
the offline benchmark at 100 or more replicates per Task. The live control
costs about a day of the free allowance, which is why the plan's design goal is
few requests, not fast ones.

### How is this different from tracing and observability tools?

They answer "what happened in this run". FlakeDx answers "what makes runs
differ", which needs several runs and controlled experiments, not a more
complete record of one.

- **The unit is the difference between Runs**, so passing Runs are diagnosed
  with the same experiments as failing ones. Three passing Runs were unstable
  in the live Diagnosis; a tool that looks only at failures would have missed
  them.
- **The claim is a measurement with its basis beside it.** Each verdict lists
  the experiment results that produced it, and each table in the report is
  regenerated from committed files by one command. A record still needs
  someone, or some model, to interpret it.
- **It does not compete on recording.** OrcaReplay already records
  third-party harnesses such as Claude Code and Codex CLI (ADR-0002). FlakeDx
  ships a reference Agent because the experiments need control of the loop.

What a tracing tool has that FlakeDx lacks is breadth: it instruments your real
agent. The Tape is a tracing tool's worth of record, with each Run shown as a
timeline in the report; it is the Diagnosis that a tracing tool cannot give
you.

### Why zero requests after Stage 0: what does that buy you?

A Run of at most five Steps costs at most six requests, so a Diagnosis's cost
is known before it starts and is bounded by Stage 0. The live Diagnosis cost 16
requests of a day's allowance of about 100, and everything after the eight Runs
was free.

- **The experiments can be repeated for nothing.** A Diagnosis that stops on
  the daily allowance resumes without repeating a finished Run. A stage whose
  record is not trusted runs again at no request.
- **The verdict does not depend on a judge.** It is decided by a table, from
  results a reader can recompute from the committed files.
- **The method can be run at all** on a free tier of about 100 requests a day.

What it does not buy:

- **Coverage.** The experiments only re-ask questions the Model already asked.
  A Model made to decide again might ask something new.
- **Speed.** The wall time is the experiments'. One Diagnosis took 58 s by the
  clock for 19 s of Tape, and where the rest went was not found.
- **A positive finding.** A Model verdict is what is left when nothing else was
  shown, within the Detection limit it prints.

### What did you get wrong?

Three from the devlog. They are in the repository, each as it happened.

**1. A flake the project's own reference Agent caused.** Under profile a1 the
Agent resent the provider's `reasoning` field. On Groq's `gpt-oss-20b` the
provider then refused more than half of the Model's second-turn generations:
5 of 9 with the field, 0 of 9 without, the arms alternating in time. Without
the experiment the live control would have been a Task made flaky by FlakeDx's
own Agent and reported as the Model's doing. Profile a2 removed it. The first
live Diagnosis stays in the repository labelled a1. Not known: why it was the
second turn and never a later one, and whether other providers' reasoning fields
behave that way. None was tested.

**2. A refusal the provider made, misfiled.** The provider refused a generation
whose tool name carried a channel marker, with HTTP 400. FlakeDx filed it as an
apparatus failure: "the provider refused a request this apparatus built". That
was wrong, and wrong in the direction that hides things. The request was sound;
what failed validation was what the Model generated. The error table had
assumed a 400 means our request was bad. It is now a Malformed decision,
returned to the Model, and the Step counts.

**3. One intermittent test failure, not diagnosed.** In one full run of the
suite, with three agents each running a suite in another worktree at the same
time, a test that had passed on every run before failed: "a generation the
provider refuses reaches the loop as the Model's own malformed decision". It
passed three times alone and in two further full runs. Which assertion failed
was not captured, so the cause is not known. The likeliest is a real timer in a
test that races a local socket under load. It is written down because "it
passed when I ran it again" is exactly the evidence this project exists to
refuse.

Two more, from while the submission was written. Both are in the devlog entry
for that ticket.

**4. The suite failed again under load.** On a clean clone, on a machine busy
with other work, two tests that run the command line at its default settings
stopped it at their 60 s limit and failed: the same Diagnosis took 42 s where
it had taken 15 s. In an earlier clean clone of the same commit, all 642 had
passed.

**5. One number in an earlier entry does not check.** The ticket 14 entry of
the devlog says a failing Run wrote `126`. That Task's Policy Model can write
only `120` or `210`. The entry is left as written and the discrepancy is
recorded.

Three more, from the evening the submission was finished.

**6. The procedure said more than it measured, in eighteen places.** Before
the report was written I had the procedure reviewed from outside, by a
separate agent session given the code and one brief. A Reaction split counted
an Action the Model had asked for before the answer existed. A Verifier that
passes wrong work was reported in the words of one that fails good work. A
Stage 1a that could restore nothing printed "the Verifier is stable". A
Detection-limit sentence said the opposite of what it meant. Fifteen are
fixed, each with a test built on the input that shows it. For the lenient
Verifier I corrected the claim and did not adopt the reviewer's rule, because
in the re-checks alone the two Verifiers look alike and a majority rule would
have made the seeded Task wrong one time in six. Three are open, and the
report says which.

**7. The benchmark's result file disagreed with its own summary.** The live
control was interrupted by a transport failure and resumed by hand. The next
run of the benchmark reported it complete and scored, and wrote nothing to
the file that `bench report` reads. It is fixed, with a test.

**8. The tuning measurement was a lucky draw.** The control passed 4 of 5
when I measured it and 2 of 8 when it counted. And the Task's own
instruction, "Then reply with a short summary and no tool calls", invites the
slip it diagnoses. The procedure's verdict is right; the control is weaker
than I meant it to be.

And one thing nobody has done: no human has looked at the HTML report at the
time of writing. Every look so far was an agent reading a screenshot.

## If they push further

**Why not a model as judge? It is cheaper.** In requests it may be. It cannot
be checked, and checking it means another judge (ADR-0001). After Stage 0 the
experiments cost nothing, so cost is not the reason to prefer a judge.

**What is a Detection limit?** The smallest rate of Environment misbehaviour
that a number of repetitions would still have missed. With n repetitions,
`1 - 0.5^(1/n)` is missed half the time and `1 - 0.05^(1/n)` about once in 20
Diagnoses. Over 20 repetitions: 0.03406 and 0.13911.

**What is Environment (indirect)?** The Environment answered a question
differently and the Model's next Action changed with it. It is observed on the
Tape, not tested, and every such verdict carries a caveat saying so.

**Why does the HTML report have no JavaScript?** So that it is safe to open
whatever a tool printed. Model and tool text is escaped for its context, and
Steps fold without scripting.

**What is next?** A live control whose failure its own instruction does not
invite; the three open findings of the review; the offline benchmark at 100 or
more replicates per Task; Paced replay, the Frozen world and Transplants; and
the two Seeded classes not yet built.
