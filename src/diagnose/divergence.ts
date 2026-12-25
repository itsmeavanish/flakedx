import { canonicalJson, type JsonValue } from '../core/index.ts';
import type { DiagnosisRun, DiagnosisStep } from './types.ts';

/**
 * Where a failing Run first differs from every passing Run, and how: a
 * description from the Tapes, carried beside a Model verdict.
 *
 * An Environment verdict names its Deciding step — the Verifier, the replay,
 * the steered call. A Model verdict could only say what the Environment did
 * not do, and left the reader to open the Tapes to see what the Model did
 * differently. On 2026-12-25 that difference was the whole finding: a Run
 * that had computed the right total and said it instead of writing the file.
 *
 * This describes and never decides. It changes no verdict and no Attribution.
 * The Step it names is the earliest at which no passing Run did the same
 * thing; that is a difference, not a demonstrated cause, and the report says
 * so. Steps compare by position, which is how a Run's own replays compare.
 */

/** How the failing Run differed: what it did at the Step that separates it. */
export type DivergenceKind = 'reply' | 'action' | 'malformed' | 'step-limit' | 'none';

/** The earliest difference between a failing Run and every passing Run. */
export interface Divergence {
  /** `none` when no Step separates the Run from every passing Run, or there is no passing Run. */
  readonly kind: DivergenceKind;
  /** The separating Step, 1-based; null when the kind is `none`. */
  readonly step: number | null;
  /** What the failing Run did there, in words; its own words are kept apart in `text`. */
  readonly run: string;
  /**
   * The Run's own words at that Step — a reply, or the error a decision that
   * could not run produced — for the report to show in a fence. Null when the
   * Step has none to quote.
   */
  readonly text: string | null;
  /** What the passing Runs that reached that Step did there, each distinct description once. */
  readonly passing: readonly string[];
  /** How many passing Runs there were to compare with. */
  readonly comparedWith: number;
}

/** The longest excerpt of a reply or an error quoted in a description. */
const QUOTE_LIMIT = 120;

/** Finds the earliest Step at which the Run differs from every passing Run that reached it. */
export function divergenceOf(run: DiagnosisRun, passing: readonly DiagnosisRun[]): Divergence {
  if (passing.length === 0) return none(passing.length);
  // `mine` is the Step being described; its own words travel beside the description.
  for (let index = 0; index < run.steps.length; index += 1) {
    const mine = run.steps[index]!;
    // Only the passing Runs that reached this Step can be compared with it.
    const reached = passing.flatMap((one) => {
      const theirs = one.steps[index];
      return theirs === undefined ? [] : [theirs];
    });
    if (reached.length === 0) continue;
    if (!reached.every((theirs) => differs(mine, theirs))) continue;
    const described = describe(mine);
    return {
      kind: mine.actions.length > 0 ? 'action' : mine.isError ? 'malformed' : 'reply',
      step: mine.step,
      run: described.run,
      text: described.text,
      passing: distinct(reached.flatMap((step) => describe(step).words)),
      comparedWith: passing.length,
    };
  }
  // Past the Run's last Step: it stopped where every passing Run went on to act.
  const next = run.steps.length;
  if (run.stopped === 'step-limit' && passing.every((one) => (one.steps[next]?.actions.length ?? 0) > 0)) {
    return {
      kind: 'step-limit',
      step: next + 1,
      run: 'the Run had reached its Step limit and stopped',
      text: null,
      passing: distinct(passing.map((one) => describe(one.steps[next]!).words)),
      comparedWith: passing.length,
    };
  }
  return none(passing.length);
}

function none(comparedWith: number): Divergence {
  return { kind: 'none', step: null, run: '', text: null, passing: [], comparedWith };
}

type StepShape = 'acted' | 'malformed' | 'replied';

function shapeOf(step: DiagnosisStep): StepShape {
  if (step.actions.length > 0) return 'acted';
  return step.isError ? 'malformed' : 'replied';
}

/** Whether two Steps at the same position differ in what the Agent did. */
function differs(a: DiagnosisStep, b: DiagnosisStep): boolean {
  const shape = shapeOf(a);
  if (shape !== shapeOf(b)) return true;
  if (shape !== 'acted') return false;
  const signature = (step: DiagnosisStep): string =>
    canonicalJson(step.actions.map((action) => ({ tool: action.name, args: action.args })) as JsonValue);
  return signature(a) !== signature(b);
}

/**
 * One Step in words. `words` is the one-line description the passing Runs are
 * listed by; `run` and `text` split the failing Run's: what it did, and its
 * own words when it gave any, kept apart so the report can fence them.
 */
function describe(step: DiagnosisStep): { readonly run: string; readonly text: string | null; readonly words: string } {
  if (step.actions.length > 0) {
    const acted = step.actions.map((action) => `${action.name}(${canonicalJson(action.args)})`).join(', then ');
    return { run: acted, text: null, words: acted };
  }
  if (step.isError) {
    return {
      run: 'a decision that could not be executed',
      text: quote(step.observations[0] ?? 'no reason recorded'),
      words: `a decision that could not be executed (${quote(step.observations[0] ?? 'no reason recorded')})`,
    };
  }
  const text = step.text ?? '';
  if (text === '') return { run: 'replied with no tool call and no text', text: null, words: 'replied with no tool call and no text' };
  return { run: 'replied with no tool call', text: quote(text), words: `replied with no tool call: "${quote(text)}"` };
}

function quote(text: string): string {
  return text.length > QUOTE_LIMIT ? `${text.slice(0, QUOTE_LIMIT)}…` : text;
}

function distinct(descriptions: readonly string[]): string[] {
  return [...new Set(descriptions)];
}
