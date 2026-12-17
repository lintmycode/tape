# tape — analog-look loop machine

> **2026-12-15:** the tape deck face was removed; Loop (below, "Loop") is the
> page. The deck's sections are kept for the engine they describe.

Status: tape deck built 2026-12-14 (removed 2026-12-15). Loop built 2026-12-15 and confirmed working on the iPad (from GitHub Pages).

## What it is

A one-screen web page that looks like the front panel of a small reel-to-reel
recorder and behaves like a tape loop: record a phrase from the microphone, it
loops, record again to layer on top. Three knobs make it sound like tape.
No accounts, no saving, no menus.

## Decisions (confirmed 2026-12-13)

1. It is a **mic looper** (record, loop, overdub), not a sample/pattern player.
2. Target device: **iPad mini 3 on iOS 12.5.x** (its last supported version),
   in Safari. Mic recording works there.
3. Hosting: **GitHub Pages** from `main` (public repo, Nuno 2026-12-15), at
   https://lintmycode.github.io/tape/ (Loop). Mic access
   is refused on plain HTTP (except `localhost`), so iPad testing also goes
   through HTTPS: locally with `npm run dev` and a private dev CA installed on
   the iPad (see CLAUDE.md). Deploy = merge to `main`; no build (compiled `css/`
   is in the repo). `.nojekyll` keeps Pages from running Jekyll over the files.

## Support

| Browser | Mic recording | Notes |
|---|---|---|
| **iPad mini 3, Safari, iOS 12.5 (primary target)** | yes | Safari tab only. Not as a home-screen app, not Chrome for iOS (neither gets the mic before iOS 13/14). |
| Chrome 49+ (desktop, Android) | yes | `webkitGetUserMedia` before Chrome 53. |
| Anything without a mic API (e.g. iOS 9/10) | no | Demo-tape mode: playback, speed and age knobs work; REC is disabled with a label. Not tested, best effort. |

Target layout: iPad landscape, 1024×768, no scrolling. Portrait and desktop
just scale the same panel to fit.

## Libraries

**None at runtime.** The whole engine is plain Web Audio, about 400 lines.
Current versions of Tone.js, Howler and similar dropped these browsers, and old
versions are unmaintained; hand-written code against the old API is the only
thing known to work.

Rules for all code:

- **JavaScript: ES5 only**, plain `<script>` tags. No `let`/`const`, arrow
  functions, classes, template strings, modules, `fetch`, `async`, Pointer Events.
- **CSS:** flexbox with `-webkit-` prefixes. No grid, `gap`, `:is`/`:where`,
  `clamp`, `aspect-ratio`, custom properties.
- **Build:** SCSS compiled with the `sass` CLI (only dev dependency). No bundler.
- No CDN, no web fonts (except Loop's, self-hosted), no image files. Panel is DOM + CSS gradients + inline SVG.
  The one exception is `og.png`, the link-preview screenshot (`og:image`), which the page never loads.

Deviations from the global defaults, on purpose: no Pico CSS (v2 relies on
`:where`/`:is`, Safari 14+) and no ES modules (missing on iOS 9/10.0).

## Controls

| Control | Type | Behaviour |
|---|---|---|
| POWER | switch | First tap creates the audio context (iOS needs a touch for this) and asks for the mic. Lamp and VU light come on. |
| REC | latching key, red lamp | On = the head writes to tape. First time: starts the tape; switching it off closes the loop at that length. After that: overdub on/off. |
| PLAY / STOP | key | Starts and stops the transport. Reels follow. |
| ERASE | key, hold 1 s | Blank tape, back to empty. |
| SPEED | knob | 0.5× to 2×, detent at 1×. Changes pitch and tempo together, like tape. |
| FADE | knob | How much of the old layer survives each pass while REC is on. 0 = replace, 1 = keep forever. Default 0.85. |
| AGE | knob | One macro for tape wear: wow, flutter, hiss, saturation, high-cut. 0 = clean. |

Display only: two reels (spin at tape speed), VU needle (input while recording,
output otherwise), 3-digit tape counter.

Knobs: drag up/down to turn, double-tap to reset. Touch events with mouse fallback.

Limits: mono, max loop 30 s (REC auto-closes the loop there), one tape, nothing persisted.

## Audio engine

One `ScriptProcessorNode` (buffer 2048, 1 in / 1 out) does everything, so
reading and writing share one tape and one clock. Code: `js/engine.js`.

```
mic ──► ScriptProcessor ──► destination
          tape: Float32Array(sampleRate × 30)
```

Per output sample:

1. **Tape speed** glides towards its target (SPEED while running, 0 when
   stopped) with about 90 ms of inertia, then gets wow and flutter: two sine
   LFOs, 0.6 Hz and 7 Hz, depth from AGE. The glide is what makes STOP dive in
   pitch like a real machine.
2. **Read** the tape at the fractional head position (linear interpolation).
3. One-pole **low-pass**, 16 kHz → 3 kHz with AGE.
4. **Write head** (while REC): writes *behind* the play head, at the position
   the head had one round-trip latency ago, because what the player adds now
   answers what left the head that long ago. A delay line of head positions
   gives that spot; the REC gate goes through the same delay, so the end of a
   take is not cut short. Each tape sample is written exactly once per pass at
   any speed: `tape = knee(lowpass(old) × keep + input × gate)`.
   - `keep` comes from FADE; the gate ramps over 10 ms so punching never clicks,
     and that same ramp cross-fades the loop seam of the first take.
   - The low-pass on the old layer is what dulls layers a little more on each
     pass; it is off at AGE 0, where overdubbing is lossless.
5. **Output** = saturation(low-passed × drive) + hiss, drive and hiss from AGE.
   Faded to silence as the tape stops.
6. Advance the head, wrap at the loop length.

Details:

- **Latency:** default round trip = 2 buffers + 20 ms (about 105 ms at 48 kHz).
  `?lat=<ms>` overrides it. `TapeEngine.measureLatency(cb)` plays a beep and
  times it at the mic, to find the real figure on a device.
- **No input monitoring** (the mic is never routed straight to the output), to avoid howl.
- Mic constraints: echo cancellation, noise suppression and auto gain off where the browser allows.
- **First take:** REC on a blank tape starts it at full speed (no glide, or the
  first notes would carry a pitch sweep). REC again closes the loop. A take
  under 200 ms is treated as a double tap and discarded.
- **Demo tape:** four slow chords, **synthesized in the browser** at the
  context's sample rate (changed from the first draft's WAV file: no download,
  no decoding, loops exactly). Used when there is no mic or it is refused.
  `?nomic` forces this mode.
- **POWER** also switches off: transport stops, tape is kept.

## Known old-browser traps (handle in code)

- `window.AudioContext || window.webkitAudioContext`; create and `resume()` inside the POWER tap.
- `navigator.mediaDevices.getUserMedia` → fall back to `navigator.webkitGetUserMedia` → else demo mode.
- Allocate the tape **after** the mic is granted and read `sampleRate` then; iOS may switch between 44.1 and 48 kHz.
- Keep the processor and the mic source node in globals, and keep the processor connected to `destination`, or old WebKit garbage-collects them and audio stops.
- When the page is hidden or the iPad locks, audio stops: on return, drop to powered-off and ask for POWER again.
- No blob downloads before iOS 13, so no export in v1.

Things to tell the user on the panel (small print, not dialogs):

- The iPad's mute switch silences the machine.
- With the mic on, iOS plays quieter; headphones sound better and stop the speaker bleeding into the mic.

## Look

Cream faceplate, brown and orange accents, brushed-metal knobs with a white
index line, chunky piano-style keys that stay down when latched, red REC lamp,
warm backlit VU meter, mechanical counter digits. Labels in American Typewriter
(present on iOS and macOS), falling back to Courier. All colours as SCSS variables.

Reels and needle move with `-webkit-transform: rotate()` from one
`requestAnimationFrame` loop; the needle has a little inertia.

## Loop (`index.html`, was `loop.html`)

Added 2026-12-15 from the design handoff B3, kept in `specs/loop-ui/` (its
README and tokens; the zip's prototype and screenshots are not in the repo).
Since 2026-12-15 it is the only face: the tape deck described above was
removed at Nuno's request (in git up to `434ea54`); `loop.html` now only
redirects to `index.html`. Same engine. The handoff is the spec for look and behaviour. What differs, and why:

- **Ported, not copied.** The prototype uses grid, custom properties, pointer
  events and modern JS, none of which run on the target. No `createLoopUI()`
  push API either: `js/loop.js` reads `getState()` once per frame.
- **Ring on a canvas, not SVG.** Audio runs on the main thread, and restyling
  160 elements a frame is too much for an iPad mini 3.
- **Scaled.** The design is for 1133×744; the mini 3 shows about 1024×698 in
  Safari. One scale for everything, set as the root font size; every SCSS size
  goes through `r()`.
- **A fresh page says DOUBLE TAP TO REC.** The design has no power button, but
  iOS needs a tap to start audio: the first tap opens the mic, the second
  records. If the second lands while iOS is still asking for the mic, the take
  starts as soon as it is allowed. After a single tap the hint goes ALLOW MIC,
  then NEW LOOP, and one more tap records.
- **No AGE** (Nuno, 2026-12-15: "it needs to behave as tape, not sound as
  tape"). `setClean(true)` plays the tape back exactly as recorded. See
  "Parked: AGE" below.
- **Five faders** (Nuno, 2026-12-15), in a panel 468 wide (413 in the handoff):

| Fader | Start | What it does |
|---|---|---|
| SPEED | 1.00× | 0 to 2×, catches on 1×. Pitch and tempo together. |
| MIX | 50 % | Replaces FEEDBACK. Old layers against the new one while overdubbing: 0 only the new, 100 only the old. Equal power, so 50 % puts both 3 dB down: at full level the speaker leaking into the mic would make the loop louder on every pass. A first take always goes in at full level. While overdubbing, the loop is also *heard* at the level MIX keeps it at (silent at 0), or the speaker would play the old layer straight back into the mic and nothing would ever be replaced. |
| LENGTH | 100 % | Plays only the first part of the loop, down to 50 ms. Catches on 75, 50 and 25 %. Nothing is lost: the rest is dimmed on the ring, is not recorded on, and comes back at 100 %. |
| FILTER | OPEN | Low-pass on the output, 12 dB per octave, 80 Hz to 18 kHz, shown as the cutoff. The tape is not changed. OPEN bypasses it. |
| DECAY | 0 | Share of its level the loop loses on every turn, in PLAY and REC. It changes the tape: there is no undo. |

  Order on screen: SPEED, MIX, LENGTH, FILTER, DECAY (DECAY last, Nuno
  2026-12-16: the one that changes the tape, out of the way).

  INERTIA (how long the reels take to start and stop, up to 3 s) was tried the
  same day and removed; it is in `7f31cf8`.

  The last three do not start in the middle because there they would halve every
  loop, muffle it, or eat it.
- **Extra hints:** MIC REFUSED, NO MIC (REC dimmed, demo tape on PLAY), NO AUDIO.
- **A first take longer than 8 s keeps going round** (Nuno, 2026-12-15) where
  the handoff halves the ring and doubles the scale. One turn is always 8 s;
  each lap replaces the one before, whose remaining rays stay dimmed ahead of
  the line. One dot per full lap under the REC hint. On closing, the ring
  glides (300 to 600 ms) from 8 s a turn to the loop's own length a turn.
- **No second ticks, no outline round REC, no line on an empty tape** (Nuno,
  2026-12-15). REC is the
  whole inside of the ring, up to where the rays start. It does not fill while
  recording either.
- **No state label** (Nuno, 2026-12-15). The state is in the screen colour and,
  not by colour alone, in the REC hint (TAP TO CLOSE / OVERDUB / NEW LOOP) and
  the PLAY/STOP button. Screen readers still hear it.
- **Ray length is `peak^0.55`,** not the plain peak: mic takes are quiet.
- **Faders:** a drag that starts on the name or value moves the level from
  where it is; on the track it jumps to the finger, as designed.
- **Screen stays awake** only where the Wake Lock API exists. iOS 12 has none:
  set Auto-Lock to Never by hand.
- **Fonts are in the repo** (`fonts/`, latin subset, one woff2 per weight,
  OFL), an exception to "no web fonts". No CDN.

- **Noise gate on recording** (2026-12-15, "gets noisy fast"). The raw mic
  hears the room, and overdubbing writes it again on every pass. The engine
  learns the room's level and, while nothing 10 dB louder comes in, REC writes
  almost nothing. Playback is untouched. On for Loop, off
  for the tape deck (`setGate()`); `?nogate` turns it off to compare.

Engine additions for it: `setMix()`, `setDecay()`, `setLength()`, `setFilter()`,
`setClean()`, `setGate()`, `rewind()` (STOP goes back to 0; the deck does not
call it and still resumes in place), speeds down to 0, `erase()` while off,
`getTape()`, and `rev`, `head`, `loopSamples`, `maxSamples` in `getState()`.

### Parked: AGE on Loop

Removed 2026-12-15, might come back. Nothing was deleted from the engine: the
tape deck still has its AGE knob, and `setAge()` drives hiss, high cut, wow and
flutter, saturation, and the dulling of old layers. To bring it back on Loop:

1. `js/loop.js`: replace `E.setClean(true)` with
   `makeFader('age', 'AGE', 0.5, percent, percentSpoken, function (v) { E.setAge(v); return v; });`
2. `index.html`: one more `<div class="fader" id="age"></div>`.
3. `scss/loop.scss`: one more column in `.fader` (the 5s and the 4s).

The last commit with all of it working is `d239935`. Ideas from when it was
parked: leave the hiss out (it is the only part that adds noise: -58 dBFS at
50 %), and call it WEAR or TAPE.

## Files

```
index.html          Loop: the ring
loop.html           redirect to index.html (old links)
scss/loop.scss      → css/loop.css
js/engine.js        audio: context, mic, tape, processor
js/loop.js          ring, faders, buttons, state colours
fonts/              JetBrains Mono, Inter Tight + licences
specs/loop-ui/      design handoff for Loop
dev/serve.js        local dev server (HTTP + HTTPS for the iPad)
dev/make-cert.sh    dev certificate
dev/test-engine.js  engine tests, run with npm test
dev/ipad-eval.js    read a Safari tab on the iPad over USB
spike/              step 0, kept as a device diagnostic
specs/tape.md
package.json        sass + scripts
```

## Build order

0. **Spike on the real iPad** (first, half a day): bare page, POWER → mic →
   record 3 s → loop it at half speed. Proves mic, sample rate and
   ScriptProcessor on that device. If it fails, the design changes.
1. Engine with the demo tape: play, SPEED, AGE.
2. Recording, overdub, FADE, latency offset.
3. Panel.
4. Device pass against the checklist below.

## Done when

On the target iPad and on an old Chrome:

- [ ] POWER, then record a 4 s phrase, and it loops without a click at the seam.
- [ ] Three overdubs stay in time with the first layer.
- [ ] SPEED at 0.5× and 2× shifts pitch an octave, no dropouts.
- [ ] AGE at max is audibly worn but not broken; at 0 it is clean.
- [ ] FADE at 0 replaces the loop in one pass.
- [ ] 10 minutes running: no glitches, reels still smooth.
- [ ] Lock and unlock the iPad: the machine recovers with one tap.
- [ ] On a browser with no mic: demo tape plays, REC is visibly disabled.

## Not in v1

Export/save, multiple tracks, reverse, stereo, tempo sync, MIDI, loading your own files.

## Open questions

1. Which "old Chrome" matters in practice (desktop or an Android tablet, roughly which version)? The spec assumes 49+.
