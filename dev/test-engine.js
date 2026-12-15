// Runs the audio engine's processor without a browser and checks the tape
// logic that is impossible to judge by ear from a desk: where a take lands,
// whether overdubs line up, whether every speed writes the whole tape.
//
//   npm test
//
// The engine is browser ES5; it is loaded here with a stub `window`.
import fs from 'node:fs';

const src = fs.readFileSync(new URL('../js/engine.js', import.meta.url), 'utf8');
const SR = 48000;
const BLOCK = 2048;

function makeEngine(seconds = 30, search = '') {
  const window = { location: { search } };
  new Function('window', 'navigator', src)(window, {});
  const E = window.TapeEngine;
  E._test.setup(SR, seconds);
  E.setAge(0); // clean machine unless a test says otherwise: exact numbers
  E.setFade(1);
  return E;
}

// A session: feeds input one block at a time and keeps everything that came out.
function session(E) {
  const out = [];
  let t = 0;
  return {
    get t() { return t; },
    out,
    // input(t) -> sample; may read this.out for anything already played
    run(samples, input) {
      for (let done = 0; done < samples; done += BLOCK) {
        const inp = new Float32Array(BLOCK);
        const o = new Float32Array(BLOCK);
        for (let i = 0; i < BLOCK; i++) inp[i] = input ? input(t + i) : 0;
        E._test.audio({
          inputBuffer: { getChannelData: () => inp },
          outputBuffer: { getChannelData: () => o },
        });
        for (let i = 0; i < BLOCK; i++) out.push(o[i]);
        t += BLOCK;
      }
    },
  };
}

let failed = 0;
function check(name, ok, detail = '') {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  (' + detail + ')' : ''}`);
}
const peak = (a, from = 0, to = a.length) => {
  let p = 0;
  for (let i = from; i < to; i++) p = Math.max(p, Math.abs(a[i]));
  return p;
};
const sine = (t) => 0.3 * Math.sin(2 * Math.PI * 220 * t / SR);

// ---- A. first take: length, and where the audio lands ----------------------
{
  const E = makeEngine();
  const S = session(E);
  const L = Math.round(E.getState().latencyMs / 1000 * SR);
  const T = BLOCK * 24;

  E.toggleRec();
  S.run(T, sine);
  E.toggleRec();
  S.run(L + BLOCK * 2, sine);

  const st = E.getState();
  const tape = E._test.tape();
  check('first take: loop is as long as REC was held', Math.round(st.loopSeconds * SR) === T, `${st.loopSeconds.toFixed(3)} s`);
  check('first take: keeps playing, REC off', st.running && !st.recording && !st.firstPass);

  // Sound arriving at time t was played one round trip earlier, so it must sit at t - L.
  let worst = 0;
  for (let k = 1000; k < T - 1000; k++) worst = Math.max(worst, Math.abs(tape[k] - sine(k + L)));
  check('first take: audio placed one round trip back', worst < 1e-6, `max error ${worst.toExponential(1)}`);

  // The end of the take must not be cut short by the latency.
  check('first take: no gap at the end of the loop', peak(tape, T - 2000, T) > 0.25, `peak ${peak(tape, T - 2000, T).toFixed(3)}`);

  // ---- B. clean playback is unity gain --------------------------------------
  const before = S.t;
  S.run(T, null);
  const pk = peak(S.out, before + 2000, before + T - 2000);
  check('clean playback near unity gain', pk > 0.28 && pk < 0.305, `peak ${pk.toFixed(3)} for 0.300 on tape`);

  // ---- C. overdub lines up with what was heard ------------------------------
  // The "player" repeats exactly what comes out of the speaker; with a round
  // trip of L that reaches the input L samples later.
  const original = Float32Array.from(tape.subarray(0, T));
  const echo = (t) => (t - L >= 0 ? S.out[t - L] : 0);
  // Start the overdub exactly at the loop start to keep the bookkeeping simple.
  while (Math.round(E.getState().seconds * SR) % T !== 0) S.run(BLOCK, echo);
  E.toggleRec();
  S.run(T, echo);
  E.toggleRec();
  S.run(L + BLOCK * 2, echo);

  const layer = new Float32Array(T);
  for (let k = 0; k < T; k++) layer[k] = tape[k] - original[k];
  let best = { lag: 0, c: -Infinity };
  for (let lag = -60; lag <= 60; lag++) {
    let c = 0;
    for (let k = 3000; k < T - 3000; k++) c += layer[k] * original[k + lag];
    if (c > best.c) best = { lag, c };
  }
  let e2 = 0, o2 = 0;
  for (let k = 3000; k < T - 3000; k++) { e2 += layer[k] ** 2; o2 += original[k] ** 2; }
  const ratio = Math.sqrt(e2 / o2);
  check('overdub: new layer lines up with the old one', Math.abs(best.lag) <= 1, `offset ${best.lag} samples`);
  check('overdub: new layer at the level it was heard', ratio > 0.9 && ratio < 1.02, `ratio ${ratio.toFixed(3)}`);
  check('overdub: loop length unchanged', Math.round(E.getState().loopSeconds * SR) === T);
}

// ---- D. every speed writes the whole tape, once ----------------------------
for (const [speed, level] of [[2, 0.5], [0.5, 0.1], [1.37, 0.2]]) {
  const E = makeEngine();
  const S = session(E);
  const T = BLOCK * 24;
  E.toggleRec();
  S.run(T, () => 0.25);
  E.toggleRec();
  S.run(BLOCK * 6, null);

  E.setFade(0); // replace: after one full pass every sample must be the new level
  E.setSpeed(speed);
  S.run(BLOCK * 6, null); // let the tape reach the new speed
  E.toggleRec();
  S.run(Math.ceil(T * 2.5 / speed / BLOCK) * BLOCK, () => level);
  E.toggleRec();
  S.run(BLOCK * 6, () => level);

  const tape = E._test.tape();
  let lo = Infinity, hi = -Infinity;
  for (let k = 0; k < T; k++) { lo = Math.min(lo, tape[k]); hi = Math.max(hi, tape[k]); }
  // Tolerance covers the 10 ms punch-out fade, where old and new levels mix.
  check(`speed ${speed}x: no holes or doubles in the recording`, lo > level - 0.002 && hi < level + 0.002,
    `tape between ${lo.toFixed(4)} and ${hi.toFixed(4)}, want ${level}`);
}

// ---- E. tape runs at the speed asked ---------------------------------------
for (const speed of [0.5, 2]) {
  const E = makeEngine();
  const S = session(E);
  const T = BLOCK * 48;
  E.toggleRec(); S.run(T, sine); E.toggleRec();
  E.setSpeed(speed);
  S.run(BLOCK * 8, null);
  const a = E.getState().seconds;
  S.run(BLOCK * 10, null);
  let d = E.getState().seconds - a;
  if (d < 0) d += T / SR;
  const got = d / (BLOCK * 10 / SR);
  check(`speed ${speed}x: head moves at that rate`, Math.abs(got - speed) < 0.01, `${got.toFixed(3)}x`);
}

// ---- F. limits and housekeeping --------------------------------------------
{
  const E = makeEngine(1);
  const S = session(E);
  E.toggleRec();
  S.run(BLOCK * 48, sine);
  const st = E.getState();
  check('30 s limit (1 s here): take closes itself at the end of the tape',
    !st.firstPass && !st.recording && st.running && Math.abs(st.loopSeconds - 1) < 1e-6, `${st.loopSeconds} s`);
}
{
  const E = makeEngine();
  const S = session(E);
  E.toggleRec(); S.run(BLOCK, sine); E.toggleRec();
  const st = E.getState();
  check('accidental double tap on REC leaves a blank tape', st.empty && !st.running);
}
{
  const E = makeEngine();
  const S = session(E);
  E.toggleRec(); S.run(BLOCK * 24, sine); E.toggleRec();
  S.run(BLOCK * 4, null);
  E.togglePlay();
  S.run(BLOCK * 24, null);
  check('STOP: output falls silent', peak(S.out, S.out.length - BLOCK) === 0);
  const pos = E.getState().seconds;
  E.togglePlay();
  S.run(BLOCK * 4, null);
  check('PLAY: resumes and plays', E.getState().seconds !== pos && peak(S.out, S.out.length - BLOCK) > 0.2);
  E.erase();
  S.run(BLOCK * 4, sine);
  const st = E.getState();
  check('ERASE: blank and stopped', st.empty && !st.running && peak(E._test.tape()) === 0);
  E.togglePlay();
  check('PLAY on a blank tape does nothing', !E.getState().running);
}

// ---- G. rewind after STOP (loop.html) and speeds below 0.5 -------------------
{
  const E = makeEngine();
  const S = session(E);
  const T = BLOCK * 24;
  E.toggleRec(); S.run(T, sine); E.toggleRec();
  S.run(BLOCK * 10, null);
  const before = Float32Array.from(E._test.tape().subarray(0, T));
  E.togglePlay(); E.rewind();
  S.run(BLOCK * 2, null);
  check('rewind: waits for the tape to run down', E.getState().head > 0 && E.getState().tapeSpeed > 0);
  S.run(BLOCK * 30, null);
  check('rewind: ends at the loop start', E.getState().head === 0);
  E.togglePlay(); S.run(BLOCK * 10, null);
  E.togglePlay(); E.rewind(); S.run(BLOCK, null);
  E.togglePlay();
  check('rewind: PLAY before it has run down starts from 0', E.getState().head === 0 && E.getState().running);
  S.run(BLOCK * 30, null);
  let diff = 0;
  for (let k = 0; k < T; k++) diff = Math.max(diff, Math.abs(E._test.tape()[k] - before[k]));
  check('rewind: leaves the recording alone', diff === 0);

  E.setSpeed(0);
  S.run(BLOCK * 30, null);
  const at = E.getState().head;
  S.run(BLOCK * 10, null);
  check('speed 0: tape stands still, still in play, silent',
    E.getState().head === at && E.getState().running && peak(S.out, S.out.length - BLOCK) === 0);
  E.setSpeed(1); S.run(BLOCK * 20, null);
  E.sleep(); E.erase();
  check('erase works while off', E.getState().empty && peak(E._test.tape()) === 0);
}
{
  const E = makeEngine();
  const S = session(E);
  const T = BLOCK * 24;
  E.toggleRec(); S.run(T, () => 0.25); E.toggleRec();
  S.run(BLOCK * 6, null);
  E.setFade(0); E.setSpeed(0.2); S.run(BLOCK * 20, null);
  E.toggleRec(); S.run(BLOCK * 24 * 6, () => 0.1); E.toggleRec(); S.run(BLOCK * 6, () => 0.1);
  const tape = E._test.tape();
  let lo = Infinity, hi = -Infinity;
  for (let k = 0; k < T; k++) { lo = Math.min(lo, tape[k]); hi = Math.max(hi, tape[k]); }
  check('speed 0.2x: no holes or doubles in the recording', lo > 0.098 && hi < 0.102, `tape between ${lo.toFixed(4)} and ${hi.toFixed(4)}, want 0.1`);
}

// ---- H. noise gate -----------------------------------------------------------
{
  let seed = 1;
  const hiss = (level) => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x3fffffff - 1) * level;
  const rms = (a, from, to) => { let e = 0; for (let i = from; i < to; i++) e += a[i] * a[i]; return Math.sqrt(e / (to - from)); };
  const T = BLOCK * 24;
  const record = (on, input, blocks = 24) => {
    const E = makeEngine();
    E.setGate(on);
    const S = session(E);
    S.run(BLOCK * 24, () => hiss(0.003)); // a second of room before REC
    const from = S.t;
    const L = Math.round(E.getState().latencyMs / 1000 * SR);
    E.toggleRec(); S.run(BLOCK * blocks, (t) => input(t - from)); E.toggleRec();
    S.run(BLOCK * 6, () => hiss(0.003));
    return { tape: E._test.tape(), L };
  };
  const off = rms(record(false, () => hiss(0.003)).tape, 5000, T - 5000);
  const on = rms(record(true, () => hiss(0.003)).tape, 5000, T - 5000);
  const cut = 20 * Math.log10(off / on);
  check('gate: room noise stays off the tape', cut > 15, `${cut.toFixed(0)} dB less`);

  // A quiet note out of silence: whole, from its first milliseconds.
  const note = (t) => hiss(0.003) + (t >= T / 2 ? 0.05 * Math.sin(2 * Math.PI * 220 * t / SR) : 0);
  const a = record(false, note), b = record(true, note);
  const start = T / 2 - a.L;
  const early = rms(b.tape, start + 48, start + 480) / rms(a.tape, start + 48, start + 480);
  const body = rms(b.tape, start + 480, T - a.L) / rms(a.tape, start + 480, T - a.L);
  check('gate: a quiet note passes whole', early > 0.9 && body > 0.99, `first 10 ms ${early.toFixed(2)}, rest ${body.toFixed(3)}`);

  // A long, quiet, steady note must not be learnt as noise.
  const drone = (t) => 0.015 * Math.sin(2 * Math.PI * 220 * t / SR);
  const d = record(true, drone, 24 * 20).tape;
  const late = rms(d, T * 18, T * 19) / rms(d, T, T * 2);
  check('gate: a 20 s drone does not fade', late > 0.98, late.toFixed(3));
}

// ---- I. clean: what is on the tape is what plays ---------------------------
{
  const E = makeEngine();
  E.setAge(1);
  E.setClean(true);
  const S = session(E);
  const T = BLOCK * 24;
  const loud = (t) => 0.75 * Math.sin(2 * Math.PI * 3000 * t / SR);
  E.toggleRec(); S.run(T, loud); E.toggleRec();
  S.run(T - BLOCK, null);
  const at = E.getState().head, from = S.out.length;
  S.run(BLOCK * 8, null);
  const tape = E._test.tape();
  let worst = 0;
  for (let k = 0; k < BLOCK * 8; k++) {
    const p = (at + k) % T;
    const i = Math.floor(p), x = tape[i] + (tape[(i + 1) % T] - tape[i]) * (p - i);
    worst = Math.max(worst, Math.abs(S.out[from + k] - x));
  }
  check('clean: output is the tape, untouched, whatever AGE says', worst < 1e-3, `max error ${worst.toExponential(1)}`);
  S.run(T, null);
  E.setClean(false);
  S.run(BLOCK * 8, null);
  check('clean off: AGE is back', peak(S.out, S.out.length - BLOCK) < 0.6);
}

// ---- J. MIX, DECAY, LENGTH -------------------------------------------------
{
  const T = BLOCK * 24;
  const L = Math.round(makeEngine().getState().latencyMs / 1000 * SR);
  const mid = (a, from = 0.2, to = 0.8) => { let e = 0, n = 0; for (let i = Math.floor(T * from); i < T * to; i++) { e += a[i]; n++; } return e / n; };
  const loop = (E, S, level = 0.4) => { E.toggleRec(); S.run(T, () => level); E.toggleRec(); S.run(BLOCK * 6, null); };

  for (const [mix, want] of [[0, 0.2], [0.5, 0.6 * Math.SQRT1_2], [1, 0.4]]) {
    const E = makeEngine(); const S = session(E);
    E.setMix(mix);
    loop(E, S);
    const first = mid(E._test.tape());
    // exactly one pass of overdub at 0.2
    while (E.getState().head !== 0) S.run(BLOCK, null);
    E.toggleRec(); S.run(T, () => 0.2); E.toggleRec(); S.run(BLOCK * 6, () => 0.2);
    const got = mid(E._test.tape());
    check(`mix ${mix * 100} %: first take at full level, then old and new in proportion`,
      Math.abs(first - 0.4) < 1e-4 && Math.abs(got - want) < 2e-3, `${first.toFixed(3)} then ${got.toFixed(3)}, want ${want.toFixed(3)}`);
  }

  // The speaker next to the mic: everything played comes back in, full level.
  for (const [mix, most] of [[0, 0.02], [0.5, 1.25], [1, 1.01]]) {
    const E = makeEngine(); const S = session(E);
    E.setClean(true); E.setMix(mix);
    E.toggleRec(); S.run(T, sine); E.toggleRec(); S.run(BLOCK * 6, null);
    while (E.getState().head !== 0) S.run(BLOCK, null);
    const leak = (t) => (t >= L ? S.out[t - L] : 0);
    const before = peak(E._test.tape(), T / 4, T / 2);
    E.toggleRec(); S.run(T, leak); E.toggleRec(); S.run(BLOCK * 6, leak);
    const left = peak(E._test.tape(), T / 4, T / 2) / before;
    check(`mix ${mix * 100} % with the speaker in the mic: old layer not recorded back in`, left < most, `${(left * 100).toFixed(0)} % left`);
  }

  {
    const E = makeEngine(); const S = session(E);
    loop(E, S);
    S.run(T * 3, null);
    const still = mid(E._test.tape());
    E.setDecay(0.5);
    S.run(T * 3, null);
    const got = mid(E._test.tape(), 0.5, 0.7) / 0.4;
    E.setDecay(0); S.run(BLOCK * 4, null);
    const a = Float32Array.from(E._test.tape().subarray(0, T)); S.run(T * 2, null);
    const same = a.every((v, i) => v === E._test.tape()[i]);
    check('decay: off leaves the loop alone, 50 % halves it every turn, off again holds it',
      Math.abs(still - 0.4) < 1e-4 && Math.abs(got - 0.125) < 1e-3 && same, `after 3 turns ${got.toFixed(4)}`);
    E.setDecay(1); S.run(T * 2, null);
    check('decay 100 %: gone after one turn', peak(E._test.tape(), 0, T) === 0);
  }

  {
    const E = makeEngine(); const S = session(E);
    E.setClean(true); E.setMix(0);
    E.toggleRec(); S.run(T, sine); E.toggleRec(); S.run(BLOCK * 6, null);
    const before = Float32Array.from(E._test.tape().subarray(0, T));
    E.setLength(0.3);
    S.run(T * 2, null);
    const W = E.getState().windowSamples;
    let far = 0, step = 0;
    const from = S.out.length;
    for (let k = 0; k < 80; k++) { S.run(BLOCK, null); far = Math.max(far, E.getState().head); }
    for (let k = from + 1; k < S.out.length; k++) step = Math.max(step, Math.abs(S.out[k] - S.out[k - 1]));
    check('length 30 %: stays in that part', W === Math.round(T * 0.3) && far < W);
    // A 0.3 sine at 220 Hz moves 0.0086 a sample by itself.
    check('length: no click where it jumps back', step < 0.02, `biggest step ${step.toFixed(4)}`);

    E.toggleRec(); S.run(W * 3, () => 0.1); E.toggleRec(); S.run(BLOCK * 6, () => 0.1);
    const tape = E._test.tape();
    const inside = tape.subarray(200, W - 200), rest = tape.subarray(W, T);
    check('length: overdub fills that part with no holes', inside.every((v) => Math.abs(v - 0.1) < 2e-3));
    check('length: the rest of the tape is untouched', rest.every((v, i) => v === before[W + i]));
    E.setDecay(1); S.run(W * 3, null); E.setDecay(0);
    let jump = 0;
    for (let k = W - 400; k < W + 400; k++) jump = Math.max(jump, Math.abs(tape[k + 1] - tape[k]));
    check('length + decay: no step left on the tape at the border', jump < 0.02 && peak(tape, W + 400, T) > 0.25, jump.toFixed(4));
    E.setLength(1); far = 0;
    for (let k = 0; k < 60; k++) { S.run(BLOCK, null); far = Math.max(far, E.getState().head); }
    check('length back to 100 %: the whole loop plays again', far > T * 0.9);
    E.setLength(0); S.run(T, null);
    check('length 0 %: a 50 ms slice, not nothing', E.getState().windowSamples === SR * 0.05);
  }
}

// ---- K. low-pass ------------------------------------------------------------
{
  const T = BLOCK * 24;
  const gain = (v, hz) => {
    const E = makeEngine(); const S = session(E);
    E.setClean(true); E.setFilter(v);
    const tone = (t) => 0.3 * Math.sin(2 * Math.PI * hz * t / SR);
    E.toggleRec(); S.run(T, tone); E.toggleRec();
    S.run(BLOCK * 6, tone); // the take's tail is still being written: no cut in the test loop itself
    const from = S.out.length; S.run(BLOCK * 8, null);
    return { db: 20 * Math.log10(peak(S.out, from) / 0.3), E, S };
  };
  const v = 0.5, fc = makeEngine().filterHz(v);
  const at = gain(v, fc).db, under = gain(v, fc / 8).db, over = gain(v, fc * 4).db;
  check('filter: passes the lows, 3 dB down at the cutoff, 24 dB two octaves up',
    Math.abs(under) < 0.2 && Math.abs(at + 3) < 0.4 && Math.abs(over + 24) < 1.5, `${fc.toFixed(0)} Hz: ${under.toFixed(1)}, ${at.toFixed(1)}, ${over.toFixed(1)} dB`);

  const { E, S } = gain(1, 220);
  const before = Float32Array.from(E._test.tape().subarray(0, T));
  const from = S.out.length;
  for (let k = 0; k <= 40; k++) { E.setFilter(Math.abs(1 - k / 20)); S.run(BLOCK, null); } // down and back up
  let step = 0;
  for (let k = from + 1; k < S.out.length; k++) step = Math.max(step, Math.abs(S.out[k] - S.out[k - 1]));
  check('filter: sweeping and switching in and out never clicks', step < 0.012, `biggest step ${step.toFixed(4)}`);
  S.run(BLOCK * 4, null);
  const p = E.getState().head, f2 = S.out.length; S.run(BLOCK, null);
  let worst = 0;
  for (let k = 0; k < BLOCK; k++) { const h = (p + k) % T, i = Math.floor(h); worst = Math.max(worst, Math.abs(S.out[f2 + k] - (before[i] + (before[(i + 1) % T] - before[i]) * (h - i)))); }
  check('filter: fully open it is not there, and the tape is untouched', worst < 1e-5 && before.every((x, i) => x === E._test.tape()[i]), worst.toExponential(1));
}

// ---- L. demo tape and a fully worn machine ---------------------------------
{
  const E = makeEngine();
  const S = session(E);
  E._test.fillDemo();
  const st = E.getState();
  check('demo tape: 6 s loop, flagged as demo', Math.abs(st.loopSeconds - 6) < 1e-6 && st.demo);
  E.togglePlay();
  S.run(BLOCK * 60, null);
  const clean = peak(S.out);
  check('demo tape: plays at a sane level', clean > 0.1 && clean < 0.67, `peak ${clean.toFixed(3)}`);

  E.setAge(1);
  const from = S.out.length;
  S.run(BLOCK * 60, null);
  const worn = peak(S.out, from);
  const bad = S.out.some((v) => !Number.isFinite(v));
  check('age at max: output stays bounded and finite', !bad && worn > 0.05 && worn < 0.45, `peak ${worn.toFixed(3)}`);
}

console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
