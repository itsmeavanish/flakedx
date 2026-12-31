import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { unlink } from 'node:fs/promises';
import type { Rng } from '../core/index.ts';

/**
 * The channel between FlakeDx and an Agent's process (contracts section 24.3):
 * a named pipe on Windows, a Unix socket elsewhere, created before the Agent
 * is started and named to it in `FLAKEDX_EVENTS`. UTF-8 JSON objects, one per
 * line. Any number of connections are accepted and their messages are served
 * one at a time, in the order they arrive; an answer goes back on the
 * connection its request came from.
 *
 * Nothing here waits on a clock: a message resolves `next()` when it arrives.
 */

/** What `EventChannel.open` needs. */
export interface ChannelOptions {
  /** Names the channel, beside eight hex digits drawn from `rng`. */
  readonly sampleId: string;
  readonly rng: Rng;
}

/** One line as it arrived: its text, and the connection it came from. */
export interface IncomingLine {
  readonly text: string;
  /** Opaque to the caller: pass it back to `reply`. */
  readonly from: Connection;
}

/** A connection to the channel, as `reply` names it. */
export interface Connection {
  /** For the channel's own bookkeeping. */
  readonly id: number;
}

export class EventChannel {
  private readonly server: net.Server;
  private readonly socketFile: string | null;
  private readonly lines: IncomingLine[] = [];
  private waiter: ((line: IncomingLine | null) => void) | null = null;
  private readonly sockets = new Map<net.Socket, Connection>();
  private readonly idleWaiters: (() => void)[] = [];
  private nextConnection = 1;
  private closed = false;

  private constructor(address: string, server: net.Server, socketFile: string | null) {
    this.address = address;
    this.server = server;
    this.socketFile = socketFile;
  }

  /** Where the Agent reaches the channel: the value of `FLAKEDX_EVENTS`. */
  readonly address: string;

  /** Creates the channel and starts listening. */
  static open(options: ChannelOptions): Promise<EventChannel> {
    const hex = Array.from({ length: 8 }, () => options.rng.int(16).toString(16)).join('');
    const name = `flakedx-${options.sampleId}-${hex}`;
    const address = process.platform === 'win32' ? `\\\\.\\pipe\\${name}` : path.join(os.tmpdir(), `${name}.sock`);
    const socketFile = process.platform === 'win32' ? null : address;
    return new Promise((resolve, reject) => {
      const server = net.createServer();
      server.once('error', reject);
      server.listen(address, () => {
        const channel = new EventChannel(address, server, socketFile);
        server.removeListener('error', reject);
        server.on('error', () => channel.fail());
        server.on('connection', (socket) => channel.accept(socket));
        resolve(channel);
      });
    });
  }

  /**
   * The next message, when it arrives; null once the channel is closed. One
   * caller at a time: a second call while one waits is an apparatus mistake.
   */
  next(): Promise<IncomingLine | null> {
    const line = this.lines.shift();
    if (line !== undefined) return Promise.resolve(line);
    if (this.closed) return Promise.resolve(null);
    if (this.waiter !== null) {
      return Promise.reject(new Error('EventChannel.next was called while another call was still waiting'));
    }
    return new Promise((resolve) => {
      this.waiter = resolve;
    });
  }

  /** How many connections are open. */
  get connections(): number {
    return this.sockets.size;
  }

  /**
   * Resolves once no connection is open. A process that has exited closes
   * its connection, and everything it wrote before that has arrived by then:
   * this is how the Driver knows a queue is drained.
   */
  whenIdle(): Promise<void> {
    if (this.sockets.size === 0) return Promise.resolve();
    return new Promise((resolve) => this.idleWaiters.push(resolve));
  }

  /** Writes one message as a line to the connection `to` came from. */
  reply(to: IncomingLine, message: object): void {
    const socket = [...this.sockets].find(([, connection]) => connection === to.from)?.[0];
    // A connection that is gone gets no answer; the Driver learns of it by the exit.
    socket?.write(`${JSON.stringify(message)}\n`);
  }

  /** Stops listening and drops every connection; a pending `next` answers null. */
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    for (const socket of this.sockets.keys()) socket.destroy();
    this.sockets.clear();
    this.letIdleWaitersGo();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
    this.letNextGo(null);
    if (this.socketFile !== null) await unlink(this.socketFile).catch(() => undefined);
  }

  private accept(socket: net.Socket): void {
    if (this.closed) {
      socket.destroy();
      return;
    }
    const connection: Connection = { id: this.nextConnection };
    this.nextConnection += 1;
    this.sockets.set(socket, connection);
    socket.setEncoding('utf8');
    let buffer = '';
    socket.on('data', (chunk: string) => {
      buffer += chunk;
      // Only whole lines are messages. What is left when the connection ends
      // is a torn tail, and is dropped as one.
      for (let end = buffer.indexOf('\n'); end >= 0; end = buffer.indexOf('\n')) {
        this.deliver({ text: buffer.slice(0, end), from: connection });
        buffer = buffer.slice(end + 1);
      }
    });
    const drop = (): void => {
      if (this.sockets.delete(socket) && this.sockets.size === 0) this.letIdleWaitersGo();
    };
    socket.on('end', drop);
    socket.on('close', drop);
    socket.on('error', drop);
  }

  private deliver(line: IncomingLine): void {
    const waiter = this.waiter;
    if (waiter === null) {
      this.lines.push(line);
      return;
    }
    this.letNextGo(line);
  }

  private letNextGo(line: IncomingLine | null): void {
    const waiter = this.waiter;
    this.waiter = null;
    waiter?.(line);
  }

  private letIdleWaitersGo(): void {
    for (const resolve of this.idleWaiters.splice(0)) resolve();
  }

  /**
   * The listener itself failed. The channel is one that has closed from then
   * on: what waited on it is let go, and the Agent's exit is how the caller
   * learns what became of its run.
   */
  private fail(): void {
    if (this.closed) return;
    this.closed = true;
    this.lines.length = 0;
    this.letNextGo(null);
  }
}
