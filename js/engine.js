/*
 * tape engine: audio context, microphone, the tape, and the one processor
 * that reads and writes it. No DOM in here; js/panel.js draws and calls in.
 * Design: specs/tape.md ("Audio engine").
 *
 * ES5 ONLY: must parse on iOS 12 Safari and Chrome 49.
 *
 * The model is a real tape loop:
 *   - one head position moves along the tape at `speed`, wrapping at the loop end;
 *   - playback reads under the head;
 *   - recording writes slightly BEHIND the head (see "write head" below), on
 *     top of what is there, which is what keeps overdubs in time.
 */
(function () {
  'use strict';

  var MAX_SECONDS = 30;
  // 2048 frames (~43 ms at 48 kHz). Proven on the iPad mini 3 by the spike;
  // smaller buffers risk dropouts on that hardware.
  var BUFFER_SIZE = 2048;
  // REC on/off is faded over this long so punching in and out never clicks.
  var RAMP_MS = 10;
  // Tape inertia: how fast the tape reaches speed on PLAY, slows on STOP and
  // follows the SPEED knob. Gives the pitch-dive of a real machine stopping.
  var GLIDE_MS = 90;
  // A first take shorter than this is an accidental double tap, not a loop.
  var MIN_LOOP_MS = 200;
  // Wow/flutter are recomputed every this many samples, not every sample.
  var CONTROL_EVERY = 64;
  // The shortest part of a loop that setLength() will play.
  var MIN_WINDOW_MS = 50;
  // Edges inside a loop are blended over this long.
  var EDGE_MS = 3;
  // Hardware in/out latency guessed on top of the two processor buffers.
  var EXTRA_LATENCY_MS = 20;
  var TWO_PI = Math.PI * 2;

  var ctx = null;
  var processor = null;
  var micSource = null;
  var stream = null;

  var sr = 0;          // sample rate the tape was made at
  var tape = null;     // Float32Array, MAX_SECONDS long
  var maxLen = 0;
  var loopLen = 0;     // 0 = no loop yet (blank tape, or first take in progress)
  // Bumped whenever the whole tape changes at once (blanked, demo loaded,
  // loop closed), so a UI that draws the tape knows to redraw all of it.
  var rev = 0;

  var powered = false;
  var hasMic = false;
  var micState = 'none'; // none | asking | ok | refused | missing
  var demo = false;      // tape holds the built-in demo, not a recording

  var running = false;   // transport: is the tape meant to be moving
  var recOn = false;     // REC key, as pressed (the write gate lags it, see below)
  var firstPass = false; // first take: tape running, loop length not known yet
  var rewinding = false; // stopped, and to go back to the loop start: see rewind()

  var head = 0;          // fractional position on the tape, in samples
  var cur = 0;           // tape speed right now (glides towards the target)

  var speed = 1;
  var fade = 0.85;
  var wear = 0.35; // the AGE knob
  var fresh = 1;     // level an overdub goes in at (setMix; the deck leaves it at 1)
  var decay = 0;     // share of its level the loop loses on every turn
  var part = 1;      // how much of the loop is played, from its start
  var win = 0;       // the same in samples; loopLen when all of it
  // The three levels above and `fade`, smoothed, so that moving a fader while
  // recording does not write steps onto the tape.
  var oldG = 0.85, newG = 1, decG = 0, parK = 1;
  // While overdubbing with MIX, the loop is heard at the level it will be
  // kept at (monG). Otherwise the speaker plays the old layer into the mic at
  // full level and it goes straight back onto the tape: at MIX 0 nothing would
  // ever be replaced. It also makes the fader audible at once, not a turn later.
  var mixing = false, monG = 1;
  var edge = 1;
  // Low-pass on the output only: two poles, 12 dB per octave, no resonance.
  // cut runs 0..1, 80 Hz to 18 kHz; at 1 the filter is bypassed altogether.
  // cutNow follows it, so a sweep is smooth. s1/s2 are the filter's memory.
  var cut = 1, cutNow = 1, filtering = false;
  var fA1 = 0, fA2 = 0, fA3 = 0, s1 = 0, s2 = 0;
  // Hides jumps of the head: the step it would make in the output is added
  // back and let die away over a few ms. See `jumped` in onAudio().
  var jumped = false, lastY = 0, off = 0, offK = 0;
  // Clean: behaves like tape (speed is pitch, inertia, layers that fade) but
  // does not sound like it. Turns off everything AGE drives, and the high cut
  // and saturation that are there even at AGE 0.
  var clean = false;

  // Everything below is derived from `wear` in applyAge().
  var wowDepth = 0, flutDepth = 0, wowStep = 0, flutStep = 0;
  var lpCoef = 1, wlpCoef = 1, drive = 1, makeup = 1, hissGain = 0;

  var wowPhase = 0, flutPhase = 0, mod = 1, ctl = 0;
  var lp = 0;            // playback low-pass state
  var wlp = 0;           // write-path low-pass state
  var writing = false;
  var glideK = 1, rampStep = 1;

  // Write head: two delay lines, `latency` samples long, holding where the
  // head was and whether REC was on. See onAudio().
  var latencyMs = 0;
  var ringLen = 1, headRing = null, gateRing = null, ringPos = 0;
  var wpPrev = 0, recGain = 0, prevIn = 0;

  // Noise gate on what REC writes, off unless a face asks for it. See gate().
  var gateOn = false;
  var noise = 0.002;     // peak level of the room with nobody playing
  var gEnv = 0, gGain = 1, gRel = 1, gOpen = 1, gClose = 1;

  // Peak levels of the most recent audio block, for the VU meter.
  var inPeak = 0, outPeak = 0;
  var cal = null;        // latency measurement in progress

  var query = (window.location && window.location.search) || '';

  function param(name) {
    var m = new RegExp('[?&]' + name + '(?:=([^&]*))?(?:&|$)').exec(query);
    return m ? (m[1] === undefined ? '' : m[1]) : null;
  }

  // ---- tape ----------------------------------------------------------------

  function setup(rate, seconds) {
    var lat = parseFloat(param('lat'));
    sr = rate;
    maxLen = Math.round(sr * seconds);
    tape = new Float32Array(maxLen);
    loopLen = 0;
    head = 0;
    cur = 0;
    glideK = 1 - Math.exp(-1 / (GLIDE_MS / 1000 * sr));
    parK = 1 - Math.exp(-1 / (0.005 * sr));
    offK = Math.exp(-1 / (EDGE_MS / 1000 * sr));
    edge = Math.round(EDGE_MS / 1000 * sr);
    rampStep = 1 / (RAMP_MS / 1000 * sr);
    gRel = Math.exp(-1 / (0.08 * sr));       // level follower lets go over 80 ms
    gOpen = 1 - Math.exp(-1 / (0.001 * sr)); // opens in 1 ms, not to blunt attacks
    gClose = 1 - Math.exp(-1 / (0.05 * sr)); // closes in 50 ms, not to chop endings
    // ?lat=<ms> overrides the round-trip latency, for tuning on a device.
    setLatency(lat > 0 ? lat : BUFFER_SIZE * 2 / sr * 1000 + EXTRA_LATENCY_MS);
    applyAge();
  }

  // How much of the loop is in use. Call whenever loopLen or `part` changes.
  // The rest of the tape is left alone, so it is all there again at 1.
  function setWindow() {
    win = Math.min(loopLen, Math.max(Math.round(loopLen * part), Math.round(MIN_WINDOW_MS / 1000 * sr)));
  }

  function setLatency(ms) {
    latencyMs = ms;
    ringLen = Math.max(1, Math.round(ms / 1000 * sr));
    headRing = new Float64Array(ringLen);
    gateRing = new Uint8Array(ringLen);
    resetRing();
  }

  // Forget the write head's history. Needed whenever the head jumps (blank
  // tape, new take), or the jump would be replayed as a smear across the tape.
  function resetRing() {
    var i;
    for (i = 0; i < ringLen; i++) {
      headRing[i] = head;
      gateRing[i] = 0;
    }
    ringPos = 0;
    wpPrev = head;
    recGain = 0;
    writing = false;
  }

  function applyAge() {
    var age = clean ? 0 : wear;
    if (!sr) { return; }
    // One knob drives all the wear. Squared where a little goes a long way.
    wowDepth = 0.006 * age * age;           // slow pitch drift, up to 0.6 %
    flutDepth = 0.0015 * age;               // fast shimmer, up to 0.15 %
    wowStep = TWO_PI * 0.6 * CONTROL_EVERY / sr;
    flutStep = TWO_PI * 7 * CONTROL_EVERY / sr;
    // Playback high-cut: 16 kHz when new, 3 kHz when worn.
    lpCoef = 1 - Math.exp(-TWO_PI * 16000 * Math.pow(3000 / 16000, age) / sr);
    // Write-path high-cut, applied to the old layer each time it is recorded
    // over: layers get duller with every pass. Off at age 0 so a clean
    // machine does lossless sound-on-sound.
    wlpCoef = age < 0.02 ? 1 : 1 - Math.exp(-TWO_PI * 18000 * Math.pow(6000 / 18000, age) / sr);
    // Saturation: push the level into the curve, then pull it back so quiet
    // material ends up about twice as loud at full age, not four times.
    drive = 1 + 3 * age;
    makeup = 1 / (1.5 * Math.sqrt(drive));
    hissGain = 0.006 * Math.pow(age, 1.5);
  }

  function blank() {
    var i;
    for (i = 0; i < maxLen; i++) { tape[i] = 0; } // no TypedArray.fill on old browsers
    loopLen = 0;
    win = 0;
    head = 0;
    cur = 0;
    lp = 0;
    running = false;
    recOn = false;
    firstPass = false;
    demo = false;
    rewinding = false;
    rev++;
    resetRing();
  }

  // After a STOP: next start is from the beginning of the loop, not from where
  // the tape came to rest. A separate call because not every face wants it
  // (the tape deck resumes where it stopped, like a real one). The jump waits
  // until the tape has run down, so STOP keeps its pitch dive and an overdub
  // in progress finishes writing at the right place.
  function rewind() {
    if (loopLen && !running) { rewinding = true; }
  }

  function toStart() {
    rewinding = false;
    jumped = true; // it may still be heard running down
    head = 0;
    cur = 0;
    resetRing();
  }

  // End of the first take: the tape becomes a loop of length n.
  function closeLoop(n) {
    firstPass = false;
    recOn = false;
    if (n < MIN_LOOP_MS / 1000 * sr) {
      blank();
      return;
    }
    loopLen = n;
    setWindow();
    rev++;
    head -= n;
    if (head < 0 || head >= n) { head = 0; }
  }

  // Leaves full-scale peaks alone below 0.8 and bends them towards 1 above.
  // Exactly the identity for normal levels, on purpose: it runs on the old
  // layer at every overdub pass, so any colouring here would pile up.
  function knee(x) {
    var a = x < 0 ? -x : x;
    var u;
    if (a <= 0.8) { return x; }
    u = (a - 0.8) / 0.2;
    a = 0.8 + 0.2 * u / (1 + u);
    return x < 0 ? -a : a;
  }

  // Built-in loop for browsers with no microphone: four slow chords on a
  // soft electric-piano-like tone. Generated here rather than shipped as a
  // file, so it always matches the sample rate and loops exactly.
  function fillDemo() {
    var chords = [
      [220.00, 261.63, 329.63, 392.00], // Am7
      [174.61, 220.00, 261.63, 329.63], // Fmaj7
      [130.81, 196.00, 246.94, 329.63], // Cmaj7
      [196.00, 246.94, 293.66, 369.99]  // Gmaj7
    ];
    var per = Math.round(sr * 1.5);
    var total = per * chords.length;
    var edge = Math.round(sr * 0.02);
    var i, c, k, t, env, v, f, tail;
    blank();
    for (i = 0; i < total; i++) {
      c = (i / per) | 0;
      k = i - c * per;
      t = k / sr;
      // quick attack, long decay, and a short fade so each chord ends at zero
      env = (1 - Math.exp(-t * 120)) * Math.exp(-t * 2.2);
      tail = per - k;
      if (tail < edge) { env *= tail / edge; }
      v = 0;
      for (f = 0; f < 4; f++) {
        v += Math.sin(TWO_PI * chords[c][f] * t) + 0.25 * Math.sin(TWO_PI * chords[c][f] * 2 * t);
      }
      tape[i] = 0.11 * env * v;
    }
    loopLen = total;
    setWindow();
    demo = true;
    rev++;
  }

  // ---- low-pass ------------------------------------------------------------

  function cutHz(v) { return 80 * Math.pow(225, v); }

  // Every CONTROL_EVERY samples: move towards the fader, about 15 ms behind it.
  function tuneFilter() {
    var f, g;
    if (cut === 1 && cutNow === 1) { return; }
    cutNow += (cut - cutNow) * 0.1;
    if (Math.abs(cut - cutNow) < 0.0005) { cutNow = cut; }
    if ((cutNow < 1) !== filtering) {
      filtering = !filtering;
      jumped = true; // smooths over switching the filter in and out
      s1 = 0;
      s2 = lastY;
    }
    // A state-variable filter: stays stable while the cutoff moves.
    f = Math.min(cutHz(cutNow), sr * 0.45);
    g = Math.tan(Math.PI * f / sr);
    fA1 = 1 / (1 + g * (g + Math.SQRT2));
    fA2 = g * fA1;
    fA3 = g * fA2;
  }

  function lowPass(x) {
    var d = x - s2;
    var v1 = fA1 * s1 + fA2 * d;
    var v2 = s2 + fA2 * s1 + fA3 * d;
    s1 = 2 * v1 - s1;
    s2 = 2 * v2 - s2;
    // Down to real zero in silence: ever tinier numbers are slow to compute.
    if (s1 < 1e-9 && s1 > -1e-9) { s1 = 0; }
    if (s2 < 1e-9 && s2 > -1e-9) { s2 = 0; }
    return v2;
  }

  // ---- noise gate ----------------------------------------------------------
  // The raw mic always hears the room, and every overdub pass writes that onto
  // the tape again. So while nothing louder than the room comes in, REC writes
  // next to nothing. It only touches what is recorded, never the playback.

  // Once per block: learn how loud the room is. The quietest block wins at
  // once; a louder room is believed only slowly. Not while the loop plays
  // (that is our own speaker), and only up to a low ceiling while recording,
  // or a long quiet note would be taken for noise and fade away.
  function learnNoise(peak) {
    var top = 0;
    if (peak < noise) {
      noise = Math.max(peak, 0.0002);
    } else if (recOn) {
      top = 0.004;
    } else if (cur === 0) {
      top = 0.01;
    }
    if (noise < top) { noise = Math.min(noise * (recOn ? 1.01 : 1.05), peak, top); }
  }

  // One input sample through the gate. Fully open from 10 dB above the room;
  // below that it turns down steeply, rather than switching off.
  function gate(s) {
    var a = s < 0 ? -s : s;
    var x;
    gEnv *= gRel;
    if (a > gEnv) { gEnv = a; }
    x = gEnv / (noise * 3);
    x = x >= 1 ? 1 : Math.max(0.03, x * x * x);
    gGain += (x - gGain) * (x > gGain ? gOpen : gClose);
    return s * gGain;
  }

  // With only part of the loop in use, DECAY would leave a step in level where
  // that part ends, and at the loop seam: a click once all of it plays again.
  // So the tape just outside fades along, less and less with distance.
  function feather() {
    var j, k;
    for (j = 0; j < edge; j++) {
      k = 1 - decG * (1 - j / edge);
      if (win + j < loopLen) { tape[win + j] *= k; }
      if (loopLen - 1 - j >= win + edge) { tape[loopLen - 1 - j] *= k; }
    }
  }

  // ---- the processor -------------------------------------------------------

  function onAudio(e) {
    var inp = e.inputBuffer.getChannelData(0);
    var out = e.outputBuffer.getChannelData(0);
    var n = out.length;
    var i, j, s, a, len, target, r, i0, i1, x, v, y, mot, wp, gd, steps, idx, old, keep, sIn, rg, dk, some;
    var pin = 0, pout = 0;

    if (!tape) {
      for (i = 0; i < n; i++) { out[i] = 0; }
      return;
    }
    if (cal) {
      calibrate(inp, out, n);
      return;
    }
    if (rewinding && cur === 0) { toStart(); }

    for (i = 0; i < n; i++) {
      s = inp[i];
      a = s < 0 ? -s : s;
      if (a > pin) { pin = a; }
      if (gateOn) { s = gate(s); }

      // -- tape speed, with inertia, wow and flutter
      target = running ? speed : 0;
      cur += (target - cur) * glideK;
      if (target === 0 && cur < 0.0005) { cur = 0; }
      if (--ctl <= 0) {
        ctl = CONTROL_EVERY;
        tuneFilter();
        wowPhase += wowStep;
        if (wowPhase > TWO_PI) { wowPhase -= TWO_PI; }
        flutPhase += flutStep;
        if (flutPhase > TWO_PI) { flutPhase -= TWO_PI; }
        mod = 1 + wowDepth * Math.sin(wowPhase) + flutDepth * Math.sin(flutPhase);
      }
      r = cur * mod;

      len = loopLen ? win : maxLen;
      some = win < loopLen; // only part of the loop is in use

      oldG += (fade - oldG) * parK;
      if (Math.abs(fade - oldG) < 0.00001) { oldG = fade; }
      decG += (decay - decG) * parK;
      if (Math.abs(decay - decG) < 0.00001) { decG = decay; }

      // -- playback head: read under the head, linear interpolation.
      // Nothing to read during the first take (the tape ahead is blank).
      x = 0;
      if (loopLen) {
        i0 = head | 0;
        i1 = i0 + 1;
        if (i1 >= len) { i1 = 0; }
        x = tape[i0] + (tape[i1] - tape[i0]) * (head - i0);
      }
      lp += (x - lp) * lpCoef;

      // -- write head.
      // What the player adds now is a reaction to sound that left the head
      // one round trip ago (output buffer + speaker + mic + input buffer).
      // So it belongs on the tape where the head WAS then, not where it is
      // now. The delay line gives that position; the REC gate goes through
      // the same delay so the end of a take is not cut short by the latency.
      wp = headRing[ringPos];
      gd = gateRing[ringPos];
      headRing[ringPos] = head;
      gateRing[ringPos] = recOn ? (firstPass ? 2 : 1) : 0;
      if (++ringPos >= ringLen) { ringPos = 0; }

      if (gd) {
        // MIX is about old against new. A first take (2) has nothing under it
        // and always goes in at full level.
        a = gd === 2 ? 1 : fresh;
        newG = recGain === 0 ? a : newG + (a - newG) * parK;
        if (recGain < 1) {
          recGain += rampStep;
          if (recGain > 1) { recGain = 1; }
        }
      } else if (recGain > 0) {
        recGain -= rampStep;
        if (recGain < 0) { recGain = 0; }
      }

      // The write head passed `steps` whole tape samples since last time:
      // none or one below normal speed, two or three above it. Each is
      // written exactly once per pass, whatever the speed.
      steps = (wp | 0) - (wpPrev | 0);
      if (wp < wpPrev) { steps += len; }           // went round the loop end
      if (steps < 0 || steps > 8) { steps = 0; }   // a jump, not tape travel

      if (steps && (recGain > 0 || decG > 0)) {
        dk = 1 - decG; // DECAY, whether recording or not
        idx = wpPrev | 0;
        for (j = 1; j <= steps; j++) {
          if (++idx >= len) { idx -= len; }
          old = tape[idx];
          if (recGain === 0) {
            old *= dk;
            // Down to real silence: ever tinier numbers are slow to compute.
            tape[idx] = old < 0.000001 && old > -0.000001 ? 0 : old;
            continue;
          }
          rg = recGain;
          if (some) { // no hard edges against the part not in use
            if (idx < edge) { rg *= idx / edge; }
            else if (len - 1 - idx < edge) { rg *= Math.max(0, len - 1 - idx) / edge; }
          }
          // FADE: how much of the old layer survives this pass.
          keep = 1 - rg * (1 - oldG);
          if (!writing) {
            wlp = old; // start the filter on the signal, not on stale state
            writing = true;
          }
          wlp += (old - wlp) * wlpCoef;
          // Above normal speed, spread the input across the skipped samples.
          sIn = prevIn + (s - prevIn) * (j / steps);
          tape[idx] = knee(wlp * keep * dk + sIn * rg * newG);
        }
        if (some && decG > 0 && wp < wpPrev) { feather(); }
      }
      if (recGain === 0) { writing = false; }
      wpPrev = wp;
      prevIn = s;

      // -- output: saturation and hiss. The mic is never passed straight
      // through (no monitoring), so the speaker cannot howl into the mic.
      if (clean) {
        y = x; // cannot clip: knee() keeps everything on the tape within 1
      } else {
        v = lp * drive;
        if (v > 1) { v = 1; } else if (v < -1) { v = -1; }
        y = (1.5 - 0.5 * v * v) * v * makeup;
        if (hissGain) { y += hissGain * (Math.random() * 2 - 1); }
      }
      if (filtering) { y = lowPass(y); }
      // A stopped tape gives no signal: fade out as it slows, so STOP does
      // not freeze on whatever sample is under the head.
      mot = cur >= 0.25 ? 1 : cur * 4;
      y *= mot;
      if (mixing) {
        a = recOn && !firstPass ? fade : 1;
        monG += (a - monG) * parK;
        y *= monG;
      }
      if (jumped) {
        off = lastY - y;
        jumped = false;
      }
      if (off) {
        y += off;
        off *= offK;
        if (off < 0.00001 && off > -0.00001) { off = 0; }
      }
      lastY = y;
      out[i] = y;
      a = y < 0 ? -y : y;
      if (a > pout) { pout = a; }

      // -- move the tape
      head += r;
      if (head >= len) {
        if (loopLen) {
          head -= len;
          if (head >= win) { head %= win; } // LENGTH was pulled in past the head
          jumped = some;
        } else {
          closeLoop(maxLen); // first take hit the end of the tape
        }
      }
    }
    if (hasMic) { learnNoise(pin); }
    inPeak = pin;
    outPeak = pout;
  }

  // ---- latency measurement (dev aid) ---------------------------------------
  // Plays a short beep and times its arrival at the mic. Needs the speaker
  // (no headphones) and a quiet room. Call from a console:
  //   TapeEngine.measureLatency(function (r) { console.log(r); })
  // then feed the result to TapeEngine.setLatency(ms) or ?lat=<ms>.

  function measureLatency(cb) {
    if (!tape || !hasMic || cal) { return false; }
    running = false;
    recOn = false;
    cal = { pos: 0, buf: new Float32Array(Math.round(sr * 0.6)), cb: cb };
    return true;
  }

  function calibrate(inp, out, n) {
    var beep = Math.round(sr * 0.003);
    var total = cal.buf.length;
    var i, a, peak, at, floor, count, done;
    for (i = 0; i < n; i++) {
      out[i] = cal.pos < beep ? 0.8 * Math.sin(TWO_PI * 2000 * cal.pos / sr) : 0;
      if (cal.pos < total) { cal.buf[cal.pos] = inp[i]; }
      cal.pos++;
    }
    if (cal.pos < total) { return; }

    peak = 0;
    for (i = 0; i < total; i++) {
      a = Math.abs(cal.buf[i]);
      if (a > peak) { peak = a; }
    }
    at = 0;
    for (i = 0; i < total; i++) {
      if (Math.abs(cal.buf[i]) >= peak * 0.5) { at = i; break; }
    }
    // Noise floor from the last fifth of the capture: if the peak is not
    // well above it, the beep was not heard and the result means nothing.
    floor = 0;
    count = 0;
    for (i = Math.round(total * 0.8); i < total; i++) {
      floor += Math.abs(cal.buf[i]);
      count++;
    }
    done = cal.cb;
    cal = null;
    if (done) {
      done({ ms: at / sr * 1000, samples: at, peak: peak, noise: floor / count, usedMs: latencyMs });
    }
  }

  // ---- power, context, microphone ------------------------------------------

  // Must be called from inside a tap: iOS only creates and resumes audio there.
  function power() {
    var AC, silent, src, make;
    powered = true;

    if (ctx) {
      wake();
      // After a lock or app switch iOS may have ended the mic track.
      if (hasMic && micEnded()) {
        hasMic = false;
        askMic();
      }
      return;
    }

    AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) {
      micState = 'missing';
      powered = false;
      return;
    }
    ctx = new AC();
    wake();

    // iOS only unlocks output if a sound starts inside the tap handler.
    silent = ctx.createBuffer(1, 1, ctx.sampleRate);
    src = ctx.createBufferSource();
    src.buffer = silent;
    src.connect(ctx.destination);
    if (src.start) { src.start(0); } else { src.noteOn(0); }

    make = ctx.createScriptProcessor || ctx.createJavaScriptNode;
    processor = make.call(ctx, BUFFER_SIZE, 1, 1);
    processor.onaudioprocess = onAudio;
    // Has to be connected to the destination or it never runs.
    processor.connect(ctx.destination);
    // Old WebKit garbage-collects audio nodes nobody references, and the
    // sound just stops. Keep them reachable for the life of the page.
    api._nodes = { ctx: ctx, processor: processor };

    askMic();
  }

  function wake() {
    if (ctx && ctx.resume && ctx.state !== 'running') { ctx.resume(); }
  }

  function micEnded() {
    var tracks = stream && stream.getAudioTracks ? stream.getAudioTracks() : [];
    return !tracks.length || tracks[0].readyState === 'ended';
  }

  function askMic() {
    // Raw mic: echo cancelling and noise suppression are made for calls.
    var raw = { audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } };
    var md = navigator.mediaDevices;
    var legacy;

    // ?nomic forces the no-microphone path, to work on the demo-tape mode.
    if (param('nomic') !== null) {
      onMicFail({ name: 'missing' });
      return;
    }
    micState = 'asking';

    if (md && md.getUserMedia) {
      md.getUserMedia(raw).then(onMic, function (e) {
        var name = e && e.name;
        if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
          onMicFail(e);
          return;
        }
        // Some old builds reject constraint objects they do not know.
        md.getUserMedia({ audio: true }).then(onMic, onMicFail);
      });
      return;
    }
    legacy = navigator.getUserMedia || navigator.webkitGetUserMedia || navigator.mozGetUserMedia;
    if (legacy) {
      legacy.call(navigator, { audio: true }, onMic, onMicFail);
      return;
    }
    onMicFail({ name: 'missing' });
  }

  function onMic(s) {
    stream = s;
    if (micSource) { micSource.disconnect(); }
    micSource = ctx.createMediaStreamSource(s);
    micSource.connect(processor);
    api._nodes.micSource = micSource;
    api._nodes.stream = s;
    // The tape is only made now: iOS can change the sample rate when the mic
    // opens, and the tape must match the rate the processor really runs at.
    if (!tape) { setup(ctx.sampleRate, MAX_SECONDS); }
    hasMic = true;
    micState = 'ok';
  }

  function onMicFail(e) {
    var name = e && e.name;
    hasMic = false;
    micState = (name === 'NotAllowedError' || name === 'PermissionDeniedError') ? 'refused' : 'missing';
    if (!tape) {
      setup(ctx.sampleRate, MAX_SECONDS);
      fillDemo();
    }
  }

  // ---- controls ------------------------------------------------------------

  function toggleRec() {
    if (!powered || !tape || !hasMic) { return; }
    if (recOn) {
      if (firstPass) {
        closeLoop(Math.floor(head)); // also switches REC off
      } else {
        recOn = false;
      }
      return;
    }
    if (!loopLen) {
      // Blank tape: REC starts the tape. Straight to speed, no glide, or the
      // first notes would be recorded with a pitch sweep.
      head = 0;
      resetRing();
      firstPass = true;
      running = true;
      cur = speed;
    } else {
      if (rewinding) { toStart(); } // pressed before the tape had run down
      running = true; // REC on a stopped loop also starts it
    }
    recOn = true;
  }

  function togglePlay() {
    if (!powered || !tape) { return; }
    if (running) {
      if (firstPass) { closeLoop(Math.floor(head)); }
      recOn = false;
      running = false;
    } else if (loopLen) {
      if (rewinding) { toStart(); }
      running = true;
    }
  }

  function erase() {
    if (!tape) { return; } // works while off too: the tape outlives the power
    blank();
  }

  // Power off, or the page went to the background: stop cleanly, keep the tape.
  function sleep() {
    if (tape && firstPass) { closeLoop(Math.floor(head)); }
    recOn = false;
    running = false;
    powered = false;
  }

  function clamp(v, lo, hi) {
    return v < lo ? lo : (v > hi ? hi : v);
  }

  function getState() {
    return {
      powered: powered,
      mic: micState,
      hasMic: hasMic,
      demo: demo,
      ready: !!tape,
      running: running,
      recording: recOn,
      firstPass: firstPass,
      empty: !loopLen && !firstPass,
      rev: rev,
      head: head,             // in samples, like loopSamples and maxSamples
      loopSamples: loopLen,
      windowSamples: win,     // the part of it in use, from the start
      decay: decay,
      maxSamples: maxLen,
      seconds: sr ? head / sr : 0,
      loopSeconds: sr ? loopLen / sr : 0,
      tapeSpeed: cur,
      inPeak: inPeak,
      outPeak: outPeak,
      sampleRate: sr,
      latencyMs: latencyMs,
      ctxState: ctx ? ctx.state : 'none'
    };
  }

  var api = window.TapeEngine = {
    power: power,
    sleep: sleep,
    toggleRec: toggleRec,
    togglePlay: togglePlay,
    rewind: rewind,
    erase: erase,
    // 0 holds the tape still without leaving play. Each face picks its own
    // range: the tape deck's knob only goes down to 0.5.
    setSpeed: function (v) { speed = clamp(v, 0, 2); },
    setFade: function (v) { fade = clamp(v, 0, 1); },
    // Old layers against the new one: 0 keeps only the new, 1 only the old.
    // Equal power, so in the middle both go in 3 dB down. At full level the
    // speaker leaking into the mic would make the loop louder every pass.
    setMix: function (v) {
      v = clamp(v, 0, 1) * Math.PI / 2;
      fade = Math.sin(v);
      fresh = Math.max(0, Math.cos(v));
      mixing = true;
    },
    setFilter: function (v) { cut = clamp(v, 0, 1); },
    filterHz: cutHz,
    setDecay: function (v) { decay = clamp(v, 0, 1); },
    setLength: function (v) { part = clamp(v, 0, 1); if (loopLen) { setWindow(); } },
    setGate: function (on) { gateOn = !!on; },
    setAge: function (v) { wear = clamp(v, 0, 1); applyAge(); },
    setClean: function (on) { clean = !!on; applyAge(); },
    getState: getState,
    // The tape itself, read-only by convention: for UIs that draw the loop.
    getTape: function () { return tape; },
    measureLatency: measureLatency,
    setLatency: function (ms) { if (tape && ms > 0) { setLatency(ms); } },
    _nodes: null,
    // Hooks for dev/test-engine.js, which runs the processor without a browser.
    _test: {
      setup: function (rate, seconds) {
        setup(rate, seconds);
        powered = true;
        hasMic = true;
        micState = 'ok';
      },
      audio: onAudio,
      tape: function () { return tape; },
      fillDemo: fillDemo
    }
  };
}());
