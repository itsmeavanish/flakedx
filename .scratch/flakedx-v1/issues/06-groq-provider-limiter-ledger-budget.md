# 06 — Groq provider with limiter, ledger and budget

**What to build:** The Agent can consult a real Model through the OpenAI-compatible protocol on Groq's free tier without being throttled, banned or billed by mistake. Every failure lands in exactly one category and is handled as the contracts say. The request ledger survives a restart, and a budget stops spending when it is reached.

**Blocked by:** 05 — Agent loop with the Model port and fake Models

**Status:** ready-for-agent

- [ ] The Groq preset matches `contracts.md` section 11 and a non-streaming request with tools returns a usable decision
- [ ] Response parsing is a pure function from status, headers and body; every row of the error taxonomy in section 12 is exercised by a local HTTP server and handled as specified
- [ ] A short-wait 429 is waited out and recorded as `rate_limit_wait`; a daily-limit 429 pauses with a resume instruction
- [ ] The limiter, keyed by provider and model, keeps the request rate under the preset's per-minute limit under an injected clock and sleeper
- [ ] The daily ledger is written atomically after each call and read by a new process
- [ ] Budget exhaustion stops before the next Model call; an in-flight Sample is discarded and its requests stay charged
- [ ] A request that could never fit the per-minute token limit aborts with guidance
- [ ] An opt-in smoke script makes one real request and prints the reply and the token usage; the test suite never calls a real provider
- [ ] The day-one experiment is recorded in the devlog: requests sent until one 429, the headers seen, and the corrected preset
