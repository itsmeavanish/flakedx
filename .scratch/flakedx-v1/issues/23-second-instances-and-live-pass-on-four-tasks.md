# 23 — Second instances and a live pass on four tasks

**What to build:** The results stop resting on one Task per class. A second instance of each spine class is added, and the live pass covers four Tasks: Flaky Verifier, the control, Intermittent Tool, and Volatile steering.

**Blocked by:** 16 — Live pass on two tasks; 18 — The Volatile steering task

**Status:** ready-for-agent

- [ ] A second instance exists for the Flaky Verifier, Intermittent Tool and control classes, with a different workspace and the same Seed
- [ ] Each new instance's fixed-seed diagnosis matches its expected Diagnosis
- [ ] The offline benchmark covers every instance
- [ ] The live pass runs the four Tasks within budget, resumably, and each result is recorded with n stated
- [ ] Each committed Diagnosis directory is redacted
- [ ] The results table and the honest-numbers document are updated from the result files
