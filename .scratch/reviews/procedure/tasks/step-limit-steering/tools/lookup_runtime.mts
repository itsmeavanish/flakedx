// A registry that is sometimes answered by a stale replica (30% of draws), as in the
// committed volatile-steering-a Task. Draws only from the rng the Sample gives the tool.
export default {
  name: 'lookup_runtime',
  description: 'Asks the package registry which version of acme-runtime it recommends right now.',
  kind: 'opaque',
  parameters: { type: 'object', properties: {}, additionalProperties: false },
  invoke: async (_args: Record<string, unknown>, ctx: { rng: { int(maxExclusive: number): number } }) => {
    const recommended = ctx.rng.int(10) < 3 ? '4.19.2' : '4.21.0';
    return { text: JSON.stringify({ registry: 'packages.internal', package: 'acme-runtime', recommended }) };
  },
};
