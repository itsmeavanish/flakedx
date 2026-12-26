# 17 — Submission artifacts

**What to build:** Everything the submission needs besides the code: a README a reviewer can evaluate in five minutes, a report with academic depth, a demo that works with no network, a slide deck, and the notes that let the author defend the work under questioning.

**Blocked by:** 14 — HTML report and `show`; 16 — Live pass on two tasks

**Status:** done (2026-12-26)

- [x] The README has the pitch, a screenshot, a quickstart, the method in six lines, the results table, the honest numbers, a "how this was built" section naming the AI tools used and one real trade-off, related work, and limitations
- [x] The report has an abstract, introduction, related work, method, benchmark design, results, threats to validity and conclusion, and exports to PDF
- [x] The demo script runs the offline path start to finish in under five minutes and says what to do if the network fails
- [x] A slide deck exists as a file, mapped to the demo's beats
- [x] The devlog is up to date, having been written as work proceeded
- [x] A two-minute pitch and the hard questions with answers exist in one document
- [x] The institution's AI-use declaration is present as its own document — built differently; see below
- [x] The quickstart is followed once on a clean checkout and the result is recorded

## How each criterion was verified

- **The README:** `README.md`. A one-line claim, the problem, a screenshot of the HTML report under it, a quickstart of four commands, the method in six lines, a results table of four rows, "The honest numbers", "How this was built" with "One trade-off" (the reference Agent instead of recording an existing harness, ADR-0002), related work and limitations. The "How this was built" paragraph is the agent's statement, and the README says under it that the author is to confirm it.
- **The report:** `docs/report/report.md` has each of the eight sections, and two appendices: the commands that regenerate every number, and the HTML report. `npm run report:pdf` printed `report.pdf` on 2026-12-26: 10,042 words, 18 pages. All 18 pages were read as images; one mismatched number was found that way and is corrected.
- **The demo:** `demo/demo.sh`, timed five times on 2026-12-26: 182 s, 130 s, 143 s and 128 s in full, and 82 s with `--quick`. `demo/README.md` has a section "If the network fails": nothing in the demo uses the network.
- **The slide deck:** `demo/slides.html`, thirteen slides in one self-contained file; each slide names its beat.
- **The devlog:** written as work proceeded, one entry per ticket and per finding; this ticket's is "ticket 17: the submission artifacts, each one run", with an addendum for what the end of the day changed.
- **The pitch and the hard questions:** `docs/pitch-and-questions.md`, a two-minute pitch, eight hard questions with answers, and what to say if they push further.
- **The AI-use declaration: built differently from the criterion's wording.** The institution's template is not in the repository and is not known, so `docs/ai-use-declaration.md` is a draft: its institution fields are placeholders, and its declaration is wording to check against the policy. What it states is complete: the tools, what the agent did and what the author did, what was verified by running and what was not, and the list of what only the author can do before signing.
- **The quickstart:** followed three times, each from a fresh clone with no `node_modules`: twice in the night from the local repository, and once at `7f0aed7` from GitHub. Every step passed on the last: the Diagnosis `attribution: model` in 15 s, `show` exit 0, 698 of 698 tests in 129 s, typecheck and lint clean, 174 s in all. The three runs are in the devlog, the night's two including the two tests that failed in one of them.

## Left for the author

- Confirm or correct the "How this was built" statement, then fill in the institution's fields and sign the declaration.
- Look at the HTML report in a browser, and correct the sentences in the README, the report and the pitch that say no human has.
- Accept or veto the three decision records, which carry the status `proposed`.
