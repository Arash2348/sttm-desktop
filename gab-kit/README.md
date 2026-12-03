# GAB kit: run the Sravaani v2 / shipped-model comparison yourself

This branch is one self-contained checkout: the app build the benchmark drives, the GAB tools, the human answer keys,
the clip lists and the follower setting ("X3") used in the Nov 28-29 Sravaani v2 runs.

| what | where in this branch |
|---|---|
| app build under test | the repo itself = `experimental-release` a7605849 + the model-pack loader (PR #2291) + the benchmark-only follower knobs (all default off). See `BENCH-SOURCE.txt` |
| GAB tools | `research/level2-dataset/tools` (`gab.js`; guide in `GAB.md`) |
| human answer keys | `research/level2-dataset/*.json` and sub-folders (Shabad / verse IDs only) |
| one-command runner | `gab-kit/run.sh` |
| follower setting X3 | `gab-kit/x3.json` (26 knobs; the app as shipped = `default`) |
| clip lists | `gab-kit/ids/dev-ids.txt` (the 242 clips settings were tuned on), `heldout-ids.txt` (the held-out clips X3 never saw), `smoke-ids.txt` (one clip) |

## Setup (once)

1. Node 18 or 20 (the Nov 28-29 numbers were made with Node 18.20.8 on an arm64 Mac). In this checkout: `npm ci`
   (the benchmark runs the app's real Voice-Follow component headless, under plain Node, not Electron). If `realm`,
   `better-sqlite3` or `onnxruntime-node` fails to load, rebuild it for your Node:
   `npm rebuild realm better-sqlite3 --build-from-source`.
2. The Gurbani database: install and open SikhiToTheMax once, so its database is in the app's user-data folder
   (or point `VF_BANIDB_USER_DATA` at a folder holding it). The tools open it read-only.
3. The recordings: clone the private dataset `khalisfoundation/GurbaniAutopilotBench` from Hugging Face to
   `~/personal/vf-benchmark` (or set `VF_BENCHMARK`). It holds `manifest.csv` and each clip's `audio.wav`.
   Then run `python3 gab-kit/link-clips.py` once: the tools read each recording by its original file name from one
   clips folder (`VF_CLIPS`, default `~/personal/live-darbar-venues/clips`), and this links the dataset's audio there.
   A clip whose audio is not found is listed as "not run" in the scorecard, never scored silently.
4. A model pack: a folder with `model.json` (`{"name":..,"onnx":"model.onnx","tokenizer":"tokenizer.model","blank":512}`),
   the onnx and the tokenizer. `research/model-bench/MODEL-GUIDE.md` has the details.
5. Only for `app` runs (the shipped model): the tools read the model the app downloads, at
   `<SikhiToTheMax user data>/voice-follow/model.int8.onnx` (turn Voice Follow on once in the app so it downloads), or
   set `MODEL=<path to that onnx>`.

Not needed: Azure or any token other than Hugging Face read access.

The shared cache of recorded model output lives in the same dataset, folder `bench-cache/` (override the repo with
`VF_EMIS_REPO`). `run.sh` pulls from it first, so a clip another run already recorded is never recorded again; only
clips missing there are recorded locally. `run.sh` never uploads. To share what you recorded (needs a token with write
access in `HF_TOKEN` or `~/.vf-hf-token`, and python3 with `huggingface_hub`): `node research/level2-dataset/tools/vf-check.js cache push`.

## Run

```
gab-kit/run.sh <label> <model pack dir | app> <knobs json | default>

# one clip, to check the setup (about 3 minutes of audio)
IDS_FILE=gab-kit/ids/smoke-ids.txt SETS=main gab-kit/run.sh smoke-v2-x3 ~/models/sravaani-v2-pack gab-kit/x3.json
# expected with Sravaani v2 + X3 on the benchmark Mac: 1 clip, right Shabad 32.5 %, wrong 2251 s/h (this clip is v2's worst)

# the held-out clips: v2 with X3, v2 as shipped, and the shipped model
IDS_FILE=gab-kit/ids/heldout-ids.txt SETS=main gab-kit/run.sh held-v2-x3  ~/models/sravaani-v2-pack gab-kit/x3.json
IDS_FILE=gab-kit/ids/heldout-ids.txt SETS=main gab-kit/run.sh held-v2-def ~/models/sravaani-v2-pack default
IDS_FILE=gab-kit/ids/heldout-ids.txt SETS=main gab-kit/run.sh held-app    app default
```

The first run of a model on a clip records the model's output into `VF_EMIS_CACHE` (default `~/gab-cache`; real time
or slower, one model job at a time). Every later run on that clip, with any follower setting, is a replay and takes
seconds. Scorecards land in `~/gab-runs/<label>/<set>/scorecard.json` and `.md`; per clip: `right_shabad_pct`,
`wrong_s_per_h`, `hours`. The runner prints the hour-weighted total. A scorecard that says INCOMPLETE is not a verdict.

Numbers depend a little on the CPU that recorded the model output (arm64 Mac and x86 differ in a small share of
frames), so compare two models or settings only on outputs recorded on the same machine.

The app build here predates the Gurbani-exact comparing change (PR #2317) on `experimental-release`; it is kept as is
so your numbers line up with ours. A kit on the current `experimental-release` will follow on a new branch once
re-measured; this branch stays.

## If something fails

| message | cause |
|---|---|
| `Cannot find module .../node_modules/realm` | `npm ci` not run in this checkout (or set `VF_NODE_MODULES` to a `node_modules` that has the app's dependencies) |
| scorecard INCOMPLETE, clips "not run" | audio not found: check `python3 gab-kit/link-clips.py` output and `VF_CLIPS` |
| `app` run cannot find the model | see Setup 5 |
| database not found | see Setup 2 (`VF_BANIDB_USER_DATA`) |

## Rules of the benchmark

* The test split is closed: it is a one-time verdict on a frozen setting. Do not tune on it, and do not train on any
  benchmark clip (dev or test). `run.sh` runs the dev split unless `VF_SPLIT=test` is set.
* Level 3 (Akhand Kirtan) clips are never used for tuning.
* Headline numbers come from the human answer keys only; never make or check a key with the app's model.
* Gurbani is ground truth. Keys and results name pangtis by verse ID and Shabad ID only. Never write, alter or
  reconstruct Gurbani text; never take it from model output. The database is opened read-only, and a pangti is
  compared exactly as the database gives it (no matra or letter is dropped or exchanged on the Gurbani side).
