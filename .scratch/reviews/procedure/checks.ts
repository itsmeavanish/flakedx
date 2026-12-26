// What the review checked and found correct, each by running the real function.
import { compareTexts } from '../../../src/canon/index.ts';
import { detectionLimit, failureBound, rate } from '../../../src/stats/index.ts';

const combos = (n: number, k: number): number => {
  let r = 1;
  for (let i = 1; i <= k; i += 1) r = (r * (n - i + 1)) / i;
  return r;
};
const binomCdf = (k: number, n: number, p: number): number => {
  let sum = 0;
  for (let i = 0; i <= k; i += 1) sum += combos(n, i) * Math.pow(p, i) * Math.pow(1 - p, n - i);
  return sum;
};

console.log('rate(7, 10) =', JSON.stringify(rate(7, 10)), '(contract: [0.39678, 0.89221])');
for (const [failures, n] of [[0, 12], [3, 12], [0, 10], [2, 8], [9, 10]]) {
  const bound = failureBound(failures, n);
  console.log(`failureBound(${failures}, ${n}) = ${bound.toFixed(5)}; P(Bin(${n}, bound) <= ${failures}) = ${binomCdf(failures, n, bound).toFixed(6)}`);
}
for (const n of [1, 5, 12, 20, 54]) {
  const limit = detectionLimit(n);
  console.log(`detectionLimit(${n}) = at50 ${limit.at50.toFixed(5)}, at95 ${limit.at95.toFixed(5)}; (1-rate)^n = ${Math.pow(1 - limit.at50, n).toFixed(4)}, ${Math.pow(1 - limit.at95, n).toFixed(4)}; closed forms 1 - q^(1/n) = ${(1 - 0.5 ** (1 / n)).toFixed(5)}, ${(1 - 0.05 ** (1 / n)).toFixed(5)}`);
}
// The same bound as the Detection limit's at95, as the contract says it must be.
console.log('failureBound(0, n) equals detectionLimit(n).at95:', [5, 10, 12, 20].map((n) => Math.abs(failureBound(0, n) - detectionLimit(n).at95) < 1e-12).join(' '));

console.log('\ncompareTexts on pairs a real tool prints (volatileFields ["timestamp", "durationMs"]):');
const pairs: [string, string][] = [
  ['done in 120 ms', 'done in 95 ms'],
  ['finished at 2026-12-25T10:00:00Z', 'finished at 2026-12-26T11:30:00+01:00'],
  ['{"status":"ok","durationMs":120}', '{"durationMs":95,"status":"ok"}'],
  ['pid 4321 listening', 'pid 8765 listening'],
  ['{"recommended":"4.21.0"}', '{"recommended":"4.19.2"}'],
  ['exit code 0', 'exit code 1'],
  ['built at C:\tmp\fdx\s-abc\out', 'built at C:\tmp\fdx\s-xyz\out'],
  ['took 120ms', 'took 95ms'],
  ['id 12345678901234567890', 'id 99945678901234567890'],
  ['id 12345678901234567', 'id 99945678901234567'],
  ['2026-12-25', '2026-12-26'],
];
for (const [a, b] of pairs) console.log(`  ${compareTexts(a, b, ['timestamp', 'durationMs']).padEnd(8)}  ${JSON.stringify(a)}  vs  ${JSON.stringify(b)}`);
