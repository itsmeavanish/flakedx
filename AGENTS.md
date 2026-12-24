# FlakeDx

Differential diagnosis for flaky AI agents. Run a task N times, attribute the
run-to-run variance to the model or the environment, and localize the step
that decides the outcome.

## Current plan

- The plan is `.scratch/flakedx-v1/spec.md` (what and why) together with
  `.scratch/flakedx-v1/contracts.md` (the shapes separate pieces of work must
  agree on). Read both before changing anything.
- The work is cut into tickets at `.scratch/flakedx-v1/issues/`, numbered in
  dependency order. Each ticket names the tickets that block it. Work the
  frontier: any ticket whose blockers are all done.
- When a ticket needs a detail the contracts do not have, add it to the
  contracts first, then build against it.
- Nothing after the initial Runs should cost a model request unless the spec
  says so. The daily free-tier allowance is about 100 requests.

## Engineering rules

- Vocabulary is `CONTEXT.md`. Use its terms and avoid the words it lists under
  _Avoid_.
- Time, randomness and waiting are injected. Nothing reads the system clock or
  `Math.random` directly.
- Tests never call a real provider. The only seam is the Model port, replaced
  by the Policy Model or the Tape Model.
- The Model never supplies shell text. Commands are named, fixed and declared
  by the Task.
- A module is a directory under `src/` whose `index.ts` is its only public
  surface. Its tests are `*.test.ts` files beside the code that import from
  `./index.ts`; `src/toolchain.test.ts` guards the toolchain rules themselves.
  Only erasable TypeScript runs: no `enum`, no parameter properties, and
  imports carry the `.ts` extension.

## Commands

Node 25 only. After a clone, or when `package-lock.json` changes, run
`npm ci` once.

- `npm test` runs Node's built-in runner over `src/**/*.test.ts`.
- `npm run typecheck` runs `tsc --noEmit` with the options in `tsconfig.json`.
- `npm run lint` runs ESLint with typescript-eslint.

Run all three before committing; CI runs them on Linux and Windows. One file:
`node --test src/core/rng.test.ts`. The facts behind the toolchain, including
why the compiler is pinned, are in `contracts.md` section 2.

## Agent skills

### Issue tracker

Issues and specs live as local markdown files under `.scratch/<feature-slug>/`.
See `docs/agents/issue-tracker.md`.

### Triage labels

The five canonical triage roles are used with their default names
(`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`).
See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `CONTEXT.md` at the repo root and ADRs in `docs/adr/`.
See `docs/agents/domain.md`.
