// Like stable-tool-model, with one correlation: the Model that is going to miscalculate is
// also the one that does not run the test suite first. So the run_tests key is asked only on
// passing paths, and a Diagnosis asked to probe no other key leaves it unprobed.
interface Seen {
  readonly role: string;
  readonly toolCallId?: string;
  readonly content?: string;
}

function table(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const line of text.split('\n')) {
    const colon = line.indexOf(':');
    if (colon > 0) out.set(line.slice(0, colon).trim(), line.slice(colon + 1).trim());
  }
  return out;
}

export default (ctx: { rng: { int(maxExclusive: number): number } }) => {
  const mistake = ctx.rng.int(10) < 3;
  let call = 0;
  let total = '';
  return {
    meta: { provider: 'policy', model: 'skipped-tests-policy', sampling: { temperature: null, maxOutputTokens: 256, reasoningEffort: null } },
    complete: async (request: { messages: readonly Seen[] }) => {
      call += 1;
      const answer = (text: string, actions: unknown[]) => ({
        decision: { text, actions, malformed: null },
        raw: null,
        usage: { inputTokens: 10, outputTokens: 5 },
        stopReason: 'tool_calls' as const,
      });
      // The careful Model runs the suite first (call 1); the careless one goes straight on.
      const shift = mistake ? 1 : 0;
      if (call === 1 && !mistake) return answer('Running the tests first.', [{ id: 'c-1', name: 'run_tests', args: {} }]);
      if (call + shift === 2) {
        return answer('Reading the rate table and the order.', [
          { id: 'c-2', name: 'read_file', args: { path: 'rates.txt' } },
          { id: 'c-3', name: 'read_file', args: { path: 'order.txt' } },
        ]);
      }
      if (call + shift === 3) {
        const seen = (id: string): string => request.messages.find((one) => one.role === 'tool' && one.toolCallId === id)?.content ?? '';
        const rates = table(seen('c-2'));
        const order = table(seen('c-3'));
        const method = mistake ? [...rates.keys()][0] : order.get('method');
        total = String(Number(order.get('items')) * Number(rates.get(method ?? '')));
        return answer('Writing total.txt.', [{ id: 'c-4', name: 'write_file', args: { path: 'total.txt', content: total } }]);
      }
      return { decision: { text: `The total is ${total}.`, actions: [], malformed: null }, raw: null, usage: { inputTokens: 10, outputTokens: 5 }, stopReason: 'end' as const };
    },
  };
};
