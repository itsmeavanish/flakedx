import { canonicalJson, sha256Hex, type JsonValue } from '../core/index.ts';
import { canonicalForm } from '../canon/index.ts';

/**
 * The Probe, Stage 2's experiment (spec sections H and J; ADR-0001: a claim
 * that is the measured result of a controlled experiment): every recorded
 * question is put to the Environment again — the pre-state restored, the tool
 * executed live, a fresh restore and a fresh draw seed each time — and the
 * answers it gets are pooled with every answer already on the Tapes, so a rare
 * failure that was recorded once is recognised even if none of the live
 * repetitions reproduce it. No Model is consulted anywhere, so the stage costs
 * no requests; the record of it is the caller's experiment file (contracts
 * section 17), not a Tape.
 */

/** How many live repetitions a key on a failing path gets (spec section H: twenty). */
export const PROBE_FAILING_REPS = 20;

/** How many live repetitions a key elsewhere gets (spec section H: five). */
export const PROBE_OTHER_REPS = 5;

/** How many keys not on a failing path are probed at most (spec section J: thirty). */
export const PROBE_OTHER_KEYS = 30;

/** The label the Probe's draw-seed pool is forked under (contracts section 4). */
export const PROBE_SEED_LABEL = 'flakedx-probe-seeds';

/**
 * The Question key (CONTEXT.md): which Tool was asked, with what arguments —
 * the question without its context. The arguments are canonical, so the same
 * question asked with the same arguments in a different key order is the same
 * question.
 */
export function questionKey(tool: string, args: Record<string, unknown>): string {
  return sha256Hex(canonicalJson({ args: args as JsonValue, tool }));
}

/**
 * The Request key (CONTEXT.md): the Question key together with the pre-state
 * digest — the identity of an Action as the Cassette sees it. The same question
 * asked in a different state is a different Request key.
 */
export function requestKey(tool: string, args: Record<string, unknown>, preStateDigest: string): string {
  return sha256Hex(`${questionKey(tool, args)}\n${preStateDigest}`);
}

/** What one answer to a question carries, for pooling (contracts section 17). */
export interface PooledAnswer {
  readonly text: string;
  /** The digest of the workspace state the answer produced (post-state). */
  readonly stateDigest: string;
  readonly isError: boolean;
}

/** How a Request key is classified (spec section J's stage 2). */
export type KeyClassification = 'intermittent' | 'semantic' | 'cosmetic' | 'stable' | 'unprobed';

/**
 * Classifies one Request key over its pooled answers — the recorded answers of
 * every Run and replay, plus the Probe's live ones — as a pure function, so
 * every row is unit-tested without running anything:
 *
 * - `unprobed` when there are no live answers (the key was beyond the cap, or
 *   its pre-state could not be restored). Never reported as stable.
 * - `intermittent` when the pool holds both an error and a success — whatever
 *   the live repetitions alone would say (a rare failure recorded once on any
 *   Tape is recognised).
 * - `semantic` when the canonical texts differ, OR the post-state digests
 *   differ while the canonical texts agree: the tool did something different.
 *   Material.
 * - `cosmetic` when the canonical texts and the post-state digests agree but
 *   the raw texts differ: no new information.
 * - `stable` when everything agrees.
 */
export function classifyKey(
  recorded: readonly PooledAnswer[],
  live: readonly PooledAnswer[],
  volatileFields: readonly string[],
): KeyClassification {
  if (live.length === 0) return 'unprobed';
  const pooled = [...recorded, ...live];
  const errored = pooled.some((one) => one.isError);
  const succeeded = pooled.some((one) => !one.isError);
  if (errored && succeeded) return 'intermittent';
  const canonical = pooled.map((one) => canonicalForm(one.text, volatileFields));
  if (!allEqual(canonical)) return 'semantic';
  if (!allEqual(pooled.map((one) => one.stateDigest))) return 'semantic';
  return allEqual(pooled.map((one) => one.text)) ? 'stable' : 'cosmetic';
}

function allEqual(values: readonly string[]): boolean {
  return values.every((value) => value === values[0]);
}
