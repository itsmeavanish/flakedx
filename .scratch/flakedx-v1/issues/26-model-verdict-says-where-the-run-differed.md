# 26 — A Model verdict says where the failing Run differed

**What to build:** Beside every Model verdict, the report names the earliest Step at which the failing Run differs from every passing Run that reached it, and says how: a reply where they acted, a different Action, a decision that could not be executed, or the Step limit where they went on. Found live on 2026-12-25: the live control's one failure was a Run that computed the right total and replied with it instead of writing the file, and the report could only say "Model".

**Blocked by:** 12 — The diagnosis procedure

**Status:** done

- [x] A pure function over the recorded Runs finds the earliest separating Step; it describes and never decides, and changes no verdict and no Attribution
- [x] A Run carries how the loop ended, and a Step that made no tool call carries its own text
- [x] Every Model verdict carries the divergence; no other verdict does; Diagnoses recorded before this read as absent
- [x] The Markdown report shows it under the verdict, with the Run's own words and the passing Runs' tool calls in one fence, and says it is a difference and not a demonstrated cause
- [x] The shape is pinned by the contract (section 18, amended) and by the end-to-end tests on the seeded Tasks
- [x] The HTML report shows it too (after ticket 14 merges)
