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

## Hosting

GitHub Pages from `main` (public repo): https://lintmycode.github.io/tape/ (Loop;
`loop.html` only redirects there for old links). Merging to `main` is the deploy. Everything in the repo
is public, `dev/` and `specs/` included: no secrets, keys or private details in it.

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

- `index.html`, `js/loop.js`, `scss/loop.scss`: Loop, the page (a ring of
  rays; the whole screen's colour is the state). `js/engine.js`: the audio,
  no DOM code; the page only calls `window.TapeEngine` and reads `getState()`
  once per frame. Engine internals are explained in the spec ("Audio engine"). Design handoff in
  `specs/loop-ui/`; deviations from it are listed in `specs/tape.md`. All sizes
  are design pixels through `r()`, scaled by the root font size that `loop.js`
  sets. Any new text needs its own `font-size`/`line-height`: the root is ~90px.
- The tape deck (the first face, `js/panel.js`) was removed on 2026-12-15 at
  Nuno's request; it is in git up to `434ea54`. The engine still keeps its
  defaults (tape colouring, AGE, FADE), which Loop switches off with
  `setClean()` and friends; the tests still cover them.
- Loop behaves like tape but must not sound like it: no colouring of playback
  (FILTER is the one exception, and does nothing when open).
  Its AGE fader was removed on purpose and is parked, not dead: see
  "Parked: AGE" in `specs/tape.md`. Do not delete the engine's AGE code.
- `fonts/`: self-hosted.
- `og.png`: link-preview image (`og:` tags in `index.html`), a real iPad screenshot of the page playing, scaled and padded with the play green to 1200×630 (LinkedIn's 1.91:1). Retake it if the look changes.
- `scss/` → `css/`: styles.
- `dev/`: dev server, certificate script, engine tests, iPad reader. Node, so
  not bound by the ES5 rule.
- `spike/`: build step 0, kept as a device diagnostic (`/spike/`): on-page log
  of sample rate, mic API, dropped audio.

## Checks before calling a change done

- `npm test`: engine logic (take placement, overdub alignment, every speed
  writes the whole tape, limits). Runs `js/engine.js` in Node through
  `TapeEngine._test`.
- `npx acorn --ecma5 --silent <file>` on each of `js/*.js`: still ES5.
- `?nomic` on the page URL forces the no-microphone (demo tape) mode.
- What none of this covers: how it sounds, and iOS 12 itself. Those need the iPad.

## Status (2026-12-15)

Loop (`index.html`) built from design handoff B3 and confirmed working on the
iPad by Nuno (2026-12-15), from GitHub Pages. Passing: `npm test`, ES5
parse, and headless Chrome runs of the page with a fake mic (touch, two
fingers, mouse, both orientations at iPad mini 3 size).

An earlier minimal face (`mono.html`) is on the unmerged branch
`feature/mono-ui`; Loop supersedes it.

Open:
- iOS 12 cannot keep the screen awake from a page: Auto-Lock by hand.
- Latency default is still an estimate; `TapeEngine.measureLatency` gives the real figure.
