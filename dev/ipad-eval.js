// Evaluates a JS expression in a Safari tab on the USB-connected iPad and
// prints the result. Used to read what the page logged without touching the iPad.
//
//   node dev/ipad-eval.js <url-substring> '<expression>'
//   node dev/ipad-eval.js /spike/ "document.getElementById('log').value"
//
// Needs: ios_webkit_debug_proxy + idevice_id (Homebrew), the iPad on USB with
// Settings > Safari > Advanced > Web Inspector on, and the tab open in Safari.
// It cannot tap: iOS only starts audio and the mic from a real touch.
import { spawn, execFileSync } from 'node:child_process';

const [match, expression] = process.argv.slice(2);
if (!match || !expression) {
  console.error("usage: node dev/ipad-eval.js <url-substring> '<expression>'");
  process.exit(2);
}

const PORT = 9322;
const udid = execFileSync('idevice_id', ['-l']).toString().trim().split('\n')[0];
if (!udid) {
  console.error('No iPad on USB.');
  process.exit(1);
}

const proxy = spawn('ios_webkit_debug_proxy', ['-c', `${udid}:${PORT}`], { stdio: 'ignore' });
const done = (code, msg) => {
  if (msg) console.log(msg);
  proxy.kill();
  process.exit(code);
};
setTimeout(() => done(1, 'Timeout: no answer from Safari.'), 15000);

// The proxy needs a moment to connect and list the tabs.
let tabs = [];
for (let i = 0; i < 20 && !tabs.length; i++) {
  await new Promise((r) => setTimeout(r, 400));
  try {
    tabs = await (await fetch(`http://localhost:${PORT}/json`)).json();
  } catch {
    // proxy not listening yet
  }
}
const tab = tabs.find((t) => (t.url || '').includes(match));
if (!tab) done(1, `No Safari tab matching "${match}". Open tabs: ${JSON.stringify(tabs.map((t) => t.url))}`);

// From iOS 12.2 the inspector has no top-level Runtime domain: each page
// command must be wrapped in Target.sendMessageToTarget, and the reply comes
// back wrapped in a Target.dispatchMessageFromTarget event. This proxy build
// does not do that translation for us.
const inner = JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, returnByValue: true } });
const ws = new WebSocket(tab.webSocketDebuggerUrl);
ws.onmessage = (m) => {
  const d = JSON.parse(m.data);
  if (d.method === 'Target.targetCreated') {
    ws.send(JSON.stringify({
      id: 100,
      method: 'Target.sendMessageToTarget',
      params: { targetId: d.params.targetInfo.targetId, message: inner },
    }));
  } else if (d.method === 'Target.dispatchMessageFromTarget') {
    const r = JSON.parse(d.params.message);
    if (r.id !== 1) return;
    const value = r.result && r.result.result ? r.result.result.value : r;
    done(0, typeof value === 'string' ? value : JSON.stringify(value, null, 2));
  }
};
