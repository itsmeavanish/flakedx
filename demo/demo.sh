#!/usr/bin/env bash
# The offline demo of FlakeDx (ticket 17). It runs the whole offline path from
# a clean repository to a measured table, and prints how long each part took:
#
#   bash demo/demo.sh            run it all, and print the timing
#   bash demo/demo.sh --open     the same, and open each HTML report in the browser
#   bash demo/demo.sh --quick    the same, without the benchmark it would run itself
#
# --quick is for a slow machine. It skips only the benchmark at one replicate
# per Task and prints the committed table instead; every Diagnosis still runs.
#
# What to say while it runs is in demo/README.md, beat by beat, beside the
# slides (demo/slides.html).
#
# The network. Nothing here uses it. Every Diagnosis and the benchmark run each
# Task's own Policy Model, a local file; no command below passes --provider, and
# without it no provider is contacted, whatever key is set in the environment.
# FlakeDx has no runtime dependency, so this script runs in a checkout that has
# never seen `npm ci` (checked on a clean clone on 2026-12-26). Only the tests,
# the typecheck and the lint need `npm ci`, and that is the one command in the
# repository that needs the network. So if the network fails on the day:
# nothing in this script notices. Do not swap in the live path to "show it for
# real": it needs the network and spends about a day's free allowance. Beat 5
# shows the live evidence that is already committed instead.
#
# The draw is fresh each time. A Task seeded to fail three Runs in ten passes
# all ten about once in 36 Diagnoses, and the Diagnosis then says, honestly,
# `not-flaky`. The script says so and draws again, once. If a browser will not
# open the report, the lines that matter are already on the terminal.
#
# Keep this file's line endings as they are (LF): bash stops at a CR.

set -u

cd "$(dirname "$0")/.." || exit 2

OPEN=0
QUICK=0
for arg in "$@"; do
  case "$arg" in
    --open) OPEN=1 ;;
    --quick) QUICK=1 ;;
  esac
done

STAMP="$(date +%Y%m%d-%H%M%S)"
OUT="runs/demo/$STAMP"
mkdir -p "$OUT"

START="$(date +%s)"
LAST="$START"
DIR=""

say() { printf '\n========== %s\n' "$*"; }
run() { printf '$ %s\n' "$*"; "$@"; }

# Prints the seconds since the last mark, then starts the clock again.
mark() {
  local now
  now="$(date +%s)"
  printf '   [%s s]\n' "$((now - LAST))"
  LAST="$now"
}

# Prints a section of a Markdown report, from one heading up to the next of the same level.
section() { sed -n "/^## $2\$/,/^## /p" "$1" | sed '$d'; }

# What a report says about its first failing Run, and no more: the other Runs
# say the same things with other sample ids, which is a lot to read on a screen.
# Where a steered Step lists every passing Run's answer and then every passing
# Run's next Action, the first of each is kept and the rest folded away.
FIRST_RUN='
  /^- Run / { runs += 1; if (runs > 1) exit }
  runs != 1 { print; next }
  /^  (Answer|Reaction) split/ {
    kind = ($0 ~ /^  Answer split/) ? "answer" : "reaction"
    if ($0 ~ / a passing Run| what passing Run/) { seen[kind] += 1; fold = (seen[kind] > 1); if (fold) folded += 1 }
    else fold = 0
    if (fold) next
  }
  fold { next }
  { print }
  END { if (folded > 0) print "  (… and " folded " more entries for passing Runs, each in full in the report)" }
'
first_run() { awk "$FIRST_RUN" "$@"; }

# Runs one Diagnosis until it is flaky, at most twice. Leaves its directory in DIR.
#   diagnose <task-dir> <label>
diagnose() {
  local task="$1" label="$2" log code draw
  for draw in 1 2; do
    log="$OUT/$label-$draw.log"
    printf '$ node bin/flakedx.ts diagnose %s --out %s\n' "$task" "$OUT/$label-$draw"
    node bin/flakedx.ts diagnose "$task" --out "$OUT/$label-$draw" > "$log" 2>&1
    code=$?
    cat "$log"
    if [ "$code" -ne 0 ]; then
      printf 'The Diagnosis stopped with exit code %s. What it said is above.\n' "$code"
      return "$code"
    fi
    DIR="$(ls -d "$OUT/$label-$draw"/d-* 2>/dev/null | head -n 1)"
    if grep -q '^attribution: not-flaky' "$log"; then
      printf 'Every Run passed, so the Diagnosis says not-flaky. The draw is fresh each time: drawing again.\n'
      continue
    fi
    return 0
  done
  return 0
}

say "0. What this needs"
run node --version
if [ -d node_modules ]; then
  printf 'node_modules is present. Only the tests, the typecheck and the lint need it.\n'
else
  printf 'node_modules is absent, and the demo does not need it: FlakeDx has no runtime dependency.\n'
fi
printf 'Everything this script writes goes under %s\n' "$OUT"
mark

say "1. A Task: an instruction, a workspace, a fixed command, and a Verifier"
sed -n '/"instruction"/p;/"name": "build_report"/p;/"verifier"/p' tasks/intermittent-tool-a/flakedx.task.json
printf 'The Model chooses whether to run build_report. It can never say what the command contains.\n'
mark

say "2. Diagnose it: ten Runs, then experiments that cost no model requests"
diagnose tasks/intermittent-tool-a intermittent
if [ -n "$DIR" ]; then
  section "$DIR/report.md" 'Verdicts' | first_run
  section "$DIR/report.md" 'Deciding steps' | first_run
  grep -E '^The failing Runs agree' "$DIR/report.md"
fi
mark

say "3. The control: a deterministic Environment, a Model that decides differently"
diagnose tasks/model-stochastic-a control
if [ -n "$DIR" ]; then section "$DIR/report.md" 'Verdicts' | first_run; fi
mark

say "4. The Task that looks like the Model's mistake"
diagnose tasks/volatile-steering-a steering
if [ -n "$DIR" ]; then
  section "$DIR/report.md" 'Verdicts' | first_run
  section "$DIR/report.md" 'Deciding steps' | first_run
fi
mark

say "5. On a real Model: the live evidence that is committed, under the Agent the repository ships"
sed -n '3p' docs/evidence/live-2026-12-26/control-live-a/d-b8ca2d0eeb9a/report.md
sed -n '3p' docs/evidence/live-2026-12-26/flaky-verifier-a/d-28be026ce7e5/report.md
grep -E '^arm [ab]:' docs/evidence/turn2-rejection-2026-12-25.txt
printf 'Both recorded under Agent profile a2, on Groq openai/gpt-oss-20b, free tier, on 2026-12-26: 54 requests on the two Diagnoses.\n'
mark

say "6. Measure the procedure: one replicate per Task, then the committed run at twenty"
if [ "$QUICK" -eq 1 ]; then
  printf 'Skipped (--quick): the benchmark at one replicate per Task. The committed table follows.\n'
else
  run node bin/flakedx.ts bench offline --replicates 1 --out "$OUT/bench" > "$OUT/bench.log" 2>&1
  grep -E 'seeded Task|replicate\(s\) complete' "$OUT/bench.log" | sed 's/; result .*//'
  printf '$ node bin/flakedx.ts bench report %s/bench/*/result.json\n' "$OUT"
  node bin/flakedx.ts bench report "$OUT"/bench/*/result.json | sed -n '/^Confusion matrix/,/^Deciding step, scored/p' | sed '$d'
  printf "Simulation against each Task's Policy Model, which the project author wrote. Not an accuracy on real Models.\n"
  mark
fi

printf 'The same table from the run that is committed, at N = 20 per Task:\n'
run node bin/flakedx.ts bench report docs/evidence/offline-2026-12-26-n20-4-tasks/*/result.json > "$OUT/n20.txt"
sed -n '/^Confusion matrix/,/^Deciding step, scored/p' "$OUT/n20.txt" | sed '$d'
grep -E '^  Both sides name a Deciding step' "$OUT/n20.txt"
printf 'The same label: simulation against Policy Models, not an accuracy on real Models.\n'
mark

if [ "$OPEN" -eq 1 ]; then
  say "7. Open the reports"
  for d in "$OUT"/*/d-*; do run node bin/flakedx.ts show "$d"; done
  mark
fi

say "Done"
printf 'The number in brackets after each beat is the seconds it took. The whole script took %s s.\n' "$(( $(date +%s) - START ))"
printf 'The HTML reports are the report.html files under %s\n' "$OUT"
printf 'Open one with: node bin/flakedx.ts show <its directory>\n'
