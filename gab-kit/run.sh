#!/bin/bash
# gab-kit/run.sh <label> <model pack dir | app> <knobs json file | default>
# Scores one speech model + one follower setting on GAB clips. Output: $GAB_RUNS/<label>/<set>/scorecard.{json,md}
#   <model pack dir>  a folder with model.json + the onnx + tokenizer (see research/model-bench/MODEL-GUIDE.md);
#                     "app" = the speech model the app ships (MODEL=<path to its onnx> if it is not installed)
#   <knobs>           a JSON file of follower knobs (gab-kit/x3.json), or "default" = the app as shipped
# Environment (all optional):
#   IDS_FILE   lines "<set> id,id,..." (default gab-kit/ids/dev-ids.txt; set = main | hard | akhand)
#   SETS       which sets of IDS_FILE to run (default hard,akhand,main)
#   VF_SPLIT   dev (default; = every row that is not test). The test split is closed: see the README.
#   VF_BENCHMARK   local clone of the HF dataset khalisfoundation/GurbaniAutopilotBench (default ~/personal/vf-benchmark)
#   VF_EMIS_CACHE  where recorded model outputs are kept (default ~/gab-cache); first run records them (slow), later runs replay
#   GAB_RUNS   where scorecards go (default ~/gab-runs);  VF_REPLAY_MAX  replay workers (default 2)
set -euo pipefail
[ $# -ge 3 ] || { sed -n 2,4p "$0"; exit 2; }
LABEL=$1; PACK=$2; CFG=$3
ROOT=$(cd "$(dirname "$0")/.." && pwd); TOOLS=$ROOT/research/level2-dataset/tools
if [ "$PACK" = "app" ]; then unset VF_SPEECH_MODEL; else export VF_SPEECH_MODEL=$(cd "$PACK" && pwd); fi
if [ "$CFG" = "default" ]; then unset VF_SW_CFG; else export VF_SW_CFG="$(cat "$CFG")"; fi
export VF_EMIS_CODEC=q16 VF_EMIS_CACHE=${VF_EMIS_CACHE:-$HOME/gab-cache}
export VF_GAB_DATA=${VF_GAB_DATA:-$ROOT/research/level2-dataset} VF_MAIN_REPO=${VF_MAIN_REPO:-$ROOT}
export VF_BENCHMARK=${VF_BENCHMARK:-$HOME/personal/vf-benchmark}
# the shared cache (HF dataset, folder bench-cache/) is pulled first, so a clip already there is not recorded again;
# what this run records stays local (--no-push below); one model job at a time
export VF_RECORD_JOBS=1 VF_REPLAY_MAX=${VF_REPLAY_MAX:-2} VF_REPLAY_SLOTS=${VF_REPLAY_SLOTS:-2} VF_MIN_FREE_GB=${VF_MIN_FREE_GB:-3}
export VF_SPLIT=${VF_SPLIT:-dev}
SETS=${SETS:-hard,akhand,main}; OUT=${GAB_RUNS:-$HOME/gab-runs}/$LABEL; mkdir -p "$OUT" "$VF_EMIS_CACHE"
echo "${VF_SW_CFG:-default}" > "$OUT/cfg.json"
while read -r set ids; do
  case ",$SETS," in *",$set,"*) ;; *) continue;; esac
  [ -f "$OUT/$set/scorecard.json" ] && { echo "== $LABEL $set already scored"; continue; }
  echo "== $LABEL $set: record what the cache lacks $(date '+%H:%M')"
  (cd "$TOOLS" && nice -n 19 node gab.js fill --root "$ROOT" --set "$set" --tier full --ids "$ids" --no-push) > "$OUT/$set-fill.log" 2>&1 || { tail -5 "$OUT/$set-fill.log"; }
  echo "== $LABEL $set: replay + score $(date '+%H:%M')"
  (cd "$TOOLS" && nice -n 19 node gab.js run "$ROOT" --set "$set" --tier full --split "${VF_SPLIT:-dev}" --ids "$ids" --jobs "$VF_REPLAY_MAX" --fill --keep --name "$LABEL" --out "$OUT/$set") > "$OUT/$set.log" 2>&1 || { tail -8 "$OUT/$set.log"; }
  [ -f "$OUT/$set/scorecard.json" ] && node -e 'const s=require(process.argv[1]);const c=s.clips||[];let h=0,r=0,w=0;for(const x of c){h+=x.hours;r+=x.right_shabad_pct*x.hours;w+=x.wrong_s_per_h*x.hours}console.log(`   ${c.length} clips ${h.toFixed(2)} h: right Shabad ${(r/h).toFixed(1)} %, wrong ${Math.round(w/h)} s/h`)' "$OUT/$set/scorecard.json"
done < "${IDS_FILE:-$ROOT/gab-kit/ids/dev-ids.txt}"
echo "done $LABEL: $OUT"
