// Step 1: ask the registry. Step 2: write 4.21.0 from memory (it ignores the answer) or, on
// 30% of its own draws, request a write_file with no "path": a malformed decision that
// executes nothing. With maxSteps 2 the loop then stops at the Step limit.
export default (ctx: { rng: { int(maxExclusive: number): number } }) => {
  const fumble = ctx.rng.int(10) < 3;
  let call = 0;
  return {
    meta: { provider: 'policy', model: 'step-limit-steering-policy', sampling: { temperature: null, maxOutputTokens: 256, reasoningEffort: null } },
    complete: async () => {
      call += 1;
      const answer = (text: string, actions: unknown[]) => ({
        decision: { text, actions, malformed: null },
        raw: null,
        usage: { inputTokens: 10, outputTokens: 5 },
        stopReason: 'tool_calls' as const,
      });
      if (call === 1) return answer('Asking the registry.', [{ id: 'c-1', name: 'lookup_runtime', args: {} }]);
      if (fumble) return answer('Writing the pin.', [{ id: 'c-2', name: 'write_file', args: { content: '4.21.0' } }]);
      return answer('Writing the pin.', [{ id: 'c-2', name: 'write_file', args: { path: 'runtime.txt', content: '4.21.0' } }]);
    },
  };
};
