# The first live run

Ticket 07 proves the live path against a local stub only; requests are
scarce (about 100 per day on the free tier) and this note is the exact
command the author runs for the first real recording. Do not run it from an
agent session.

## Before running

- `npm ci` once, Node 25 only.
- The Groq key lives in `.env` as `GROQ_API_KEY`. Load it for one command
  with Node's own flag — the CLI never reads `.env` itself, and the key is
  never printed, logged, or written to any Tape (it would be redacted even if
  it appeared):

  ```
  node --env-file=.env bin/flakedx.ts diagnose <task-dir> --provider groq --k 8
  ```

- `<task-dir>` is a Task directory with a `flakedx.task.json`; start with the
  Flaky Verifier seed task once it exists (ticket 13), or any small task
  whose `maxSteps` is at most 6.
- `--k 8` is the live benchmark's k (spec section J); each Run of a
  five-Step task costs about 6 requests, so 8 Runs is about 48 of the day's
  100. Add `--max-requests 50` the first time, so a bug cannot burn the
  whole allowance.

## What success looks like

- Progress lines on stdout, one per Sample:
  `sample s-… (run): pass, requests 5, budget 5/50 requests`.
- Exit code 0 and a Diagnosis directory under `runs/d-…/` holding
  `request.json`, `diagnosis.json`, `state.json`, `report.md`, `samples/`
  and `experiments/`.
- Each `samples/s-…/events.jsonl` is a Tape whose `sample_started` line
  records `modelIdentity: "groq/openai/gpt-oss-20b"` and whose
  `model_response` events carry real model decisions (real `raw` provider
  messages, real token usage).
- `~/.flakedx/ledger.json` counts every wire attempt against the day.

## If it stops early

- Exit 3 with `resume with: …` on stdout: the budget or the daily allowance
  ran out. Run the printed resume command (with a raised `--max-requests` if
  the budget was the cause) — finished Samples are never repeated.
- Exit 2 names an apparatus or configuration failure; the devlog wants the
  message verbatim.
- Two 429-shaped surprises, headers included, are exactly the day-one
  experiment ticket 06's devlog entry asks for: record them there.

## After the run

Commit nothing from `runs/` (it is gitignored evidence for ticket 16/23 to
redact and submit). Record in the devlog: the date, k, the request count the
ledger shows, and anything the provider did that the stub did not.

## The live pass, step by step (ticket 16)

The commands and the decision rule, written down so they are the same whoever
runs them. All from the repository root. The key is in `.env` and is never
printed. Every request is charged to `~/.flakedx/ledger.json`, which stops a
run at the day's limit.

### Order of work

1. **Measure a setting before recording it.** A tuning look is Stage 0 only,
   about five requests a Run:

   ```
   node --env-file=.env bin/flakedx.ts diagnose <task-dir> --k 6 --max-stage 0 --provider groq --max-requests 36
   ```

2. **Record at k = 8, every stage**, on the setting whose pass rate sits
   nearest the middle:

   ```
   node --env-file=.env bin/flakedx.ts diagnose <task-dir> --k 8 --provider groq --max-requests 60 --out runs/live-<date>-<task>
   ```

   Only Stage 0 spends requests. Stages 1a, 1b and 2 run on the Tapes.
3. **If it stops early** (exit 3), run the printed resume command. A finished
   Run is never repeated.
4. **Commit the evidence.** Copy the Diagnosis directory to
   `docs/evidence/` and scan it. The scanner searches for the real key's
   value, for any token shaped like a provider key, and for account
   identifiers; it prints where and what matched, never the value:

   ```
   node --env-file=.env scripts/scan-evidence.ts docs/evidence
   ```

   Then record the numbers in `docs/honest-numbers.md`.

### Both Tasks in one command

`bench live` is steps 1 to 3 for several Tasks at once. It runs the Tasks it
names one after another, each one Diagnosis at k = 8 and every stage, and the
same command again finishes what the budget or the day's allowance stopped:

```
node --env-file=.env bin/flakedx.ts bench live live-tasks/control-live-a tasks/flaky-verifier-a --provider groq --k 8 --max-requests 60 --out runs/bench/live-<date>
```

It ends with the exact `bench report` command for the files it wrote; run that
as printed (its last line names every result file, so no glob is needed on
Windows).

`--max-requests` is each Diagnosis's own cap, so two Tasks may ask for up to
120; the day's allowance is what stops the second, and the next day's run
resumes it. Every Task named must carry an `expected` Diagnosis in its
manifest. `bench report` scores live files together and refuses to pool them
with offline ones; the first lines of its table say which kind it is.

### The control's difficulty knob

Each setting of `live-tasks/control-live-a` adds rules, and each was measured
before the next was written. Earlier settings stay in the history.

| Setting | What the rules add | Measured | Reading |
| --- | --- | --- | --- |
| 1 | a backordered line, a repeated SKU, a discount just missed, waived shipping | 6 of 6 passed (profile a1) | too easy |
| 2 | prices per pack, a partial pack billed whole, a note line, the discount crossed | 4 of 5 passed (profile a2) | thin: about one Diagnosis in six would see no failure |
| 3 | shipping per pack, and a second required file | not yet measured | |

### Decision rule

A control is recorded only if its k = 8 pass rate is strictly between zero
and one. Otherwise the attempt and the adjustment go in the devlog, and the
next setting is measured.

### A second Task to record again

`tasks/flaky-verifier-a` was recorded under profile a1. Its Attribution does
not depend on the profile, but the evidence should describe the Agent the
repository ships, so it is recorded again under a2: about 16 requests at
k = 8.
