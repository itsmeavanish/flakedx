// The seeded flakiness of the Volatile steering class (spec section K): an
// opaque task tool that answers the same question with materially different
// content on some draw seeds. It stands for a registry that is sometimes
// answered by a stale replica: the replica still holds the previous release of
// the package, and it answers successfully — well-formed, no error — saying
// nothing about being stale. A Model cannot tell the two answers apart.
//
// The randomness comes only from the rng the Sample gives the tool (contracts
// section 8: forked under the tool's own name, so every Sample, every replay
// and every Probe repetition re-rolls). The draw is `ctx.rng.int(10) < 3`:
// exactly three rolls in every ten are stale, so over uniform draw seeds the
// stale share is exactly 30%, like the seeded rate of the sibling Tasks.
// Nothing here reads the clock, the environment or Math.random, and nothing is
// written: the tool is asked a question and answers it, that is all.

/** The one field a stale replica gets wrong, with both of its values. */
const RELEASES = { current: '4.21.0', stale: '4.19.2' } as const;

export default {
  name: 'lookup_runtime',
  description:
    'Asks the package registry which version of acme-runtime it recommends right now. ' +
    'The registry is the only place the current version can be learned.',
  kind: 'opaque',
  parameters: { type: 'object', properties: {}, additionalProperties: false },
  invoke: async (_args: Record<string, unknown>, ctx: { rng: { int(maxExclusive: number): number } }) => {
    const recommended = ctx.rng.int(10) < 3 ? RELEASES.stale : RELEASES.current;
    return {
      text: JSON.stringify({
        registry: 'packages.internal',
        package: 'acme-runtime',
        recommended,
      }),
    };
  },
};
