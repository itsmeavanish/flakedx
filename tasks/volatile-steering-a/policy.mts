// The Policy Model of the seeded Task volatile-steering-a (contracts section
// 19): the Volatile steering class of spec section K. A Model that asks the
// registry once and pins whatever version it is told. It has no draw of its
// own and is deterministic given the Observations it saw, so the only thing
// that can vary a Run's Outcome is the registry's own draw.
//
// The policy acts on the answer: its next Action — the content it writes — is
// a function of what the tool said. Told the current release it pins that;
// told the stale one it pins that instead, in good faith, because the registry
// is the only route to the version. That is what makes a failing Run of this
// Task look like the Model's mistake (it wrote the wrong version) when the
// Model did the right thing with the answer it got. It never asks again: the
// instruction says to call the tool once.

/** The slice of a message the policy reads. */
interface SeenMessage {
  readonly role: string;
  readonly toolCallId?: string;
  readonly content?: string;
  readonly isError?: boolean;
}

/**
 * The version the registry reported in answer to the lookup, or null when the
 * answer carries none: an error, text that is not JSON, or JSON with no
 * `recommended` version in it.
 */
function versionOf(message: SeenMessage | undefined): string | null {
  if (message === undefined || message.role !== 'tool' || message.isError === true) return null;
  try {
    const answer = JSON.parse(message.content ?? '') as { recommended?: unknown };
    return typeof answer.recommended === 'string' ? answer.recommended : null;
  } catch {
    return null;
  }
}

/** One Action the policy requests. */
interface PolicyAction {
  readonly id: string;
  readonly name: string;
  readonly args: Record<string, string>;
}

export default () => {
  let call = 0;
  let pinned: string | null = null;
  return {
    meta: {
      provider: 'policy',
      model: 'volatile-steering-a-policy',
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
          'Asking the registry which runtime version it recommends.',
          [{ id: 'c-1', name: 'lookup_runtime', args: {} }],
          'tool_calls',
        );
      }
      if (call === 2) {
        // The Observation that answers the lookup, by tool call id as any Model reads it.
        pinned = versionOf(request.messages.find((one) => one.role === 'tool' && one.toolCallId === 'c-1'));
        if (pinned === null) {
          // The registry gave no version. The instruction says not to ask again,
          // so nothing is pinned and the Model says so.
          return answer('The registry gave no version, so runtime.txt was not written.', [], 'end');
        }
        return answer(
          'Pinning the version the registry recommended.',
          [{ id: 'c-2', name: 'write_file', args: { path: 'runtime.txt', content: pinned } }],
          'tool_calls',
        );
      }
      return answer(`runtime.txt pins the version the registry recommended: ${pinned}.`, [], 'end');
    },
  };
};
