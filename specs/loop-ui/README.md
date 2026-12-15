# Handoff — Loop (tape loop) · design B3 · iPad mini

Final design: **B3 "Faders de nível"**, landscape + portrait.
Canvas (source of truth): https://claude.ai/code/artifact/cd501b01-f3ce-41d6-82d3-73ab6b2d0f1e — artboards `Ring-level` (landscape) and `Ring-portrait`.

## Package

| Path | What |
|---|---|
| `README.md` | This spec |
| `tokens.json` | Colors per state, type, sizes, ring geometry, motion |
| `prototype/index.html` | Working reference, vanilla HTML/CSS/JS, no build. `createLoopUI()` is the UI layer to port; the **DEMO DRIVER** block at the bottom fakes the engine — delete it and call the API from the real engine. Open in Safari on the iPad mini; it rotates. |
| `screens/*.png` | @2x captures per orientation: `play`, `empty`, `first-take`, `after-close` (fonts fall back in captures; real fonts are JetBrains Mono + Inter Tight) |

Target: **web app (existing, engine already works)**. This package is the UI only. CSS px = iOS pt, sizes are 1:1.

## Integration (UI ⇄ engine)

```js
const ui = createLoopUI(rootEl, {
  onRec(),            // user tapped REC
  onTransport(),      // user tapped PLAY/STOP
  onClear(),          // CLEAR held 700 ms (already confirmed, just clear)
  onParam(key, v)     // 'speed' 0–2 | 'feedback' 0–1 | 'age' 0–1
});
```
The UI never changes state on its own (except fader values). The engine decides and calls back:

| Call | When |
|---|---|
| `ui.setMode('idle'\|'rec'\|'play')` | every transport change |
| `ui.startFirstTake()` | REC on an empty tape |
| `ui.feedLevel(seconds, level0to1)` | every animation frame while recording the first take (input peak since last frame) |
| `ui.closeLoop(lengthSec, peaks?)` | first take closed. Pass `peaks` (160 values 0–1) if the engine has them; otherwise the UI stretches what it collected |
| `ui.setPosition(seconds)` | every frame while running (playhead) |
| `ui.setPeaks(peaks)` | after each overdub pass / feedback / age change that alters the buffer (160 values, max-abs per slice) |
| `ui.setParams({speed, feedback, age})` | on load, or if the engine changes them |
| `ui.clear()` | after the engine erased the tape |

Drive `setPosition` / `feedLevel` from one `requestAnimationFrame` loop reading the engine's clock; don't push from the audio thread.

## Overview

One-screen looper. Record a take → it loops; record again over it (overdub) with feedback (how much of the old layer survives each pass) and age (tape wear/degradation). Speed changes playback rate.
The **whole screen colour is the transport state** — readable from across the room.

## States

| State | bg | ink | Chip | REC hint | Play/Stop label |
|---|---|---|---|---|---|
| `idle` (stopped / empty) | #0A0A0A | #EDEDED | ● STOPPED | NEW LOOP | PLAY |
| `rec` (recording or overdubbing) | #FF4A3D | #0A0A0A | ● RECORDING | TAP TO CLOSE | STOP |
| `play` | #2BD46F | #0A0A0A | ■ PLAYING (square dot) | OVERDUB | STOP |

Everything (lines, text, level lines) is drawn in `ink`. Translucent fills use `tint` (ink at 10%). Background change: 220 ms ease.

### Transitions

| From | Action | To | Engine |
|---|---|---|---|
| idle (empty) | tap REC | rec | start first take; ring starts empty and fills (see Ring) |
| idle (has tape) | tap REC | rec | overdub from playhead |
| rec | tap REC | play | first take: close loop, set length. Overdub: stop writing |
| play | tap REC | rec | overdub |
| idle | tap PLAY | play | play from 0.0 |
| rec / play | tap STOP | idle | stop, playhead → 0.0, tape kept |
| any | hold CLEAR 700 ms | idle | erase tape, length → 0 |
| any | release CLEAR < 700 ms | — | cancel, nothing happens |

No duplicate actions: REC = write, PLAY/STOP = transport, CLEAR = erase. Nothing else is tappable except the faders.

## Layout

Fixed design sizes for iPad mini (1133×744 pt landscape, 744×1133 portrait). Full-bleed, no rounded corners on controls. Respect safe areas only at the bottom home indicator (button row is 110 pt tall, label centred, stays clear).

### Landscape (1133×744)
```
┌──────────────────────────────┬───────────── 413 ─────────────┐
│                              │ TAPE               (chip)      │  header: padding 32 36 24 24
│          ring 640×640        │ 01.2 / 03.4 s                  │
│       centred in 680 wide    ├────────────────────────────────┤
│      (column 720, pr 40)     │ SPEED   FEEDBACK   AGE         │  faders: flex 1, 3 cols, gap 2
│                              │  ▁▁▁▁    ▔▔▔▔▔▔                 │
│                              ├──────────────┬─────────────────┤
│                              │    STOP      │  CLEAR · HOLD   │  buttons: 110 high, gap 2
└──────────────────────────────┴──────────────┴─────────────────┘
```
Control panel: padding 2, gap 2, flush to the right, top-of-panel and bottom edges.

### Portrait (744×1133)
Header row: left column = TAPE over chip; right = time (52 / 24). Padding 28 32 0.
Ring 640 box centred in remaining space. Faders row 250 high, full width, name/value inset 30 from the left edge. Buttons row 110, full width.

## Components

### Ring (640×640, centre 320,320)
- 160 rays, clockwise from 12 o'clock. Ray i: angle −90° + i/160·360°, from r=184 to r=184+6+amp·122, 2 pt, round caps.
- `amp` = normalised peak of slice i of the tape buffer (0–1). Recompute after each pass/overdub.
- Played part (i/160 < pos) opacity 1, rest 0.42.
- **Empty tape:** no rays, no ticks, playhead at 12 o'clock, time `00.0 / 00.0 s`.
- **First take:** the ring starts empty and fills clockwise as audio comes in — each slot gets the input peak for its time slice, drawn at full opacity; playhead sits at the write head. Provisional scale: one revolution = 8 s, with ticks every second for that scale. If the take passes the end of the circle, the scale doubles (16 s, 32 s …): pairs of slots merge by max, so what was recorded shrinks to the first half and keeps filling. Time shows `NN.N / --.- s`.
- **Closing the first take:** the recorded part is stretched to the full circle (or replaced by engine peaks), ticks switch to the real length, played/unplayed opacity starts.
- Seconds ticks: one per whole second, r 164→174 (second 0: 164→178), 2 pt. No numbers.
- Playhead: r 140→316, 2.5 pt, at angle −90° + pos·360°.
- `pos` = playhead / loop length. Advances at `speed` × real time.

### REC button
Circle Ø232, 1.5 stroke, centred on ring. Content: dot Ø14, "REC", hint. In `rec` state the button is filled `ink` with `bg` coloured content. Hit target = whole circle.

### Header
`TAPE` (static label) · state chip (30 high pill, 1.5 stroke) · time `NN.N / NN.N s` (tabular numerals, current / loop length).

### Fader ×3 (level style)
Whole column is the touch target (vertical drag, absolute position: top = 100%, bottom = 0%).
- Head: name (11, 0.2em) and value (26/28 Inter Tight 300). Not covered by the fill.
- Track: tint fill from bottom to value; 4 pt `ink` level line centred on the value; above the value transparent.

| Fader | Range | Display | Default |
|---|---|---|---|
| SPEED | 0.00–2.00× (linear, 1.00 at middle) | `1.00×` | 1.00× |
| FEEDBACK | 0–100 % | `85%` | 85 % |
| AGE | 0–100 % | `35%` | 35 % |

### Buttons (STOP/PLAY, CLEAR · HOLD)
Flat `tint` rectangles, no border, no radius, no icons, label 12 pt / 0.3em centred.
CLEAR: on press a second `tint` layer sweeps left→right over 700 ms linear; complete = clear (+ light haptic). Release early: layer retracts in 120 ms.

## Interaction details
- Faders: `touch-action: none`; value follows finger continuously; no snapping except SPEED may snap to 1.00× within ±2 % (optional, recommended).
- Multi-touch: faders and buttons must work simultaneously (e.g. hold CLEAR while moving a fader is allowed but irrelevant; REC while dragging FEEDBACK must work).
- No hover states (touch device). Pressed state: optional 10 % extra tint for 80 ms.
- Screen must not sleep while `rec` or `play`.

## Edge cases
- **Empty tape:** see Ring. PLAY does nothing.
- **STOP during the first take:** closes the loop at the current length, then stops (same as REC → STOP).
- **Long loops (> 10 s):** ticks per second get dense; above 12 s draw ticks every 5 s.
- **SPEED 0:** playhead stops but state stays `play`.
- **Interruption** (call, other app takes audio): go to `idle`, keep tape.

## Accessibility
- Labels: REC "Record" / "Stop recording"; PLAY/STOP by current label; CLEAR "Clear, press and hold"; faders are adjustable elements with value text (e.g. "Feedback, 85 percent").
- VoiceOver order: chip/time → REC → SPEED → FEEDBACK → AGE → PLAY/STOP → CLEAR.
- State changes announced ("Recording", "Playing", "Stopped", "Tape cleared").
- State is never colour-only: chip text + chip dot shape (round vs square) + REC fill.
- Contrast ink/bg: idle 16.9:1, rec 5.9:1, play 10.1:1.

## Not in scope
- Audio engine (exists).
- Export/share of the loop.
