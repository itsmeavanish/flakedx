# 24 — A refused generation is a Malformed decision

**What to build:** A 400 that is the provider refusing the Model's own generation is filed as a Malformed decision instead of an apparatus failure, so a live Diagnosis continues past it and the Step counts. Found live on 2026-12-25 while tuning the live control Task.

**Blocked by:** 13 — The control task, end to end

**Status:** done

- [x] The exact body Groq returned is a fixture in the parser tests: `error.code` `tool_use_failed`, with `failed_generation` naming `read_file<|channel|>commentary`
- [x] Such a body parses to a `ModelResponse` with no Action, `malformed.reason` `provider-rejected`, the provider's message and the refused generation in the detail, the body kept as text in `raw`, no usage, stop reason `unknown`
- [x] A `tool_use_failed` body whose generation cannot be read is still an apparatus error; every other 400 is unchanged
- [x] Over the wire it costs one attempt, no wait, no retry, and the attempt is charged to the day
- [x] In the loop it is heard as a user message on no tool call, the Step counts, and no tool call is invented to carry it
- [x] Contracts section 12 has the row, with the date and the live observation
- [x] The devlog records the finding and what is not yet known about it
