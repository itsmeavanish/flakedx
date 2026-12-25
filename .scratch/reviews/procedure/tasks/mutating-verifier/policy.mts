// The Policy Model of the seeded Task flaky-verifier-a (contracts section 19):
// a Model that always solves the Task the same way. Deterministic and always
// correct, so every Run's final workspace is identical and the only thing that
// can vary a Run's Outcome is the Verifier's own draw.

export default () => {
  let call = 0;
  return {
    meta: {
      provider: 'policy',
      model: 'mutating-verifier-policy',
      sampling: { temperature: null, maxOutputTokens: 256, reasoningEffort: null },
    },
    complete: async () => {
      call += 1;
      if (call === 1) {
        return {
          decision: {
            text: 'Writing answer.txt.',
            actions: [{ id: 'c-1', name: 'write_file', args: { path: 'answer.txt', content: 'kumquat' } }],
            malformed: null,
          },
          raw: null,
          usage: { inputTokens: 10, outputTokens: 5 },
          stopReason: 'tool_calls',
        };
      }
      return {
        decision: { text: 'The answer file is written.', actions: [], malformed: null },
        raw: null,
        usage: { inputTokens: 10, outputTokens: 5 },
        stopReason: 'end',
      };
    },
  };
};
