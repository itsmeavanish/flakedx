# 14 — HTML report and `show`

**What to build:** Anyone can open one HTML file and understand a Diagnosis without installing anything: the headline, each experiment with its rates and intervals, every verdict beside its basis, each Run as a timeline that opens Step by Step, the Deciding step shown failing beside passing, the caveats, the Detection limit and the cost. The page is safe to open even if a tool printed hostile text, because it contains no JavaScript at all.

**Blocked by:** 13 — The control task, end to end

**Status:** ready-for-agent

- [ ] The report is one file with no external assets and no `<script>` element; Steps are collapsible without scripting
- [ ] Text from a Model or a tool is escaped for its context: a `</details>` tag, a quote inside an attribute, and an angle-bracket payload all render as text
- [ ] Every rate carries its interval; every verdict shows its basis; the Detection limit and caveats are on the page
- [ ] A Deciding step shows the failing Run's Observation beside the passing one
- [ ] The per-Step message shown is that Step's own Model message and Observation, not the whole history, so the page stays small
- [ ] `flakedx show <diagnosis-dir>` prints the artifact paths and opens the report unless told not to
- [ ] The page is opened once by hand in a browser and the result is recorded in the devlog
