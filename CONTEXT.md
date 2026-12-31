# FlakeDx

FlakeDx explains why an AI agent passes a task on some runs and fails on others. It runs the task repeatedly, then separates what the model decided from what the environment did.

## Language

### The work being studied

**Task**:
A reproducible unit of work for an agent: an instruction, a starting workspace, the tools the agent may use, and the way success is judged.
_Avoid_: benchmark, scenario, problem

**Verifier**:
The part of a Task that judges a finished workspace as a pass or a fail.
_Avoid_: grader, checker, test suite

**Outcome**:
The Verifier's judgement of one execution: pass or fail.

**Agent**:
The program that reads the instruction, consults the Model, and invokes Tools until it decides the Task is finished.

**Model**:
The language model the Agent consults for each decision.

**Environment**:
Everything outside the Model that the Agent interacts with while working on a Task: the workspace, the Tools, and the Verifier.

**Tool**:
A named capability the Agent can invoke, such as reading a file or running a command.

**Workspace tool**:
A Tool whose result follows entirely from the workspace, such as reading, writing, listing or deleting a file.

**Opaque tool**:
A Tool whose result cannot be derived from the workspace alone, such as running a command or calling a network service.

**Named command**:
An opaque Tool that runs one fixed command declared by the Task. The Agent chooses which command to run, never what it contains.

**Agent profile**:
The fixed part of the Agent's behaviour: its system prompt, the way Observations are shown to the Model, what of the provider's assistant message it sends back, and its sampling settings. It is versioned, and every Tape records which version produced it. Profile a1 resent the provider's `reasoning`; profile a2 does not. For an external Agent the profile is a fingerprint its Task declares, standing for what the Agent is; a Diagnosis is of one fingerprint.

### External Agents

**External Agent**:
An Agent FlakeDx does not own, built by a developer with their own orchestration. A Task names it, and FlakeDx records and diagnoses it without rewriting it.
_Avoid_: third-party harness, user agent, custom agent

**Adapter**:
The three parts that bring one external Agent to FlakeDx: the SDK in the Agent's process, the Driver on FlakeDx's side, and the Tool runner.

**Driver**:
The part of FlakeDx that runs one Sample's Agent and writes its Tape. The reference Agent has one (its own loop); an external Agent has another.

**Proxied tool**:
An external Agent's tool that FlakeDx invokes, during the Run and in every experiment. Its calls can be re-issued.
_Avoid_: managed tool, wrapped tool

**Observed tool**:
An external Agent's tool that the Agent invokes itself and FlakeDx only records. Its calls cannot be re-issued.

**Tool runner**:
A separate process of the Agent's own code by which FlakeDx invokes one proxied tool, with no Model involved.

**Replayable**:
A Run whose recorded Actions are all it did to the workspace, so that a Scripted replay of them is evidence about the Run. A Run that called an observed tool, an undeclared tool, or changed the workspace outside a proxied tool is not.
_Avoid_: replay-safe, deterministic run

**Undeclared tool**:
A tool an external Agent called that its Task does not declare. Nothing about the call is recorded.

### Recording

**Run**:
One complete execution of a Task by the Agent in a freshly prepared Environment, together with everything observed during it.
_Avoid_: rollout, trial, attempt, episode, trajectory

**Step**:
One decision by the Model, plus the Actions it requested and the Observations they returned.

**Action**:
A single Tool invocation requested by the Model.

**Observation**:
What a Tool returned to the Agent in response to an Action.

**Malformed decision**:
A Model response that is not a usable decision. It is the Model's mistake: it is returned to the Model as an error Observation and recorded on the Tape. A generation the provider itself refused counts as one: the request was sound and the Model's output was not.
_Avoid_: provider error, bad request

**Void**:
An execution that the measuring apparatus itself could not complete (a transport failure, an unreadable response, a response cut off by a length limit). A Void has no Outcome and is never counted.
_Avoid_: error, aborted

**Tape**:
The complete, ordered, checksum-chained record of one execution. It detects accidental corruption; it is not a cryptographic proof.
_Avoid_: log, trace

**Draw seed**:
The number that seeds the Environment's randomness for one execution. Every execution gets its own, and each is recorded.
_Avoid_: seed, random seed

### Experiments

**Factor**:
One of the two sources of variation in a Run: the Model's decisions, or the Environment's responses.

**Pinned**:
A Factor is pinned when, during an experiment, it is reproduced from the Tapes of earlier Runs instead of happening again.

**Live**:
A Factor is live when, during an experiment, it happens again for real.

**Sample**:
One execution of a Task, whether an original Run or part of an experiment.
_Avoid_: rollout, rerun, trial

**Verifier replay**:
An experiment that restores a Run's final workspace and runs the Verifier again several times, from a fresh restore each time.

**Scripted replay**:
An experiment that re-issues a Run's recorded Actions in order, with the Environment live and no Model involved.

**Paced replay**:
A Scripted replay that waits between Actions for as long as the Model waited in the original Run.

**Probe**:
An experiment that puts one recorded question to the Environment several times, to see whether it gets the same answer each time.
_Avoid_: volatility test, determinism check

**Question key**:
Which Tool was asked, with what arguments: the question without its context.

**Request key**:
A Question key together with the workspace state it was asked in: the identity of an Action as the Cassette sees it.

**Cassette**:
The recorded responses of opaque Tools across all Runs of a Task, used to pin the Environment.

**Playback**:
An experiment in which both Factors are pinned and one Run is re-enacted from its Tape. It exists only to check that the Tape is complete.

**Frozen world**:
An experiment in which the Model is live and the Environment is pinned: the Model decides afresh while opaque Tools answer from the Cassette.

**Control fork**:
An experiment that forks a Failing run at one Step but changes nothing. It is the comparison for a Transplant.

### What the Environment's answers show

**Canonical form**:
A text with its volatile parts masked (timestamps, durations, ids, paths, and any fields the Task declares volatile). Two answers with the same canonical form carry the same information.

**Material difference**:
A difference between two answers to the same question that survives canonicalisation, or a difference in the workspace state they produce.

**Cosmetic difference**:
A difference that disappears in canonical form. It carries no new information, but a language model may still react to it.

**Intermittent**:
A question that sometimes errors and sometimes succeeds.

**Volatile**:
A question whose answers are materially different, or intermittent.

**Detection limit**:
The smallest rate of Environment misbehaviour that a given number of repetitions would still have caught. It is printed beside every Model verdict.

### Diagnosis

**Flaky**:
A Task is flaky when repeated Runs of it produce different Outcomes.

**Systematic failure**:
A Task that fails on every Run. The opposite of flaky.

**Attribution**:
Which Factor accounts for the flakiness, decided per Failing run and then summarised for the Task: Environment (direct), Environment (indirect), Model, or a mix of these.

**Environment (direct)**:
The Environment alone changed the Outcome: a verdict that did not reproduce, or actions that passed when re-issued.

**Environment (indirect)**:
The Environment answered a question differently and the Model's next Action changed with it. In this tier that is observed on the Tape, not tested: the verdict carries a caveat saying so, and names the Frozen world as the experiment that would test it.

**Model**:
Nothing in the Environment was shown to differ between passing and failing. This names what varies; it does not assign blame, and it is always reported with its Detection limit.

**Answer split**:
The same Request key received materially different recorded answers in a passing and a failing run.

**Reaction split**:
After the same Request key, a failing run's next Action differs from what passing runs did next.

**Steered**:
A Step of a Failing run where an Answer split and a Reaction split both occur. It is the evidence for Environment (indirect).

**Deciding step**:
The earliest Step of a Failing run whose material difference from passing executions separates passing from failing.
_Avoid_: root cause, culprit

**Diagnosis**:
FlakeDx's answer for a Task: the Attribution, the Deciding steps if any were found, the evidence, the caveats and the cost.

**Caveat**:
What a verdict, or a Diagnosis, says it does not rule out, in words. A Model verdict carries its own, key by key. An Environment (indirect) verdict carries one: its steered Step is observed on the Tape and not tested. Environment (direct) carries none. Every report carries the one that names the reference Agent.

**Cost**:
What the Diagnosis spent: every Model request and token, and the time every Sample took, all stages alike. A Sample whose time no record holds is named in words beside the cost, never left out of a number that reads as the whole.

**Seed**:
A cause deliberately built into a benchmark Task so that the correct Diagnosis is known in advance.

**Seeded class**:
A kind of Seed, such as a flaky Verifier or an intermittent tool.

**Policy Model**:
A fake Model, supplied by a benchmark Task, that behaves according to a fixed rule with recorded randomness. It exercises the whole apparatus with no network.

**Tape Model**:
A fake Model that answers with a Tape's recorded Model responses.

### Later additions

**Consensus**:
The typical sequence of Steps shared by the passing runs.

**Departure**:
A Step of a Failing run that differs from the Consensus at the same point.

**Candidate**:
A Departure that a Failing run never recovers from, and which is therefore worth a Transplant.

**Transplant**:
An experiment that forks a Failing run just before a Candidate and substitutes the corresponding Step of a passing run.

**Twin**:
A variant of a Task in which one suspected cause has been removed or changed, used to test whether that cause matters.
