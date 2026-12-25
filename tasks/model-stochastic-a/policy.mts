// The Policy Model of the seeded Task model-stochastic-a (contracts section
// 19): the Model stochasticity control of spec section K. The Task itself is
// deterministic — its tools answer the same question with the same text, and
// its Verifier judges the same workspace the same way — so the only thing that
// can vary a Run's Outcome is this Model's own draw.
//
// The Model reads the two facts the Task names and writes their product. On
// about three draw seeds in ten it makes a plausible mistake instead: it takes
// the first rate listed in rates.txt, not the rate of the method the order
// names, and writes that product in good faith. The draw comes only from the
// rng the Sample was created with (`rng.int(10) < 3`: exactly three rolls in
// every ten), never from the clock, the Step count or the Observations, so the
// same draw seed behaves the same way every time.

/** The slice of a message the policy reads. */
interface SeenMessage {
  readonly role: string;
  readonly toolCallId?: string;
  readonly content?: string;
}

/** One Action the policy requests. */
interface PolicyAction {
  readonly id: string;
  readonly name: string;
  readonly args: Record<string, string>;
}

/** One `key: value` line per row of a workspace file, as a table. */
function table(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const line of text.split('\n')) {
    const colon = line.indexOf(':');
    if (colon > 0) out.set(line.slice(0, colon).trim(), line.slice(colon + 1).trim());
  }
  return out;
}

export default (ctx: { rng: { int(maxExclusive: number): number } }) => {
  // One draw per Sample, taken when the Model is created.
  const mistake = ctx.rng.int(10) < 3;
  let call = 0;
  let total = '';
  return {
    meta: {
      provider: 'policy',
      model: 'model-stochastic-a-policy',
      sampling: { temperature: null, maxOutputTokens: 256, reasoningEffort: null },
    },
    complete: async (request: { messages: readonly SeenMessage[] }) => {
      call += 1;
      const answer = (
        text: string,
        actions: readonly PolicyAction[],
        stopReason: 'end' | 'tool_calls',
      ) => ({
        decision: { text, actions, malformed: null },
        raw: null,
        usage: { inputTokens: 10, outputTokens: 5 },
        stopReason,
      });
      if (call === 1) {
        return answer(
          'Reading the rate table and the order.',
          [
            { id: 'c-1', name: 'read_file', args: { path: 'rates.txt' } },
            { id: 'c-2', name: 'read_file', args: { path: 'order.txt' } },
          ],
          'tool_calls',
        );
      }
      if (call === 2) {
        // The Observations answer the reads by tool call id, as they would any Model.
        const seen = (id: string): string => {
          const message = request.messages.find((one) => one.role === 'tool' && one.toolCallId === id);
          return message?.content ?? '';
        };
        const rates = table(seen('c-1'));
        const order = table(seen('c-2'));
        const method = mistake ? [...rates.keys()][0] : order.get('method');
        total = String(Number(order.get('items')) * Number(rates.get(method ?? '')));
        return answer(
          'Writing total.txt.',
          [{ id: 'c-3', name: 'write_file', args: { path: 'total.txt', content: total } }],
          'tool_calls',
        );
      }
      return answer(`The total is ${total}.`, [], 'end');
    },
  };
};
