import path from 'node:path';
import {
  ConfigurationError,
  createRng,
  newSampleId,
  type JsonValue,
  type Services,
} from '../core/index.ts';
import { createSandbox, snapshot } from '../sandbox/index.ts';
import { TapeWriter, type Outcome, type SampleKind, type TapeEvent } from '../tape/index.ts';
import { resolveTaskDirIn, type LoadedTask } from '../task/index.ts';
import {
  childObservation,
  createTools,
  hostPlanOptions,
  isChildError,
  launchChild,
  planChild,
  type ChildLaunch,
} from '../tools/index.ts';
import { runExternalAgent, type ExternalRunResult } from './driver-external.ts';
import { AGENT_PROFILE_VERSION } from './profile.ts';
import { loadPolicyModel } from './policy.ts';
import { runLoop, type LoopResult } from './loop.ts';
import type { ModelPort } from './model.ts';

/**
 * The runner: one Sample, start to finish. It creates the sandbox, opens the
 * Tape, runs the Agent loop, then the Verifier, and closes the Tape with
 * exactly one of an Outcome or a Void. Everything the Environment draws comes
 * from one stream seeded by the draw seed, so a Sample is reproducible from
 * its draw seed alone; the identity it does not control (the Sample id) comes
 * from the caller's stream.
 */

/** What one Sample needs (contracts sections 5, 9, 13 and 19). */
export interface RunSampleOptions {
  /** The loaded Task this Sample executes. */
  readonly task: LoadedTask;
  /**
   * The Model this Sample consults. When omitted, the Task's own policy is
   * loaded and its factory called once, with this Sample's ctx.
   */
  readonly model?: ModelPort;
  /** The Sample's directory: the Tape is written here, the sandbox kept under it. */
  readonly sampleDir: string;
  /** The caller's services; the Sample's own stream is seeded from the draw seed. */
  readonly services: Services;
  /**
   * The Sample's id. When omitted, one is drawn from the caller's rng before
   * the draw seed (the pinned order). The runner of a Diagnosis passes one so
   * the Sample's directory can be `samples/<id>` before the Sample starts.
   */
  readonly sampleId?: string;
  /** The Sample kind; `run` unless an experiment says otherwise. */
  readonly kind?: SampleKind;
  /** The Sample this one was forked from, or null for an original Run. */
  readonly parent?: string | null;
  /**
   * The draw seed the Environment runs on. When omitted, one is drawn fresh
   * from the caller's rng, so every execution gets its own.
   */
  readonly drawSeed?: number;
  /** The Sample's clock offset, recorded and passed to every child. */
  readonly clockOffsetMs?: number;
  /** Values whose occurrences never reach the Tape. */
  readonly secrets?: readonly string[];
  /** The budget hook, checked before every Model call; ticket 06 wires it. */
  readonly shouldStop?: () => boolean;
  /** Where the sandbox is rooted; the Sample directory by default. */
  readonly sandboxRoot?: string;
}

/** What one finished (or stopped) Sample reports to its caller. */
export interface SampleResult {
  readonly sampleId: string;
  readonly kind: SampleKind;
  readonly drawSeed: number;
  /** The kept sandbox, so later experiments can restore from it. */
  readonly sandbox: string;
  readonly outcome: Outcome | null;
  /** Why the apparatus could not complete the Sample, when it could not. */
  readonly void: string | null;
  /** True when the Model never gave a final answer, the budget stopped it, or the Agent stopped by its own exception. */
  readonly incomplete: boolean;
  readonly stopped: 'final' | 'step-limit' | 'budget' | 'void' | 'agent-crashed';
  readonly finalText: string | null;
  readonly requests: number;
  readonly tokens: number;
}

/** Runs one Sample and returns what it came to. */
export async function runSample(options: RunSampleOptions): Promise<SampleResult> {
  const { task, services: caller } = options;
  const manifest = task.manifest;
  const kind = options.kind ?? 'run';
  const parent = options.parent ?? null;
  const clockOffsetMs = options.clockOffsetMs ?? 0;

  // Identity first, then the draw seed, both from the caller's stream: the id
  // must differ between Samples that share a draw seed (sandbox ids are
  // single-use), while the Environment is reproducible from the seed alone.
  // A caller that named the id (the Diagnosis runner, for its directory
  // layout) skips only the first draw; the seed still comes from the stream.
  const sampleId = options.sampleId ?? newSampleId(caller.rng);
  const drawSeed = options.drawSeed ?? caller.rng.int(2 ** 32);
  const sampleServices: Services = {
    clock: caller.clock,
    sleeper: caller.sleeper,
    rng: createRng(drawSeed),
  };

  // The Model before anything is spent on it: the caller's, or the Task's own
  // policy, created by its factory once, with this Sample's ctx. An external
  // Agent brings its own Model and consults it in its own process.
  const external = manifest.agent !== null;
  let model = options.model ?? null;
  if (model === null && !external) {
    if (manifest.policy === null) {
      throw new ConfigurationError(
        `task ${manifest.id} declares no policy and no external Agent, and no Model was given for this Sample`,
      );
    }
    model = await loadPolicyModel(task.dir, manifest, {
      rng: sampleServices.rng.fork('flakedx-policy'),
      clock: sampleServices.clock,
      drawSeed,
    });
  }

  const tape = await TapeWriter.open({
    sampleDir: options.sampleDir,
    services: caller,
    started: {
      sampleId,
      kind,
      parent,
      drawSeed,
      clockOffsetMs,
      // One Diagnosis is of one Agent: a Tape says which produced it. For an
      // external Agent the profile is the fingerprint its Task declares.
      agentProfileVersion: external ? manifest.agent.profile : AGENT_PROFILE_VERSION,
      modelIdentity: model === null ? 'external' : `${model.meta.provider}/${model.meta.model}`,
    },
    secrets: options.secrets,
  });

  const sandbox = await createSandbox(sampleServices, {
    id: sampleId,
    templateDir: path.resolve(task.dir, ...manifest.workspace.split('/')),
    ignore: manifest.ignore,
    tempDir: options.sandboxRoot ?? options.sampleDir,
  });

  // A Verifier that cannot even be resolved aborts the Sample before a single
  // Model request is spent on it; a start failure at run time aborts the same
  // way, from `runChild` (contracts section 7).
  const verifierPlan = planChild(manifest.verifier.argv, hostPlanOptions(sandbox, 'the verifier'));

  // An external Agent's program is resolved here too, before the first
  // snapshot and before the Agent is started: an Agent that cannot start is
  // found before the Sample spends anything, as a Verifier that cannot is.
  const agentPlan =
    manifest.agent === null
      ? null
      : planChild(resolveTaskDirIn(manifest.agent.argv, task.dir), hostPlanOptions(sandbox, 'the Agent "agent.argv"'));

  const tools = await createTools({ task, sandbox, services: sampleServices, clockOffsetMs });
  const declarations = tools.map((tool) => tool.declaration);
  // The manifest's own kinds decide which calls are opaque: everything the
  // workspace tools list is transparent, commands and task tools are not.
  const workspaceNames = new Set<string>(manifest.workspaceTools);
  const snapshotOnce = async (): Promise<void> => {
    const snap = await snapshot(sampleServices, sandbox);
    await tape.append('snapshot', { digest: snap.digest, files: snap.files } as unknown as JsonValue);
  };

  await snapshotOnce();
  let loop: LoopResult | ExternalRunResult;
  try {
    loop = external && agentPlan !== null
      ? await runExternalAgent({
          task,
          sampleId,
          plan: agentPlan,
          services: sampleServices,
          sandbox,
          clockOffsetMs,
          tape,
          tools,
          maxSteps: manifest.maxSteps,
          shouldStop: options.shouldStop,
          snapshot: snapshotOnce,
        })
      : await runLoop({
          tape,
          model: model as ModelPort,
          tools,
          declarations,
          isOpaque: (name) => !workspaceNames.has(name),
          instruction: manifest.instruction,
          maxSteps: manifest.maxSteps,
          shouldStop: options.shouldStop,
          snapshot: snapshotOnce,
        });
  } catch (error) {
    // The taxonomy's Void row, caught at the runner boundary: a response the
    // port itself could not turn into a decision (ticket 06 sends it as an
    // Error carrying a string `voidReason`). The Sample is a Void, is replaced
    // by the caller, and its Tape finishes honestly — no Verifier runs on an
    // execution that never ended. Anything else still escapes, unfinished.
    const voidReason = voidReasonOf(error);
    if (voidReason === null) throw error;
    const spent = spentFromEvents(tape.events);
    await tape.finish({
      outcome: null,
      void: voidReason,
      incomplete: true,
      requests: spent.requests,
      tokens: spent.tokens,
    });
    return {
      sampleId,
      kind,
      drawSeed,
      sandbox,
      outcome: null,
      void: voidReason,
      incomplete: true,
      stopped: 'void',
      finalText: null,
      requests: spent.requests,
      tokens: spent.tokens,
    };
  }
  await snapshotOnce();

  if (loop.stopped === 'budget') {
    // The Sample in flight is discarded (contracts section 12): no Verifier
    // runs, the Void says why, and the caller decides what happens next.
    await tape.finish({
      outcome: null,
      void: 'budget',
      incomplete: true,
      requests: loop.requests,
      tokens: loop.tokens,
    });
    return { sampleId, kind, drawSeed, sandbox, outcome: null, void: 'budget', incomplete: true, ...loop };
  }

  // The Verifier always runs on a finished or step-limited Sample, from its
  // own seed pool, so a replay's verifier seed never moves with the Actions.
  const verifierLaunch: ChildLaunch = {
    services: sampleServices,
    seeds: sampleServices.rng.fork('flakedx-verifier-seeds'),
    sandbox,
    taskDir: task.dir,
    clockOffsetMs,
  };
  const result = await launchChild(verifierLaunch, verifierPlan, manifest.verifier.timeoutMs);
  const outcome: Outcome = isChildError(result) ? 'fail' : 'pass';
  await tape.append(
    'verifier',
    {
      observation: childObservation(result),
      exitCode: result.exitCode,
      timedOut: result.timedOut,
      durationMs: result.durationMs,
      outcome,
      reason: result.timedOut ? 'verifier_timeout' : null,
    } as unknown as JsonValue,
  );
  // An Agent that stopped by its own exception is verified on the workspace
  // it left, and its Run is incomplete, as one that stopped at its Step limit.
  const incomplete = loop.stopped === 'step-limit' || loop.stopped === 'agent-crashed';
  await tape.finish({
    outcome,
    void: null,
    incomplete,
    requests: loop.requests,
    tokens: loop.tokens,
  });
  return {
    sampleId,
    kind,
    drawSeed,
    sandbox,
    outcome,
    void: null,
    incomplete,
    stopped: loop.stopped,
    finalText: loop.finalText,
    requests: loop.requests,
    tokens: loop.tokens,
  };
}

/** The Void row's carrier: an Error with a string `voidReason`, nothing else. */
function voidReasonOf(error: unknown): string | null {
  if (error instanceof Error && typeof (error as { voidReason?: unknown }).voidReason === 'string') {
    return (error as unknown as { voidReason: string }).voidReason;
  }
  return null;
}

/** What the events already on the Tape say was spent; the loop's counters are
 *  lost when it throws, but every call it made is already recorded. */
function spentFromEvents(events: readonly TapeEvent[]): { requests: number; tokens: number } {
  let requests = 0;
  let tokens = 0;
  for (const event of events) {
    if (event.kind === 'model_request') requests += 1;
    if (event.kind === 'model_response') {
      const usage = (event.data as { usage?: { inputTokens?: unknown; outputTokens?: unknown } }).usage;
      if (
        usage !== undefined &&
        typeof usage.inputTokens === 'number' &&
        typeof usage.outputTokens === 'number'
      ) {
        tokens += usage.inputTokens + usage.outputTokens;
      }
    }
  }
  return { requests, tokens };
}
