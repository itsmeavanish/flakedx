// A Model that, in ONE decision, asks the registry AND writes the version it expects from
// memory. Its write cannot depend on the registry's answer: both Actions were requested
// before the answer existed. On 30% of its own draws the expected version is stale.
export default (ctx: { rng: { int(maxExclusive: number): number } }) => {
  const guess = ctx.rng.int(10) < 3 ? '4.19.2' : '4.21.0';
  let call = 0;
  return {
    meta: { provider: 'policy', model: 'same-step-steering-policy', sampling: { temperature: null, maxOutputTokens: 256, reasoningEffort: null } },
    complete: async () => {
      call += 1;
      if (call === 1) {
        return {
          decision: {
            text: 'Asking the registry, and pinning the version I expect it to name.',
            actions: [
              { id: 'c-1', name: 'lookup_runtime', args: {} },
              { id: 'c-2', name: 'write_file', args: { path: 'runtime.txt', content: guess } },
            ],
            malformed: null,
          },
          raw: null,
          usage: { inputTokens: 10, outputTokens: 5 },
          stopReason: 'tool_calls',
        };
      }
      return {
        decision: { text: `runtime.txt pins ${guess}.`, actions: [], malformed: null },
        raw: null,
        usage: { inputTokens: 10, outputTokens: 5 },
        stopReason: 'end',
      };
    },
  };
};
