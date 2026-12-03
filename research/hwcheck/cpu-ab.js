// A/B per-window model cost, set up like the app (engine/infer.js): intra-op threads T, inter-op 1, no spinning.
// Interleaves the two models window by window so background load hits both equally.
const ort = require('onnxruntime-node');
const fs = require('fs');
const [shipped, v2, wavPath, T] = process.argv.slice(2);
const threads = parseInt(T || '4', 10);
let f32;
if (wavPath === 'noise') { let seed = 7; f32 = new Float32Array(120 * 16000); for (let i = 0; i < f32.length; i++) { seed = (seed * 1103515245 + 12345) % 2147483648; f32[i] = (seed / 2147483648 - 0.5) * 0.1; } } else { const wav = fs.readFileSync(wavPath);
const pcm = new Int16Array(wav.buffer, wav.byteOffset + 44, Math.floor((wav.length - 44) / 2));
f32 = Float32Array.from(pcm, (v) => v / 32768); }
const opts = { intraOpNumThreads: threads, interOpNumThreads: 1, extra: { session: { 'session.intra_op.allow_spinning': '0' } } };
const rss = () => process.memoryUsage().rss / 1e6;
(async () => {
  const out = { threads, models: {} };
  const S = {};
  for (const [n, p] of [['shipped', shipped], ['v2', v2]]) {
    const r0 = rss(); const t0 = Date.now();
    S[n] = await ort.InferenceSession.create(p, opts);
    out.models[n] = { load_ms: Date.now() - t0, rss_add_mb: Math.round(rss() - r0), inputs: S[n].inputNames };
  }
  const feeds = (s, buf) => {
    const [a, l] = s.inputNames;
    return { [a]: new ort.Tensor('float32', buf, [1, buf.length]), [l]: new ort.Tensor('int64', BigInt64Array.from([BigInt(buf.length)]), [1]) };
  };
  for (const win of [4, 10]) {
    const n = win * 16000; const ms = { shipped: [], v2: [] };
    for (let i = 0; i < 45; i++) {
      const s0 = (i * 7919 * 16) % (f32.length - n);
      const buf = f32.slice(s0, s0 + n);
      for (const k of (i % 2 ? ['v2', 'shipped'] : ['shipped', 'v2'])) {
        const t = process.hrtime.bigint(); await S[k].run(feeds(S[k], buf));
        if (i >= 5) ms[k].push(Number(process.hrtime.bigint() - t) / 1e6);
      }
    }
    for (const k of ['shipped', 'v2']) { const a = ms[k].sort((x, y) => x - y); out.models[k][win + 's_median_ms'] = Math.round(a[a.length >> 1]); out.models[k][win + 's_p90_ms'] = Math.round(a[Math.floor(a.length * 0.9)]); }
  }
  out.rss_total_mb = Math.round(rss());
  console.log(JSON.stringify(out));
})();
