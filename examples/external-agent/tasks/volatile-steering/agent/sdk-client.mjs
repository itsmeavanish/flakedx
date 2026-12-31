import net from 'node:net';

/**
 * A minimal SDK for FlakeDx's channel (contracts section 24.3): it speaks the
 * protocol the way the Python SDK does, in plain Node. It is the test
 * fixture's and the example's SDK, not a supported one: a real Agent uses
 * `flakedx-sdk`.
 *
 * Outside FlakeDx (`FLAKEDX_EVENTS` absent) `open` answers null, so the same
 * Agent code runs unchanged in production.
 */

let nextId = 0;

/** What FlakeDx answered a call with, when it refused it. */
export class Refused extends Error {
  constructor(reason) {
    super(`FlakeDx refused the call: ${reason}`);
    this.reason = reason;
  }
}

export class Sdk {
  constructor(socket) {
    this.socket = socket;
    this.queue = [];
    this.waiter = null;
    this.buffer = '';
    this.closed = false;
    /** The manifest's tools, by the name this Agent knows them by. */
    this.tools = new Map();
    this.maxSteps = 0;
    socket.setEncoding('utf8');
    socket.on('data', (chunk) => this.onData(chunk));
    socket.on('close', () => {
      this.closed = true;
      this.wake(null);
    });
    socket.on('error', () => {
      this.closed = true;
      this.wake(null);
    });
  }

  /** Connects, says hello, and waits for welcome. Null outside FlakeDx. */
  static async open() {
    const address = process.env.FLAKEDX_EVENTS;
    if (address === undefined || address === '') return null;
    const socket = net.connect(address);
    await new Promise((resolve, reject) => {
      socket.once('connect', resolve);
      socket.once('error', reject);
    });
    const sdk = new Sdk(socket);
    sdk.send({ type: 'hello', sdk: 'scripted-sdk/0.1.0', runtime: process.version, entry: 'scripted-agent.mjs' });
    const welcome = await sdk.receive();
    if (welcome === null || welcome.type !== 'welcome') {
      throw new Error(`expected welcome, got ${JSON.stringify(welcome)}`);
    }
    sdk.maxSteps = welcome.maxSteps;
    for (const tool of welcome.tools) sdk.tools.set(tool.original, tool);
    return sdk;
  }

  /** The next message from FlakeDx, or null once the channel closed. */
  receive() {
    const queued = this.queue.shift();
    if (queued !== undefined) return Promise.resolve(queued);
    if (this.closed) return Promise.resolve(null);
    return new Promise((resolve) => {
      this.waiter = resolve;
    });
  }

  send(message) {
    this.socket.write(`${JSON.stringify(message)}\n`);
  }

  /** Sends a message that carries an id, and answers FlakeDx's reply to that id. */
  async request(message) {
    this.send(message);
    const answer = await this.receive();
    if (answer === null) throw new Error('FlakeDx closed the channel');
    if (answer.id !== message.id) throw new Error(`expected an answer to ${message.id}, got ${JSON.stringify(answer)}`);
    return answer;
  }

  /**
   * One Model call, as the Python SDK's middleware makes it: the request
   * first, and the Model only once FlakeDx permitted it. Resolves to the
   * permit; throws `Refused` when the budget or the Step limit said no.
   */
  async modelCall({ messages, tools, params, queued }) {
    const id = `m-${++nextId}`;
    const answer = await this.request({ type: 'model_request', id, ...(queued ? { queued: true } : {}), messages, tools, params });
    if (answer.type === 'refuse') throw new Refused(answer.reason);
    return id;
  }

  /** What the Model answered, once the call was made. */
  modelResponse(id, decision, stopReason, usage) {
    this.send({
      type: 'model_response',
      id,
      decision,
      raw: { id: `resp-${id}`, decision },
      stopReason,
      usage: usage ?? { inputTokens: 100, outputTokens: 10 },
    });
  }

  /**
   * One tool call, as the Python SDK routes it: a proxied tool is executed by
   * FlakeDx and its answer returned; an observed tool is executed here, after
   * FlakeDx said to proceed, and its answer reported; a tool the Task does not
   * declare is executed here and nothing is recorded of it.
   */
  async toolCall({ toolCallId, name, args, queued, execute }) {
    const id = `t-${++nextId}`;
    const answer = await this.request({ type: 'tool_start', id, ...(queued ? { queued: true } : {}), toolCallId, name, args });
    if (answer.type === 'unknown_tool') {
      return { undeclared: true, result: execute ? await execute(args) : null };
    }
    if (answer.type === 'tool_result') return { proxied: true, result: { text: answer.text, isError: answer.isError } };
    if (answer.type !== 'proceed') throw new Error(`expected tool_result or proceed, got ${JSON.stringify(answer)}`);
    const result = execute ? await execute(args) : { text: '', isError: false };
    const ack = await this.request({ type: 'tool_end', id, text: result.text, isError: result.isError === true });
    if (ack.type !== 'ack') throw new Error(`expected ack, got ${JSON.stringify(ack)}`);
    return { observed: true, result };
  }

  note(note) {
    this.send({ type: 'note', note });
  }

  modelRetry(id, attempt, error) {
    this.send({ type: 'model_retry', id, attempt, waitMs: 100, error });
  }

  modelError(id, error) {
    this.send({ type: 'model_error', id, error });
  }

  done() {
    this.send({ type: 'done' });
  }

  failed(error) {
    this.send({ type: 'failed', error });
  }

  /** Ends the session the way the Python SDK's context manager does: `done`, or `failed` on an exception. */
  async finish(run) {
    try {
      const value = await run();
      this.done();
      return value;
    } catch (error) {
      if (error instanceof Refused) throw error;
      this.failed({
        status: null,
        headers: {},
        body: null,
        kind: 'agent',
        message: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
      });
      throw error;
    }
  }

  close() {
    this.socket.end();
  }

  onData(chunk) {
    this.buffer += chunk;
    for (let end = this.buffer.indexOf('\n'); end >= 0; end = this.buffer.indexOf('\n')) {
      const line = this.buffer.slice(0, end);
      this.buffer = this.buffer.slice(end + 1);
      this.wake(JSON.parse(line));
    }
  }

  wake(message) {
    const waiter = this.waiter;
    this.waiter = null;
    if (waiter !== null) waiter(message);
    else if (message !== null) this.queue.push(message);
  }
}
