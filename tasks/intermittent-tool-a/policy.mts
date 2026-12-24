// The Policy Model of the seeded Task intermittent-tool-a (contracts section
// 19): a Model that runs the build once. When the build errors it gives up —
// it ends with a failure summary and never retries — and when the build
// succeeds it ends happily. Deterministic given the Observations it saw, so
// the only thing that can vary a Run's Outcome is the command's own draw.

export default () => {
  let call = 0;
  return {
    meta: {
      provider: 'policy',
      model: 'intermittent-tool-a-policy',
      sampling: { temperature: null, maxOutputTokens: 256, reasoningEffort: null },
    },
    complete: async (request: { messages: Array<{ role: string; isError?: boolean }> }) => {
      call += 1;
      if (call === 1) {
        return {
          decision: {
            text: 'Building the report.',
            actions: [{ id: 'c-1', name: 'build_report', args: {} }],
            malformed: null,
          },
          raw: null,
          usage: { inputTokens: 10, outputTokens: 5 },
          stopReason: 'tool_calls',
        };
      }
      // The second call answers the build's Observation: give up on an error,
      // finish happily on a success. No retry, ever.
      const last = request.messages[request.messages.length - 1];
      const buildFailed = last !== undefined && last.role === 'tool' && last.isError === true;
      return {
        decision: {
          text: buildFailed ? 'The build failed. Giving up.' : 'The report is built.',
          actions: [],
          malformed: null,
        },
        raw: null,
        usage: { inputTokens: 10, outputTokens: 5 },
        stopReason: 'end',
      };
    },
  };
};
