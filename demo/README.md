# The demo

`demo.sh` runs the whole offline path and prints how long each part took. This
file says what to do and what to say while it runs, beat by beat. The slides
are `slides.html`; each slide names its beat.

```
bash demo/demo.sh            run it all, and print the timing
bash demo/demo.sh --quick    the same without the benchmark it would run itself
bash demo/demo.sh --open     run it all, and open each HTML report in the browser
```

Run it once before the day. The draw is fresh each time, so the numbers on the
terminal will differ from the ones quoted here; the shape of the output will
not. `--quick` is for a slow machine: it skips only the benchmark at one
replicate per Task. Every Diagnosis still runs.

## To have ready

- Node 25, and this repository on the machine. `bash demo/demo.sh` from the
  repository root, in Git Bash on Windows or any bash elsewhere.
- A terminal about 120 columns wide. The script writes plain text.
- Nothing else. No key, no `.env`, no network, and no `npm ci`: FlakeDx has no
  runtime dependency, so the script runs in a checkout that has never had one.

## How long it takes

Timed five times on 2026-12-26, on a Windows 11 machine with Node 25.2.1 and
other work running beside it, each time in one run from start to finish. In
full: **182 s** (3 minutes 2 seconds), **130 s**, **143 s** and **128 s**. With
`--quick`: **82 s**. The table is the longest full run, the worst case seen.

| Beat | What runs | Seconds |
| --- | --- | --- |
| 0 | What this needs: the Node version | 0 |
| 1 | A Task: its manifest | 0 |
| 2 | Diagnose `intermittent-tool-a` at k = 10 | 29 |
| 3 | Diagnose the control, `model-stochastic-a` | 13 |
| 4 | Diagnose `volatile-steering-a` | 60 |
| 5 | The committed live evidence | 0 |
| 6 | The benchmark at one replicate per Task, then the committed table | 80 |

The two beats with a Probe (beats 4 and 6) take most of the time, and they are
the ones that move with the machine and with how many Runs fail: across the
four full runs beat 2 took 15 to 63 s and beat 6 took 50 to 88 s. The budget
is five minutes; the longest run seen is three. If the machine is slow, use
`--quick`, which leaves the three Diagnoses and took 82 s.

## If the network fails

Nothing in the demo uses the network. Every Diagnosis and the benchmark run
each Task's own Policy Model, which is a local file. No command passes
`--provider`, and without it no provider is contacted, whatever key is in the
environment. The one command in the repository that needs the network is
`npm ci`, which the demo does not run: only the tests, the typecheck and the
lint need it.

So on a dead network the demo runs as it does on a live one. Two things not to
do:

- Do not run `npm ci` to "get ready". It is not needed and it will fail.
- Do not swap in the live path to show the real thing. It needs the network
  and spends about a day's free allowance. Beat 5 shows the live evidence that
  is already committed.

If the venue's browser will not open the HTML report, the lines that matter are
already on the terminal: the script prints each Diagnosis's verdict, its basis
and its Deciding step.

## The beats

### Slide 1, 2, 3. The problem and the idea, before anything runs

Say: an agent passes a task 7 times in 10. A tracing tool shows one run; it
cannot say whether the next run will differ. Asking a model to read a record
and name the failing step is an opinion. FlakeDx runs the task k times and then
asks the Environment questions, in experiments that cost no model requests. The
answer is one of: Environment (direct), Environment (indirect), Model, or a
mix.

### Beat 0 and 1. A Task

Slide 4. The script prints three lines of `tasks/intermittent-tool-a`'s
manifest.

Point at the instruction and at `build_report`. Say: the Task is an
instruction, a workspace, one fixed command and a Verifier. The Model chooses
whether to run the command. It can never say what the command contains, and it
never supplies shell text.

This command fails at random on about three calls in ten. The Verifier needs
what it produces.

### Beat 2. Diagnose it

Slide 5. The terminal fills with the Diagnosis of `intermittent-tool-a`.

Read the first block: ten lines, one per Run, each `pass` or `fail`. Then read
the three stage lines and point at the words in brackets: **(no model
requests)**. Say: from here on, nothing asks the Model anything.

Then the `attribution` line: `environment-direct`. Say what the two
experiments showed, because they are the whole verdict:

- Stage 1a: every Run's final workspace was restored and the Verifier ran five
  more times. Every verdict reproduced. The Verifier is not the problem.
- Stage 1b: each failing Run's recorded Actions were re-issued twelve times,
  with no Model involved, and some passed. The same Actions can succeed, so
  the Environment decided the Outcome.

Then the Deciding step. The report puts the failing Run's answer beside a
passing replay's: `exit code 1` and `build failed: the report compiler timed
out…` against `exit code 0`. That is the Step that separates passing from
failing, and it names the command: `build_report (call 1)`.

### Beat 3. The control

Slide 6. The Diagnosis of `model-stochastic-a`, the control.

Say: this Task's Environment is deterministic. Its tools answer the same
question the same way and its Verifier judges the same workspace the same way.
The only thing that can vary a Run's Outcome is the Model's own decision.

Read the verdict's basis: the Verifier reproduced, no replay passed, and no
opaque tool was asked. Then read the two lines that make a Model verdict worth
reading:

- **What it means.** "Model" says that nothing in the Environment was shown to
  differ between passing and failing. It names what varies. It does not assign
  blame, and it does not say why.
- **The Detection limit.** With twelve replays and nothing else, a
  misbehaviour rate of 0.0561 would still be missed half the time and 0.2209
  in 19 of 20 Diagnoses. The verdict is printed with the chance that it is
  wrong, and that chance is not small.

Then "where it differed": at Step 2 this Run wrote `120` where every passing
Run wrote `210`. The report says it is a difference, not a demonstrated cause.

If the script printed `not-flaky` first and drew again, say so: a Task that
fails three Runs in ten passes all ten about once in 36 Diagnoses. The
procedure cannot call a flake it never sees, and it says that instead of
inventing a cause.

### Beat 4. The Task that looks like the Model's mistake

Slide 7. `volatile-steering-a`.

Say: on a failing workspace here, the Verifier says `expected 4.21.0, found
"4.19.2"`. Read the workspace alone and the Model pinned the wrong version.

Read the two splits from the report:

- **Answer split.** The failing Run was told `4.19.2`. A passing Run asked the
  same question and was told `4.21.0`. The Environment spoke differently.
- **Reaction split.** The failing Run then wrote `4.19.2`. The passing Run
  wrote `4.21.0`. The Model's next Action went with the answer.

Both together make the Step steered, and the verdict is Environment (indirect).

Then read the caveat, because it is the honest part: the steered Step is
observed on the Tape and not tested. The experiment that would test it, a
Frozen world in which the Model decides again while the Environment answers
from the Cassette, does not exist in this version.

### Beat 5. On a real Model

Slide 8. The script prints one line from each of the two live Diagnoses that
are committed.

Say: these were real. `openai/gpt-oss-20b` on Groq's free tier did each Task
eight times, and every experiment after that cost nothing. The control is
the one with a Model in it. Two of eight Runs passed. Seven worked out the
right total; six of those replied with it instead of writing the file. The
Verifier was stable on all eight, and the failing Runs' Actions failed on
their own in 72 replays, so nothing in the Environment was shown to differ.
Model, as expected, and each verdict names Step 4, a reply with no tool call.
The other is the flaky Verifier: five of eight passed, its verdict did not
reproduce on seven of the eight, and Environment (direct), as expected.
Fifty-four requests for the two, of a day's allowance of about 100.

Then what the control does not show. It is one Diagnosis, so it is not an
accuracy. Its tuning measurement, four of five passed, was a lucky draw: two
of eight when it counted. And the Task's own instruction ends "Then reply
with a short summary and no tool calls", which invites the slip. The verdict
is right; the control is thinner than it was meant to be.

### Slide 9. The flake was ours

Say: the live control was nearly a flake made by FlakeDx's own reference Agent.
Under its first profile, the provider refused more than half of the Model's
second-turn generations. The Tape showed the refusals landing on one turn, so
the project asked whether its own request caused them. One canned second-turn
request, sent over and over, two shapes of the history:

| History sent | Refused |
| --- | --- |
| as profile a1 sent it, `reasoning` included | 5 of 9 |
| without `reasoning` | 0 of 9 |

Profile a2 never resends the field. The first live Diagnosis was recorded under
a1 and stays in the repository labelled a1; the two in beat 5 were recorded
under a2.

The point for an examiner: the reference Agent is part of the apparatus. A
Diagnosis describes one Agent profile, and only that one.

### Beat 6. Measure the procedure

Slide 10. The benchmark takes about a minute; let it run while you say this.

Say: a demo proves that it runs, not that it is right. To ask whether it is
right, each Task is Diagnosed many times on fresh draws and scored against the
answer it was built to have.

The script first does that at one replicate per Task. (With `--quick` it does
not, and only the committed table is printed.) Read what the table says,
which is one of two things:

- Most draws score **4 of 4**, with the interval 51.01% to 100%. Say: that is
  what one replicate can say. Almost nothing.
- Sometimes one of the four Tasks draws ten passes and reads `not-flaky`. The
  table then says **3 of 4**, and names the Task under "Off the diagonal". It
  happened in one of the four full runs recorded above. By design it happens
  in about one run in nine; at the all-pass rate the committed runs saw, in
  about one in five. Say the same thing, and point at the line: one replicate,
  and the procedure's own honesty, moved the score by a quarter.

Then it prints the committed run at twenty replicates per Task, the one made
on 26 December after an independent review of the procedure: Attribution
correct in 76 of 80 (95.00%; 95% Wilson 87.84% to 98.04%). All four misses are
the same reading: ten Runs, ten passes, `not-flaky`. No replicate was given the
wrong cause. Two earlier runs are committed beside it; across the three, 220
Diagnoses, and still none.

Then the label, which the table prints itself: this is a simulation against
each Task's Policy Model, which the project's author wrote. It is a regression
test at scale. It is not an accuracy on real Models.

### Slides 11 and 12. Limits, and what is not yet measured

Read them. Do not skip them. An examiner will ask one of them, and it is better
to have said it first.

### Slide 13. Close

Three commands: diagnose, show, bench. Then where to look: the report, the
honest numbers, the devlog.

## If something else goes wrong

- **The script stops before "Done".** Each Diagnosis's last lines are on the
  terminal; exit code 2 is an apparatus or configuration failure and the
  devlog wants the message verbatim. Show the committed live Diagnoses instead:
  `docs/evidence/live-2026-12-26/control-live-a/d-b8ca2d0eeb9a/report.md` and
  `docs/evidence/live-2026-12-26/flaky-verifier-a/d-28be026ce7e5/report.md`.
  The slides carry every number.
- **A Diagnosis comes out `not-flaky` twice.** For a Task that fails three in
  ten, two all-pass draws in a row happen about once in 1,250 Diagnoses. Say
  so, and move on: the script continues with the next Task.
- **The one-replicate table says 3 of 4.** One Task drew ten passes. See beat
  6 above: it is the honest result for that draw, not a fault.
- **The terminal is too small.** Open `runs/demo/<timestamp>/<label>-1/d-…/report.html`
  in a browser, or print the `report.md` beside it.
