# 18 — The Volatile steering task

**What to build:** The first Task diagnosed as Environment (indirect). An opaque tool answers the same question with materially different content, the Policy Model acts on the answer, and FlakeDx shows both that the failing run got a different answer than passing runs and that it took a different next Action. This is the steered path proven end to end.

**Blocked by:** 13 — The control task, end to end

**Status:** ready-for-agent

- [ ] The seeded Task `volatile-steering-a` loads cleanly: an opaque task tool whose answer is materially different on some draw seeds, and a Policy Model that applies the answer
- [ ] The volatile call happens before any Action changes the workspace, so passing and failing Runs share its Request key
- [ ] A failing Run's Actions produce a failing workspace on their own: no Scripted replay passes
- [ ] A fixed-seed diagnosis yields Environment (indirect), with the volatile call as the Deciding step
- [ ] The report shows the Answer split and the Reaction split beside the steered Step
- [ ] The Task is included in the offline benchmark and in the devlog
