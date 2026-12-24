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
