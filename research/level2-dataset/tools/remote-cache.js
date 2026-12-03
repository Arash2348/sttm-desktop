// remote-cache.js — the shared copy of the emissions cache: one folder of the GAB dataset on Hugging Face
// (khalisfoundation/GurbaniAutopilotBench, folder bench-cache/; override the repo with VF_EMIS_REPO).
// This is the only shared cache: gab.js, vf-check.js and the kit's run.sh pull from it before recording anything,
// so a clip that is already there is never recorded again.
//
// Layout: bench-cache/<model sha12>/<codec>/<audio sha256>.bin        (emis.bin of one clip)
//         bench-cache/<model sha12>/<codec>/<audio sha256>.index.jsonl (its window index)
//         bench-cache/manifest.json  {entries: {"<model>/<codec>/<audio sha>": {clip, sha256, model, codec,
//                                     size, indexSize, windows, recordedAt, recordedOn, platform}}}
// Entries hold CTC log-probs keyed by sha1(window samples): no audio, nothing an audio file can be rebuilt from.
// Reads need no token for a public repo (HF_TOKEN or ~/.vf-hf-token is sent when set, for gated or private ones).
// Writes need a token with write access (HF_TOKEN or ~/.vf-hf-token) and python3 with huggingface_hub.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const REPO = process.env.VF_EMIS_REPO || 'khalisfoundation/GurbaniAutopilotBench';
const PREFIX = 'bench-cache';
const API = 'https://huggingface.co';

function token() {
  if (process.env.HF_TOKEN) return process.env.HF_TOKEN.trim();
  try { return fs.readFileSync(path.join(os.homedir(), '.vf-hf-token'), 'utf8').trim(); } catch (_) { return ''; }
}
const headers = () => { const t = token(); return t ? { Authorization: `Bearer ${t}` } : {}; };
const redact = (s) => String(s).replace(/hf_[A-Za-z0-9]{10,}/g, 'hf_<redacted>');
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));

// Hugging Face rate-limits bursts (HTTP 429) and has 5xx blips: wait and retry, up to about 8 minutes
async function hfFetch(url, what) {
  for (let k = 0; ; k++) {
    const res = await fetch(url, { headers: headers() });
    if (res.ok || res.status === 404) return res;
    if ((res.status === 429 || res.status >= 500) && k < 8) { await sleep(Math.min(120, 5 * 2 ** k) * 1000 * (0.75 + Math.random() / 2)); continue; }
    throw new Error(`${what}: HTTP ${res.status}`);
  }
}

async function get(key) {
  const res = await hfFetch(`${API}/datasets/${REPO}/resolve/main/${key.split('/').map(encodeURIComponent).join('/')}`, `GET ${key}`);
  if (res.status === 404) return null;
  return Buffer.from(await res.arrayBuffer());
}

// name -> size of every file under bench-cache/ (the tree API pages through a Link: <next> header)
async function list() {
  const out = new Map();
  let url = `${API}/api/datasets/${REPO}/tree/main/${PREFIX}?recursive=true&limit=1000`;
  while (url) {
    const res = await hfFetch(url, 'list');
    if (res.status === 404) return out; // no bench-cache folder yet: nothing is cached
    for (const e of await res.json()) if (e.type === 'file') out.set(e.path, e.size);
    const next = (res.headers.get('link') || '').match(/<([^>]+)>;\s*rel="next"/);
    url = next ? next[1] : '';
  }
  return out;
}

const shaMemo = new Map();
function audioSha(wav) {
  if (!shaMemo.has(wav)) shaMemo.set(wav, crypto.createHash('sha256').update(fs.readFileSync(wav)).digest('hex'));
  return shaMemo.get(wav);
}

// clips: [{ id, wav }] (from vf-suites jobs). Local store: <root>/<model>-<codec>/<id>/{emis.bin,index.jsonl}
function localEntries(root, model, codec, clips) {
  const dir = path.join(root, `${model}-${codec}`);
  const out = [];
  for (const c of clips) {
    const d = path.join(dir, c.id);
    const bin = path.join(d, 'emis.bin');
    const idx = path.join(d, 'index.jsonl');
    if (!fs.existsSync(bin) || !fs.existsSync(idx) || !fs.existsSync(c.wav)) continue;
    out.push({ ...c, dir: d, bin, idx, sha: audioSha(c.wav), size: fs.statSync(bin).size, indexSize: fs.statSync(idx).size });
  }
  return out;
}

// platform provenance of a local entry (vf-check.js writes provenance.json; none = recorded on the Mac before the
// stamp existed): pushed into the manifest entry, and written back next to a pulled entry
function provenanceOf(dir) {
  try { const p = JSON.parse(fs.readFileSync(path.join(dir, 'provenance.json'), 'utf8')); return { platform: p.platform, cpu: p.cpu || null, host: p.host || null }; } catch (_) { return { platform: 'darwin-arm64', cpu: null, host: null }; }
}

// one commit per batch of files, through huggingface_hub (large files need its upload protocol)
const COMMIT_PY = `
import json, os, sys
from huggingface_hub import HfApi, CommitOperationAdd
ops = json.load(open(sys.argv[1]))
api = HfApi(token=os.environ["HF_TOKEN"])
api.create_commit(repo_id=sys.argv[2], repo_type="dataset", commit_message=sys.argv[3],
                  operations=[CommitOperationAdd(path_in_repo=o["repo"], path_or_fileobj=o["local"]) for o in ops])
`;
function commit(files, message) {
  const t = token();
  if (!t) throw new Error('no Hugging Face token to write the cache: set HF_TOKEN or create ~/.vf-hf-token (mode 600)');
  const plan = path.join(os.tmpdir(), `vf-emis-commit-${process.pid}.json`);
  fs.writeFileSync(plan, JSON.stringify(files));
  const r = spawnSync('python3', ['-c', COMMIT_PY, plan, REPO, message], { env: { ...process.env, HF_TOKEN: t }, encoding: 'utf8' });
  fs.rmSync(plan, { force: true });
  if (r.status !== 0) throw new Error(`commit: ${redact((r.stderr || '').trim().split('\n').slice(-3).join(' | '))}`);
}

async function push({ root, model, codec, clips, commit: recordedOn, log = console.log }) {
  const remote = await list();
  const manBuf = await get(`${PREFIX}/manifest.json`);
  const man = manBuf ? JSON.parse(manBuf.toString('utf8')) : { entries: {} };
  const todo = [];
  for (const e of localEntries(root, model, codec, clips)) {
    const k = `${PREFIX}/${model}/${codec}/${e.sha}`;
    // the store is append-only: a larger local file is a newer superset
    if ((remote.get(`${k}.bin`) || 0) >= e.size && (remote.get(`${k}.index.jsonl`) || 0) >= e.indexSize) continue;
    todo.push({ e, k });
  }
  let bytes = 0;
  let n = 0;
  const BATCH = 20;
  for (let i = 0; i < todo.length; i += BATCH) {
    const batch = todo.slice(i, i + BATCH);
    const files = [];
    for (const { e, k } of batch) {
      const windows = fs.readFileSync(e.idx, 'utf8').split('\n').filter(Boolean).length;
      man.entries[`${model}/${codec}/${e.sha}`] = { clip: e.id, sha256: e.sha, model, codec, size: e.size, indexSize: e.indexSize, windows, recordedAt: fs.statSync(e.bin).mtime.toISOString(), recordedOn: recordedOn || null, ...provenanceOf(e.dir) };
      files.push({ repo: `${k}.bin`, local: e.bin }, { repo: `${k}.index.jsonl`, local: e.idx });
    }
    const mf = path.join(os.tmpdir(), `vf-emis-manifest-${process.pid}.json`);
    fs.writeFileSync(mf, JSON.stringify(man, null, 1));
    files.push({ repo: `${PREFIX}/manifest.json`, local: mf });
    commit(files, `bench-cache: ${batch.length} clips for model ${model} (${codec})`);
    fs.rmSync(mf, { force: true });
    for (const { e } of batch) { n += 1; bytes += e.size + e.indexSize; log(`  pushed ${e.id} (${(e.size / 1e6).toFixed(1)} MB)`); }
  }
  return { pushed: n, bytes, remoteTotal: [...(await list()).values()].reduce((a, b) => a + b, 0) };
}

// Fetch clips that are missing locally or smaller than the remote copy.
async function pull({ root, model, codec, clips, log = console.log }) {
  const remote = await list();
  let man = null;
  let n = 0;
  let bytes = 0;
  for (const c of clips) {
    if (!fs.existsSync(c.wav)) continue;
    const k = `${PREFIX}/${model}/${codec}/${audioSha(c.wav)}`;
    const rb = remote.get(`${k}.bin`);
    if (!rb) continue;
    const d = path.join(root, `${model}-${codec}`, c.id);
    const bin = path.join(d, 'emis.bin');
    if (fs.existsSync(bin) && fs.statSync(bin).size >= rb) continue;
    const b = await get(`${k}.bin`);
    const i = await get(`${k}.index.jsonl`);
    if (!b || !i) continue;
    fs.mkdirSync(d, { recursive: true });
    // write to temp names, then rename: a half-written pull never looks like a cache
    fs.writeFileSync(`${bin}.part`, b);
    fs.writeFileSync(path.join(d, 'index.jsonl.part'), i);
    fs.renameSync(`${bin}.part`, bin);
    fs.renameSync(path.join(d, 'index.jsonl.part'), path.join(d, 'index.jsonl'));
    try {
      if (man == null) { const mb = await get(`${PREFIX}/manifest.json`); man = mb ? JSON.parse(mb.toString('utf8')) : { entries: {} }; }
      const me = man.entries[`${model}/${codec}/${audioSha(c.wav)}`];
      if (me && me.platform) fs.writeFileSync(path.join(d, 'provenance.json'), `${JSON.stringify({ platform: me.platform, cpu: me.cpu || null, host: me.host || null, pulledFrom: `${REPO} ${PREFIX}` }, null, 1)}\n`);
    } catch (_) { /* provenance is advisory on pull */ }
    n += 1;
    bytes += b.length + i.length;
    log(`  pulled ${c.id} (${(b.length / 1e6).toFixed(1)} MB)`);
  }
  return { pulled: n, bytes };
}

module.exports = { push, pull, list, audioSha, redact, PREFIX, REPO };
