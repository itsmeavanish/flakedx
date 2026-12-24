---
status: proposed
---

# FlakeDx runs its own Agent instead of recording third-party harnesses

Pinning both Factors requires control over the loop that alternates between the Model and the Tools. Third-party harnesses (Claude Code, Codex, OpenCode) would need a recording proxy plus session forking, and even then could only be half-pinned. Recording those harnesses is also already solved by OrcaReplay and agrepl.

We decided that FlakeDx ships a reference Agent that speaks the OpenAI-compatible tool-calling protocol and records natively. There is no proxy in v1; an importer for externally recorded transcripts is a possible later addition.

## Consequences

- Results describe FlakeDx's Agent, not Claude Code. The report must say so.
- The Agent must stay small and honest: nothing in it may quietly retry, repair or reorder model decisions.
