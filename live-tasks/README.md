# Live Tasks

Tasks with no Policy Model. Each runs only against a real Model
(`flakedx diagnose live-tasks/<name> --provider <name>`), so the offline
benchmark never walks this directory: a Task here has no offline answer to
check the procedure against.

Their `expected` field is the Attribution the Task was built to produce on a
real Model. Whether a live Model actually does is a measurement, recorded in
`docs/honest-numbers.md`.
