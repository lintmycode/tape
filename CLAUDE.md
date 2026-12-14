# tape

Analog-look tape loop machine (mic looper) as a static web page.
Spec and decisions: `specs/tape.md`. Read it before changing anything.

## Hard constraints

- Primary target: **iPad mini 3, Safari, iOS 12.5**. Also old Chrome (49+).
- **Browser JS is ES5 only**, plain `<script>` tags, no runtime libraries.
  Check with `npx acorn --ecma5 --silent <file>`.
- CSS: no grid, `gap`, custom properties, `:is`/`:where`. Flexbox needs `-webkit-` prefixes.
- No Pico CSS and no ES modules in the page (both break on the targets). SCSS still applies.
- Mic needs HTTPS (or `localhost`), and on iOS a Safari tab, not a home-screen app.

## Commands

- `npm test`: engine tests.
- `npm run css`: compile `scss/` to `css/` (compiled CSS is kept in the repo, the host does no build).
- `npm run dev`: dev server (`dev/serve.js`, no dependencies, no caching).
  Mac: http://localhost:8765 — iPad: `https://<mac-ip>:8443` (it prints both).
  It logs every request, which shows whether the iPad is reaching the Mac.
- `npm run cert`: (re)issue the HTTPS certificate. Run again when the Mac's IP
  changes, then restart the dev server. The iPad does not need touching again.

## Testing on the iPad

The mic only works over HTTPS, so the dev server has its own private CA in
`.certs/` (git-ignored, never served, **not** trusted by this Mac). One-time
setup on the iPad, same Wi-Fi as the Mac:

1. Safari → `http://<mac-ip>:8765/ca.crt` → Allow → Settings → General →
   Profile → install "tape dev CA".
2. Settings → General → About → Certificate Trust Settings → switch it on.
3. Safari → `https://<mac-ip>:8443/spike/`

### Reaching the iPad from this Mac

The test device is "Osga": iPad mini 3 (`iPad4,8`), iOS 12.5.8.

- **USB, Safari:** `node dev/ipad-eval.js /spike/ "document.getElementById('log').value"`
  evaluates JS in a Safari tab on the iPad and prints the result (it starts
  `ios_webkit_debug_proxy` itself). Needs Settings → Safari → Advanced → Web
  Inspector on, and the tab open. Read-only in practice: it cannot tap.
- **SSH, shell:** `ssh ish` (alias in `~/.ssh/config`) is the iSH app, a Linux
  shell sandboxed on the iPad. Only answers while iSH is open with its sshd
  running. It cannot touch Safari or Settings; useful for checking that the
  iPad can reach the dev server (`wget`).
- Neither can install the CA, grant the mic, or tap. Audio and the mic need a
  real finger on the screen (iOS requires a user gesture).

If `.certs/` is ever deleted, a new CA is created and step 1–2 must be redone
(remove the old profile first).

## Layout

- `index.html`, `js/engine.js`, `js/panel.js`: the machine. The engine has no
  DOM code; the panel only calls `window.TapeEngine` and reads `getState()`
  once per frame. Engine internals are explained in the spec ("Audio engine").
- `mono.html`, `js/mono.js`, `scss/mono.scss`: second face on the same engine
  (minimal, monochrome, the loop drawn as a canvas bar graph). Fluid layout.
  Its palette lives twice, in the SCSS and at the top of `mono.js` (canvas):
  change both. The tape deck at `index.html` is to be kept as it is.
- `scss/` → `css/`: styles. The panel is a fixed 1000×620 design, absolutely
  positioned, scaled to the window by `panel.js`.
- `dev/`: dev server, certificate script, engine tests, iPad reader. Node, so
  not bound by the ES5 rule.
- `spike/`: build step 0, kept as a device diagnostic (`/spike/`): on-page log
  of sample rate, mic API, dropped audio.

## Checks before calling a change done

- `npm test`: engine logic (take placement, overdub alignment, every speed
  writes the whole tape, limits). Runs `js/engine.js` in Node through
  `TapeEngine._test`.
- `npx acorn --ecma5 --silent js/engine.js js/panel.js`: still ES5.
- `?nomic` on the page URL forces the no-microphone (demo tape) mode.
- What none of this covers: how it sounds, and iOS 12 itself. Those need the iPad.

## Status (2026-12-14)

Tape deck (`index.html`) built and confirmed working on the iPad by Nuno.
Mono face (`mono.html`) built, checked in headless Chrome only. Passing: `npm test`, ES5 parse, and a headless
Chrome run of the real page with a fake mic. The spike passed on the iPad
(Safari 12.1.2, `webkitAudioContext`, 48 kHz, ScriptProcessor at 2048 keeps up).

Open:
- Mono face not yet tried on the iPad (canvas speed at 2x retina, slider feel).
- Latency default is still an estimate; `TapeEngine.measureLatency` gives the real figure.
- Hosting is likely jaws; domain and deploy not decided.
