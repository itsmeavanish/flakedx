# 11 — Canonical form and the Probe

**What to build:** FlakeDx can tell whether two answers to the same question carry the same information, and it can ask the Environment each recorded question again. The answers it gets are pooled with every answer already on the Tapes, so a rare failure that was recorded once is recognised even if none of the live repetitions reproduce it.

**Blocked by:** 10 — Stage 1b: Scripted replay, proven on the Intermittent tool task

**Status:** ready-for-agent

- [ ] Canonical form masks the built-in volatile patterns and every name the Task declares in `volatileFields`
- [ ] A labelled corpus of answer pairs classifies as labelled: equal, cosmetic, material, including a pair for every built-in pattern and every declared field; known gaps are listed in the corpus
- [ ] A Request key is the Question key plus the pre-state digest: the same question asked in a different state is a different Request key
- [ ] The Probe restores the pre-state and executes the tool live, twenty times for keys on failing paths and five times elsewhere, with a fresh restore and draw seed each time; up to thirty other keys are probed
- [ ] Recorded answers from every Run and replay are pooled with the live answers for each key
- [ ] Each key is classified intermittent, semantic, cosmetic, stable or unprobed; a key beyond the cap is unprobed and is never reported as stable
- [ ] A key that errored on the Tapes and succeeded in any pooled answer is intermittent, whatever the live repetitions alone would say
- [ ] The experiment record has the shape in `contracts.md` section 17
- [ ] On the Intermittent Task the failing command's key is classified intermittent; on the Flaky Verifier Task every key is stable
