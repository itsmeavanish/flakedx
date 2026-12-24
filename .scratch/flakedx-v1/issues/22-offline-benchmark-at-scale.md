# 22 — Offline benchmark at scale

**What to build:** The procedure measured with real sample sizes, at no cost. Every seeded Task runs a hundred or more replicates, and the result is a confusion matrix per class with intervals, kept with its negatives.

**Blocked by:** 15 — Offline benchmark; 19 — The control that can fail: Model plus a bystander tool; 21 — The Systematic-defect task and Playback

**Status:** ready-for-agent

- [ ] All six seeded Tasks run for at least 100 replicates each, resumably
- [ ] The confusion matrix per class is written with intervals, including every misclassification
- [ ] Deciding-step agreement is reported as a rank, not only as a hit or miss
- [ ] The run time and the machine are recorded
- [ ] The results and every negative are written into the honest-numbers document and the report
