// Dev server for testing on the iPad. Not used in production (GitHub Pages
// serves the static files there).
//
//   http://localhost:8765      for the Mac (localhost may use the mic over HTTP)
//   https://<mac-ip>:8443      for the iPad (the mic needs HTTPS everywhere else)
//
// The HTTPS certificate comes from dev/make-cert.sh (`npm run cert`).
// This runs in Node, so modern JS is fine here; the ES5 rule is for the page.
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { X509Certificate } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CERTS = path.join(ROOT, '.certs');
const HTTP_PORT = 8765;
const HTTPS_PORT = 8443;

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.wav': 'audio/wav',
};

function send(req, res, status, headers, body) {
  // One line per request: the quickest way to see whether the iPad is
  // reaching this Mac at all (firewall, wrong Wi-Fi, untrusted certificate).
  console.log(`${req.socket.remoteAddress} ${req.method} ${req.url} ${status}`);
  // no-store: old Safari caches hard, and a stale script wastes a test run.
  res.writeHead(status, { 'Cache-Control': 'no-store', ...headers });
  if (body && body.pipe) body.pipe(res);
  else res.end(body);
}

function handle(req, res) {
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  } catch {
    return send(req, res, 400, {}, 'bad request');
  }

  // The CA certificate, so the iPad can fetch and install it from Safari.
  // This exact MIME type is what makes iOS offer to install it as a profile.
  if (pathname === '/ca.crt') {
    const ca = path.join(CERTS, 'ca.crt');
    if (!fs.existsSync(ca)) return send(req, res, 404, {}, 'no CA yet: npm run cert');
    return send(req, res, 200, { 'Content-Type': 'application/x-x509-ca-cert' }, fs.readFileSync(ca));
  }

  // Never serve dot-paths (.certs holds private keys, later .git) or
  // node_modules. Rejecting any segment starting with "." also blocks "..".
  const parts = pathname.split('/').filter(Boolean);
  if (parts.some((s) => s.startsWith('.') || s === 'node_modules')) {
    return send(req, res, 404, {}, 'not found');
  }

  let file = path.join(ROOT, ...parts);
  fs.stat(file, (err, stat) => {
    if (!err && stat.isDirectory()) {
      // Redirect /spike to /spike/ so relative URLs in the page resolve.
      if (!pathname.endsWith('/')) return send(req, res, 301, { Location: pathname + '/' });
      file = path.join(file, 'index.html');
      if (!fs.existsSync(file)) return send(req, res, 404, {}, 'not found');
    } else if (err || !stat.isFile()) {
      return send(req, res, 404, {}, 'not found');
    }
    const type = TYPES[path.extname(file)] || 'application/octet-stream';
    send(req, res, 200, { 'Content-Type': type }, fs.createReadStream(file));
  });
}

function lanAddress() {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list) {
      if (a.family === 'IPv4' && !a.internal) return a.address;
    }
  }
  return null;
}

const ip = lanAddress();

http.createServer(handle).listen(HTTP_PORT, () => {
  console.log(`Mac:   http://localhost:${HTTP_PORT}/spike/`);
});

const key = path.join(CERTS, 'dev.key');
const crt = path.join(CERTS, 'dev.crt');
if (fs.existsSync(key) && fs.existsSync(crt)) {
  const pem = fs.readFileSync(crt);
  https.createServer({ key: fs.readFileSync(key), cert: pem }, handle).listen(HTTPS_PORT, () => {
    console.log(`iPad:  https://${ip}:${HTTPS_PORT}/spike/`);
    console.log(`CA:    http://${ip}:${HTTP_PORT}/ca.crt  (install once on the iPad)`);
    // The certificate names the IP it was issued for; DHCP can change it.
    if (ip && !new X509Certificate(pem).subjectAltName.includes(`IP Address:${ip},`)) {
      console.log(`WARNING: the certificate is not for ${ip}. Run: npm run cert, then restart.`);
    }
  });
} else {
  console.log('No certificate yet, HTTPS is off. Run: npm run cert');
}
