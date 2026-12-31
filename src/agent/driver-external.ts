import { ApparatusError, ConfigurationError, type JsonValue, type Services } from '../core/index.ts';
import { parseResponse } from '../providers/index.ts';
import type { TapeWriter } from '../tape/index.ts';
import type { LoadedTask, TaskAgent, TaskAgentTool } from '../task/index.ts';
import {
  awaitExitAfterKill,
  childEnvironmentFor,
  spawnChild,
  type ChildPlan,
  type SpawnedChild,
  type Tool,
} from '../tools/index.ts';
import { EventChannel, type IncomingLine } from './channel.ts';
import { ack, parseAgentMessage, permit, proceed, refuse, toolResult, unknownTool, welcome, type ModelError } from './protocol.ts';

/**
 * The Driver of an external Agent (contracts section 24.4; ADR-0004): it runs
 * one Sample's Agent as a child process and writes the Tape itself, with the
 * events the reference loop writes and in the same order. The loop is not
 * owned here, it is gated: every Model call is a request the SDK makes before
 * the Agent calls its Model, and every proxied tool call is answered by
 * FlakeDx, so the budget, the Step limit and the workspace stay FlakeDx's.
 */

/** How often the Driver looks at the injected clock while the Agent runs. */
const POLL_MS = 20;
/** How long an Agent that said `done` is given to exit before its tree is killed. */
const DONE_GRACE_MS = 3000;
/** How long the Agent's last messages are given to arrive once it has exited. */
const DRAIN_GRACE_MS = 5000;

/** How the external Driver's run of one Sample ended, and what it cost. */
export interface ExternalRunResult {
  /** `final`: the Agent said `done`. `step-limit`: a Model call beyond the limit was refused. `budget`: the budget hook refused one. `agent-crashed`: the Agent exited without `done`. */
  readonly stopped: 'final' | 'step-limit' | 'budget' | 'agent-crashed';
  readonly finalText: string | null;
  readonly requests: number;
  readonly tokens: number;
}

/** What the external Driver needs: everything `runSample` keeps hold of around the Agent. */
export interface ExternalDriverDeps {
  readonly task: LoadedTask;
  readonly sampleId: string;
  /**
   * The Agent's program, resolved by `runSample` before the Sample's first
   * snapshot, as the Verifier's is: an Agent that cannot start is found before
   * the Sample spends anything.
   */
  readonly plan: ChildPlan;
  /** The Sample's own services: its stream is seeded by the draw seed. */
  readonly services: Services;
  readonly sandbox: string;
  readonly clockOffsetMs: number;
  readonly tape: TapeWriter;
  /** The Sample's runnable tools: a proxied tool is invoked through its entry here. */
  readonly tools: readonly Tool[];
  readonly maxSteps: number;
  /** The budget hook, consulted before every Model call is permitted. */
  readonly shouldStop?: () => boolean;
  /** Takes and records one snapshot of the sandbox. */
  readonly snapshot: () => Promise<void>;
}

/** The Void row's carrier for a provider that failed the Agent (contracts section 24.4). */
class ProviderFailedError extends Error {
  readonly voidReason: string;

  constructor(voidReason: string, message: string) {
    super(message);
    this.name = 'ProviderFailedError';
    this.voidReason = voidReason;
  }
}

/** Runs one Sample's external Agent and writes its Tape. Every event it earns is on the Tape when it returns. */
export async function runExternalAgent(deps: ExternalDriverDeps): Promise<ExternalRunResult> {
  const agent = deps.task.manifest.agent;
  if (agent === null) {
    throw new ApparatusError('the external Driver was asked to run a Task that names no external Agent');
  }
  const channel = await EventChannel.open({ sampleId: deps.sampleId, rng: deps.services.rng.fork('flakedx-events') });
  let child: SpawnedChild | null = null;
  try {
    // The Agent's own draw: from the Sample's stream alone, so the Sample is
    // reproducible from its draw seed.
    const seed = deps.services.rng.fork('flakedx-agent-seed').int(2 ** 32);
    const env = childEnvironmentFor(
      {
        services: deps.services,
        seeds: deps.services.rng,
        sandbox: deps.sandbox,
        taskDir: deps.task.dir,
        clockOffsetMs: deps.clockOffsetMs,
        envNames: agent.env,
      },
      seed,
      { FLAKEDX_EVENTS: channel.address },
    );
    child = spawnChild({ plan: deps.plan, cwd: deps.sandbox, env, timeoutMs: agent.timeoutMs });
    child.throwIfNotStarted();
    return await new ExternalSession(deps, agent, channel, child).run();
  } finally {
    // The Agent's tree does not outlive its Sample, whatever ended it.
    await channel.close();
    if (child !== null && !child.exited) {
      child.killTree();
      await awaitExitAfterKill(deps.services, () => child?.exited === true);
    }
  }
}

/** One Sample's conversation with an Agent over the channel. */
class ExternalSession {
  private readonly deps: ExternalDriverDeps;
  private readonly agent: TaskAgent;
  private readonly channel: EventChannel;
  private readonly child: SpawnedChild;
  /** The manifest's tools, by the name the Agent knows them by. */
  private readonly byOriginal: Map<string, TaskAgentTool>;
  private readonly toolByName: Map<string, Tool>;
  private readonly startedAt: number;

  private pending: Promise<IncomingLine | null>;
  private channelGone = false;
  private ticking: Promise<'tick'> | null = null;

  private helloed = false;
  private openModel: string | null = null;
  private openTool: { readonly id: string; readonly toolCallId: string; readonly name: string } | null = null;
  private done = false;
  private result: ExternalRunResult | null = null;
  private steps = 0;
  private requests = 0;
  private tokens = 0;
  private finalText: string | null = null;

  constructor(deps: ExternalDriverDeps, agent: TaskAgent, channel: EventChannel, child: SpawnedChild) {
    this.deps = deps;
    this.agent = agent;
    this.channel = channel;
    this.child = child;
    this.byOriginal = new Map(agent.tools.map((tool) => [tool.original, tool] as const));
    this.toolByName = new Map(deps.tools.map((tool) => [tool.declaration.name, tool] as const));
    this.startedAt = deps.services.clock.now();
    this.pending = channel.next();
  }

  async run(): Promise<ExternalRunResult> {
    const deadline = this.startedAt + this.agent.timeoutMs;
    for (;;) {
      this.child.throwIfNotStarted();
      if (this.result !== null) return this.result;
      if (this.done) return this.finishAfterDone();
      if (this.child.exited) return this.finishAfterExit(false);
      if (this.now() >= deadline) {
        this.child.killTree();
        await awaitExitAfterKill(this.deps.services, () => this.child.exited);
        return this.finishAfterExit(true);
      }
      const first = this.channelGone ? await this.tick() : await Promise.race([this.pending, this.tick()]);
      if (first === 'tick') continue;
      // Only now is the next `next` asked: one waiter at a time.
      this.pending = this.channel.next();
      if (first === null) {
        this.channelGone = true;
        continue;
      }
      await this.handle(first);
    }
  }

  /**
   * One message, in the order the contract keeps: `hello` before anything
   * else, one call open at a time, an answer only to an open call. Anything
   * else is an apparatus error naming it: the Tape cannot hold it.
   */
  private async handle(line: IncomingLine): Promise<void> {
    const message = parseAgentMessage(line.text);
    const tape = this.deps.tape;
    if (message.type === 'hello') {
      if (this.helloed) throw violation(`a second "hello"`);
      this.helloed = true;
      await tape.append('note', json({ hello: { sdk: message.sdk, runtime: message.runtime, entry: message.entry } }));
      this.channel.reply(
        line,
        welcome(this.agent.profile, this.deps.maxSteps, this.agent.tools.map((tool) => ({ ...tool }))),
      );
      return;
    }
    if (!this.helloed) throw violation(`"${message.type}" before "hello"`);
    switch (message.type) {
      case 'model_request': {
        this.requireNothingOpen('a "model_request"');
        // The budget hook first, as the reference loop has it: when the caller
        // says stop, the Sample in flight is discarded, whatever the Step limit.
        if (this.deps.shouldStop?.() === true) {
          await tape.append('note', json({ refused: { call: 'model', reason: 'budget' } }));
          this.channel.reply(line, refuse(message.id, 'budget'));
          this.result = this.soFar('budget');
          return;
        }
        if (this.steps >= this.deps.maxSteps) {
          await tape.append('note', json({ refused: { call: 'model', reason: 'step-limit' } }));
          this.channel.reply(line, refuse(message.id, 'step-limit'));
          this.result = this.soFar('step-limit');
          return;
        }
        if (message.queued) await tape.append('note', json({ serialized: { call: 'model' } }));
        await tape.append('model_request', json({ messages: message.messages, tools: message.tools, params: message.params }));
        this.requests += 1;
        this.openModel = message.id;
        this.channel.reply(line, permit(message.id));
        return;
      }
      case 'model_response': {
        this.requireOpenModel(message, 'a "model_response"');
        this.tokens += message.usage.inputTokens + message.usage.outputTokens;
        this.steps += 1;
        await tape.append('model_response', json({
          decision: message.decision,
          raw: message.raw,
          stopReason: message.stopReason,
          usage: message.usage,
        }));
        this.finalText = message.decision.text;
        this.openModel = null;
        return;
      }
      case 'model_retry': {
        this.requireOpenModel(message, 'a "model_retry"');
        // The Agent's retries are its behaviour: recorded, and waited for by nobody.
        await tape.append('note', json({ modelRetry: { attempt: message.attempt, waitMs: message.waitMs, error: message.error } }));
        return;
      }
      case 'model_error': {
        this.requireOpenModel(message, 'a "model_error"');
        if (message.error.status !== null) this.classify(message.error);
        await tape.append('note', json({ modelError: message.error }));
        this.openModel = null;
        return;
      }
      case 'tool_start': {
        this.requireNothingOpen('a "tool_start"');
        const declared = this.byOriginal.get(message.name);
        if (declared === undefined) {
          await tape.append('note', json({ undeclared: { name: message.name } }));
          this.channel.reply(line, unknownTool(message.id));
          return;
        }
        if (message.queued) await tape.append('note', json({ serialized: { call: 'tool' } }));
        await tape.append('action', json({ toolCallId: message.toolCallId, name: declared.name, args: message.args }));
        // Every declared tool of an external Agent is opaque (contracts section 24.2).
        await this.deps.snapshot();
        if (declared.mode === 'observed') {
          this.openTool = { id: message.id, toolCallId: message.toolCallId, name: declared.name };
          this.channel.reply(line, proceed(message.id));
          return;
        }
        const tool = this.toolByName.get(declared.name);
        if (tool === undefined) {
          throw new ApparatusError(`no runnable tool for the proxied tool "${declared.name}", though the manifest declares it`);
        }
        const result = await tool.invoke(message.args);
        await this.deps.snapshot();
        await tape.append(
          'observation',
          json({ toolCallId: message.toolCallId, name: declared.name, content: result.text, isError: result.isError }),
        );
        this.channel.reply(line, toolResult(message.id, result.text, result.isError));
        return;
      }
      case 'tool_end': {
        if (this.openTool === null || this.openTool.id !== message.id) {
          throw violation(`a "tool_end" for a tool call that is not open`);
        }
        const open = this.openTool;
        await this.deps.snapshot();
        await tape.append(
          'observation',
          json({ toolCallId: open.toolCallId, name: open.name, content: message.text, isError: message.isError }),
        );
        this.openTool = null;
        this.channel.reply(line, ack(message.id));
        return;
      }
      case 'note':
        await tape.append('note', json({ agent: message.note }));
        return;
      case 'done':
        this.requireNothingOpen('"done"');
        this.done = true;
        return;
      case 'failed': {
        await tape.append('note', json({ failed: message.error }));
        // A provider that failed the Agent is the Void row, not a crash; the
        // taxonomy decides which, from the status when there is one.
        if (message.error.status !== null) this.classify(message.error);
        if (message.error.kind === 'transport' || message.error.kind === 'rate-limit') {
          throw new ProviderFailedError(
            message.error.kind,
            `the provider failed the Agent (${message.error.kind}): ${message.error.message}`,
          );
        }
        return;
      }
      default:
        return;
    }
  }

  /** `done`: the Agent is given a moment to exit, and its tree is killed if it does not. */
  private async finishAfterDone(): Promise<ExternalRunResult> {
    const until = this.now() + DONE_GRACE_MS;
    while (!this.child.exited && this.now() < until) await this.tick();
    await this.drain();
    return this.soFar('final');
  }

  /** An exit: what the Agent sent last is read first, then the exit is the crash row. */
  private async finishAfterExit(timedOut: boolean): Promise<ExternalRunResult> {
    await this.drain();
    if (this.result !== null) return this.result;
    if (this.done) return this.soFar('final');
    if (!this.helloed) {
      throw new ConfigurationError(
        `the Agent ${describe(this.child)} before it reported to FlakeDx; is flakedx_sdk.instrument(...) around its entry point?` +
          stderrOf(this.child),
      );
    }
    await this.deps.tape.append(
      'note',
      json({ exit: { code: this.child.exitCode, signal: this.child.signal, timedOut, stderr: this.child.stderr() } }),
    );
    return this.soFar('agent-crashed');
  }

  /**
   * Reads whatever the Agent sent before it exited: its connection closes
   * with it, and everything it wrote has arrived by then.
   */
  private async drain(): Promise<void> {
    const until = this.now() + DRAIN_GRACE_MS;
    while (this.channel.connections > 0 && this.now() < until) await this.tick();
    for (;;) {
      const line = this.channelGone ? null : await Promise.race([this.pending, Promise.resolve<IncomingLine | null | 'none'>('none')]);
      if (line === 'none' || line === null) {
        this.channelGone = true;
        return;
      }
      this.pending = this.channel.next();
      await this.handle(line);
    }
  }

  /**
   * The one table for both Agents (contracts sections 12 and 24.4): the
   * provider's own status, headers and body through the provider module's
   * parser. A daily limit pauses the Diagnosis, a configuration or apparatus
   * row aborts it; a rate limit, a transport failure and a response the Agent
   * can see are the Agent's to handle, and are only recorded.
   */
  private classify(error: ModelError): void {
    const parsed = parseResponse(error.status ?? 0, { ...error.headers }, error.body ?? '');
    if (parsed.kind !== 'error') return;
    const row = parsed.error.class;
    if (row === 'daily-limit' || row === 'configuration' || row === 'apparatus') throw parsed.error;
  }

  private requireOpenModel(message: { readonly id: string }, what: string): void {
    if (this.openModel === null) throw violation(`${what} for a Model call that is not open`);
    if (this.openModel !== message.id) throw violation(`${what} for Model call "${message.id}" while "${this.openModel}" is open`);
  }

  private requireNothingOpen(what: string): void {
    if (this.openModel !== null) throw violation(`${what} while the Model call "${this.openModel}" is open`);
    if (this.openTool !== null) throw violation(`${what} while the tool call "${this.openTool.toolCallId}" is open`);
  }

  private soFar(stopped: ExternalRunResult['stopped']): ExternalRunResult {
    return { stopped, finalText: this.finalText, requests: this.requests, tokens: this.tokens };
  }

  private now(): number {
    return this.deps.services.clock.now();
  }

  /** One pending wait on the injected sleeper at a time, as `runChild` polls. */
  private tick(): Promise<'tick'> {
    if (this.ticking === null) {
      this.ticking = this.deps.services.sleeper.sleep(POLL_MS).then(() => {
        this.ticking = null;
        return 'tick' as const;
      });
    }
    return this.ticking;
  }
}

/** The shapes here are JSON by construction, parsed as they arrived; the Tape's own serialisation is the enforcement point. */
function json(value: unknown): JsonValue {
  return value as JsonValue;
}

/** A message that breaks the order of the contract (contracts section 24.3). */
function violation(what: string): ApparatusError {
  return new ApparatusError(`the Agent sent ${what}: the SDK must execute one call at a time, in the order the Agent issued them`);
}

function describe(child: SpawnedChild): string {
  if (child.exited) {
    return child.exitCode === null ? 'was killed by a signal' : `exited with code ${child.exitCode}`;
  }
  return 'could not be started';
}

function stderrOf(child: SpawnedChild): string {
  const stderr = child.stderr().trim();
  return stderr === '' ? '' : `\n--- the Agent's stderr ---\n${stderr}`;
}
