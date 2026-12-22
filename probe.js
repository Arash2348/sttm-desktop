// Runs inside the real app program (ELECTRON_RUN_AS_NODE). Sends the same mDNS question a Chromecast
// search sends, and tries the local router. Writes what happened to the file given.
const dgram = require('dgram');
const net = require('net');
const fs = require('fs');

const out = process.argv[2];
const gateway = process.argv[3];
const log = (m) => fs.appendFileSync(out, `${new Date().toISOString()} ${m}\n`);
const label = (s) => Buffer.concat([Buffer.from([s.length]), Buffer.from(s)]);
const query = Buffer.concat([
  Buffer.from([0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0]),
  label('_googlecast'), label('_tcp'), label('local'),
  Buffer.from([0, 0, 12, 0, 1]),
]);
log(`start pid ${process.pid} ${process.execPath}`);
const s = dgram.createSocket({ type: 'udp4', reuseAddr: true });
s.on('error', (e) => log(`udp error ${e.code}`));
s.bind(0, () => {
  s.setMulticastTTL(255);
  let n = 0;
  const t = setInterval(() => {
    n += 1;
    const k = n;
    s.send(query, 5353, '224.0.0.251', (e) => log(`mdns ${k} ${e ? e.code : 'sent'}`));
    const c = net.connect({ host: gateway, port: 53, timeout: 1500 });
    c.on('connect', () => { log(`router ${k} connected`); c.destroy(); });
    c.on('timeout', () => { log(`router ${k} timeout`); c.destroy(); });
    c.on('error', (e) => log(`router ${k} ${e.code}`));
    if (n === 12) { clearInterval(t); setTimeout(() => { log('end'); process.exit(0); }, 2500); }
  }, 2000);
});
