# 19 — The control that can fail: Model plus a bystander tool

**What to build:** The honesty test with teeth. A Task is flaky because of the Model, and it also calls a volatile tool that the Policy Model ignores. A careless tool would blame the tool. FlakeDx reports Model, and its caveats name the volatile key and say why it was not blamed.

**Blocked by:** 18 — The Volatile steering task

**Status:** ready-for-agent

- [ ] The seeded Task `model-plus-bystander-a` loads cleanly: a volatile tool whose answer the Policy Model never acts on, plus Model stochasticity
- [ ] A fixed-seed diagnosis yields Model, and never Environment
- [ ] The caveats list the volatile key as not shown to steer, with the reason: no Answer split, or no Reaction split
- [ ] The Detection limit is printed beside the verdict
- [ ] The Task is included in the offline benchmark
