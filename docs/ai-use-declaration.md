# AI-use declaration

**This document is a draft for the author to complete, check and sign. It was
written by the same AI agent whose use it describes.** The institution's
template is not in this repository and its wording is not known here, so every
field that depends on the institution is a placeholder in square brackets, and
the declaration in section 2 is wording to be checked against the institution's
policy, not wording to copy unread.

## 1. Fields the institution defines

**Author to fill in.** Nothing in this table is known from the repository.

| Field | Value |
| --- | --- |
| Institution | [institution name] |
| School or department | [school or department] |
| Module code and title | [module code and title] |
| Assessment title | [assessment title] |
| Student name | [name as registered. The repository's `package.json` names the author as Avanish Upadhyay.] |
| Student number | [student number] |
| Submission date | [date] |
| Word count, if the institution asks | [if required] |
| The policy, form or category this declaration must match | [reference to the institution's policy, and the category of AI use it allows] |

## 2. Declaration

**Author to confirm, correct and sign.** The statements in sections 3 to 5 are
the substance. This is the sentence that attests to them.

> I declare that AI tools were used in this project as described in sections 3
> to 5, and that the description is complete and accurate to the best of my
> knowledge. I directed the work, reviewed every pull request, ran the checks
> and made the decisions recorded below. I have read this declaration, which the
> AI agent drafted, and I have corrected anything it had wrong.
>
> Signed: [name] Date: [date]
>
> [Any wording the institution requires in addition, or instead.]

## 3. Tools used

| Tool | What it was used for | Where the record is |
| --- | --- | --- |
| ZCode, an AI coding agent, running the model GLM-5.4 by Z.ai | Wrote most of the code, the tests and the documents, ticket by ticket, from a plan it produced with the author. Many tickets were implemented by separate agent sessions, each working in its own git worktree. | The git history, the pull requests, and `.scratch/flakedx-v1/` (the plan, the contracts, the tickets and what each ticket recorded about how it was built) |
| The same agent | Ran the tests, the typecheck and the lint; ran the offline benchmark and recorded its result files; ran the live Diagnoses and the tuning measurements against the real Model, from the repository's main checkout; wrote the devlog entries as work proceeded, including the ones written in the first person | `docs/devlog.md`, `docs/evidence/`, `.github/workflows/ci.yml` |
| The same agent | Wrote the submission documents for ticket 17: the `README.md`, the written report, the demo and the slides, the pitch and the hard questions, the devlog entry for that ticket, and this declaration | The pull request for ticket 17 |
| A separate agent session | Reviewed the procedure from outside, with the code and one brief; and, in another session, checked the related-work identifiers against arXiv, OpenReview and Crossref | `.scratch/flakedx-v1/reviews/procedure-review.md`, `docs/report/report.md` |
| Groq `openai/gpt-oss-20b`, free tier | Not a writing or coding aid. It was the Model under test: the live Diagnoses and the turn-2 experiment sent requests to it. On 2026-12-25 the day closed at 98 of the day's 100 requests; on 2026-12-26, at 97. | `docs/honest-numbers.md`, `docs/evidence/`, `docs/devlog.md` |
| [Any other AI tool] | [for example an assistant in the editor, a chat assistant, an AI feature of a search engine] | [where, if anywhere, it left a record] |

**Author to fill in:** the last row. The repository records no other AI tool,
which is not the same as there having been none.

**Who ran the live Diagnoses and the turn-2 experiment: the agent's account,
for the author to confirm.** Every one was run by an AI agent session, at the
author's request, from the repository's main checkout. The author gave the
key to the agent in conversation and asked it to proceed. The key was stored
in `.env`; the agent never printed it, and each command loaded it for itself
with Node's `--env-file`. As far as the agent's record goes, no live Diagnosis
was run by hand. `docs/live-run.md` says of the first live recording "Do not
run it from an agent session": that line was written before the recording,
and it was not followed.

## 4. What the AI did, and what the author did

The paragraph below is the orchestrator's statement of how the project was
built. It is reproduced in the `README.md` under "How this was built". **The
author is to confirm or correct it.**

> The project was built with an AI coding agent (ZCode, running the GLM-5.4
> model by Z.ai). The agent wrote most of the code, the tests and the documents,
> ticket by ticket, from a plan it produced with the author; many tickets were
> implemented by separate agent sessions each working in its own git worktree;
> the author directed the work, reviewed each pull request, ran the three
> checks, and made the decisions.

In more detail, as the repository records it.

**The AI agent did:**

- Produced the plan with the author: the spec, the shared contracts, and the
  tickets in dependency order, under `.scratch/flakedx-v1/`.
- Implemented the tickets: the source under `src/`, the tests beside it, the
  four seeded Tasks under `tasks/`, the scripts under `scripts/`, and the
  continuous-integration workflow.
- Wrote the decision records under `docs/adr/`, the vocabulary in `CONTEXT.md`,
  `docs/honest-numbers.md` and every entry of `docs/devlog.md`.
- Ran the checks, the offline benchmark, the live Diagnoses, the demo and the
  report's PDF export, and recorded their output.

**The author did:**

- Directed the work and set the order of the tickets.
- Reviewed each pull request before it was merged.
- Ran the three checks (`npm test`, `npm run typecheck`, `npm run lint`).
- Made the decisions. The plan lists thirteen "decisions made on the project
  author's behalf", each open to veto, and the three decision records still
  carry the status `proposed`.

**Author to add:** anything written by hand, and any decision the agent's
account above leaves out.

## 5. What was verified by running, and what was not

**Verified by running, with the output kept:**

| What | How it is shown |
| --- | --- |
| The code's behaviour | The tests, the typecheck and the lint, run locally on Windows and by continuous integration on Linux and Windows on every push |
| The procedure, offline | 220 Diagnoses of the four seeded Tasks against their Policy Models across three runs, with the result files committed under `docs/evidence/offline-2026-12-25-*` and `docs/evidence/offline-2026-12-26-*`, and the tables regenerated from them by `flakedx bench report` |
| The procedure, reviewed | A separate agent session's review, with nine demonstration scripts and six pin tests kept under `.scratch/reviews/procedure/`; fifteen of its eighteen findings fixed, each with a test |
| The method, on a real Model | Three live Diagnoses of two Tasks, committed under `docs/evidence/live-2026-12-25-flaky-verifier-a/` and `docs/evidence/live-2026-12-26/` after a scan for secrets |
| The reference Agent's defect | The turn-2 experiment's output, `docs/evidence/turn2-rejection-2026-12-25.txt` |
| The related-work identifiers | Checked against arXiv, OpenReview and Crossref on 2026-12-26 by a separate agent session; all eleven arXiv identifiers correct, three descriptions corrected |
| The demo | `demo/demo.sh`, run five times and timed, as recorded in `demo/README.md` and the devlog |
| The report's PDF export | `npm run report:pdf`, run and recorded in the devlog |
| The quickstart | Followed on clean clones of the repository, as recorded in the devlog |

**Not verified, and said so wherever it matters:**

- The HTML report has been rendered by headless browsers and read as screenshots
  by the AI agent. **No human had looked at it at the time this was written.**
- The live control passed 2 of 8, where its tuning measurement had passed 4 of
  5, and its instruction invites the slip it diagnoses. It is a thin control.
- No human has checked the related-work identifiers; the check was an agent's.
- This declaration's own account of the AI's use is the AI agent's. It has not
  been checked by the author.

## 6. What the author must still do

- [ ] Fill in the fields in section 1.
- [ ] Read sections 3 to 5 and correct anything the agent had wrong.
- [ ] Add any AI tool used outside the repository's record.
- [ ] Confirm the account of who ran the live Diagnoses and the turn-2
  experiment (section 3).
- [ ] Say whether anything was written by hand.
- [ ] Look at the HTML report in a browser, and correct the sentences in the
  `README.md`, the report and the pitch that say no human has.
- [ ] Spot-check a few of the related-work identifiers yourself.
- [ ] Accept or veto the three decision records, which are marked `proposed`.
- [ ] If anything in the report changes, regenerate it with `npm run report:pdf`
  and read the pages that changed.
- [ ] Match the wording in section 2 to the institution's policy, then sign
  and date it.

## 7. Where each statement comes from

| Statement | Source |
| --- | --- |
| How the project was built | The orchestrator's statement, reproduced in `README.md`, to be confirmed by the author |
| What was implemented and how each criterion was checked | The tickets under `.scratch/flakedx-v1/issues/`, several with a "How each criterion was verified" section |
| What broke and how it was found | `docs/devlog.md` |
| Every measured result | `docs/honest-numbers.md`, read from `docs/evidence/` |
| The decisions and their trade-offs | `docs/adr/`, and "Decisions made on the project author's behalf" in `.scratch/flakedx-v1/spec.md` |
| The day's request count | `docs/devlog.md` for 2026-12-25: "The day closed at 98 of 100 requests." `docs/honest-numbers.md` for 2026-12-26: 97 of 100 |
| Who ran the live Diagnoses | The agent's own account (section 3), to be confirmed by the author |
| The name of the author | `package.json` |
