# 25 — Profile a2 never resends the provider's reasoning

**What to build:** The reference Agent stops resending the provider's `reasoning` field in the assistant history, under a new profile version. Found live on 2026-12-25: resending it made Groq refuse 5 of 9 of the Model's second-turn generations; without it, 0 of 9.

**Blocked by:** 24 — A refused generation is a Malformed decision

**Status:** done

- [x] `scripts/turn2-rejection.ts` asks one canned second-turn request, one request per trial, arms alternating in time; its output for 2026-12-25 is committed under `docs/evidence/` with the organisation id redacted
- [x] Profile version is `a2`; every Tape and every report caveat names the version from one constant
- [x] The assistant message is resent with its extra fields, minus `reasoning` and `reasoning_content`; the Tape still keeps the provider's message untouched
- [x] The real Groq assistant message is the fixture in the body tests; the wire test checks the follow-up request carries no `reasoning`
- [x] Contracts sections 9 and 10 are amended with the date and the experiment
- [x] The devlog and the honest-numbers document record the experiment, what it shows, and what it does not
- [x] A live Run under a2 shows no refused generation where a1 had them: 0 of 24 requests over 5 Runs, the second turns included (2026-12-25, `live-tasks/control-live-a`, k = 5)
