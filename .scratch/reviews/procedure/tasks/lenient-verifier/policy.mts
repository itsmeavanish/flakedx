// A Model that writes the right word on 70% of its draws and a wrong one on 30%.
export default (ctx: { rng: { int(maxExclusive: number): number } }) => {
  const word = ctx.rng.int(10) < 3 ? 'durian' : 'kumquat';
  let call = 0;
  return {
    meta: { provider: 'policy', model: 'lenient-verifier-policy', sampling: { temperature: null, maxOutputTokens: 256, reasoningEffort: null } },
    complete: async () => {
      call += 1;
      if (call === 1) {
        return {
          decision: { text: 'Writing answer.txt.', actions: [{ id: 'c-1', name: 'write_file', args: { path: 'answer.txt', content: word } }], malformed: null },
          raw: null,
          usage: { inputTokens: 10, outputTokens: 5 },
          stopReason: 'tool_calls',
        };
      }
      return {
        decision: { text: `The answer file is written: ${word}.`, actions: [], malformed: null },
        raw: null,
        usage: { inputTokens: 10, outputTokens: 5 },
        stopReason: 'end',
      };
    },
  };
};
