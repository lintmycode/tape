/*
 * tape spike (specs/tape.md, build step 0).
 *
 * Proves the risky chain on the target device (iPad mini 3, iOS 12 Safari):
 * tap -> audio context -> mic -> ScriptProcessor -> record 3 s -> loop at half speed.
 *
 * ES5 ONLY: this file must parse on iOS 12 Safari and Chrome 49.
 * No let/const, arrow functions, template strings, fetch, async.
 *
 * Everything it learns is written to the on-page log, because the old iPad is
 * usually tested without a debugger attached.
 */
(function () {
  'use strict';

  var REC_SECONDS = 3;
  // 2048 frames (~46 ms): small buffers glitch on old iPads.
  var BUFFER_SIZE = 2048;
  // Short fade at both ends of the recording so the loop seam does not click.
  var FADE_MS = 10;

  var ctx = null;
  var processor = null;
  var micSource = null;

  var tape = null;
  var tapeLen = 0;
  var tapeRate = 0;

  var state = 'off'; // off | idle | rec | play
  var head = 0;      // fractional read position, in samples
  var recPos = 0;
  var speed = 0.5;

  // Counters read by the status line; written from the audio callback.
  var callbacks = 0;
  var inPeak = 0;
  var outPeak = 0;
  var loopJustClosed = false;

  // Old WebKit garbage-collects audio nodes that have no JS reference, which
  // silently stops the audio. Holding them on window prevents that, and makes
  // them reachable from a remote inspector.
  var dbg = window.__tape = {};

  var t0 = Date.now();
  var logEl = document.getElementById('log');
  var statusEl = document.getElementById('status');

  function log(msg) {
    var t = ((Date.now() - t0) / 1000).toFixed(1);
    logEl.value += '[' + t + '] ' + msg + '\n';
    logEl.scrollTop = logEl.scrollHeight;
  }

  function errName(e) {
    return (e && (e.name || e.message)) || String(e);
  }

  function byId(id) {
    return document.getElementById(id);
  }

  function enable(id) {
    byId(id).disabled = false;
  }

  // ---- audio ---------------------------------------------------------------

  function power() {
    if (ctx) {
      wake();
      return;
    }
    var AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) {
      log('FAIL: no AudioContext in this browser');
      return;
    }
    ctx = dbg.ctx = new AC();
    log('context: ' + (window.AudioContext ? 'AudioContext' : 'webkitAudioContext') +
        ', sampleRate ' + ctx.sampleRate + ', state ' + ctx.state);

    wake();

    // iOS only unlocks audio output if a sound is started inside the tap
    // handler itself, so play one silent sample here.
    var silent = ctx.createBuffer(1, 1, ctx.sampleRate);
    var src = ctx.createBufferSource();
    src.buffer = silent;
    src.connect(ctx.destination);
    if (src.start) { src.start(0); } else { src.noteOn(0); }

    var make = ctx.createScriptProcessor || ctx.createJavaScriptNode;
    processor = dbg.processor = make.call(ctx, BUFFER_SIZE, 1, 1);
    processor.onaudioprocess = onAudio;
    // Must be connected to the destination or it never fires.
    processor.connect(ctx.destination);

    state = 'idle';
    enable('tone');
    enable('stop');
    askMic();
  }

  // iOS starts (and after an interruption, returns to) a suspended context.
  // resume() only works from inside a tap, so every button calls this.
  function wake() {
    if (!ctx || !ctx.resume || ctx.state === 'running') { return; }
    var p = ctx.resume();
    if (p && p.then) {
      p.then(function () {
        log('resume ok, state ' + ctx.state);
      }, function (e) {
        log('resume FAIL: ' + errName(e));
      });
    }
  }

  function askMic() {
    // Ask for the raw mic: phone-call processing ruins music.
    var raw = { audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } };
    var md = navigator.mediaDevices;

    if (md && md.getUserMedia) {
      log('mic api: mediaDevices.getUserMedia');
      md.getUserMedia(raw).then(onMic, function (e) {
        var name = errName(e);
        if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
          onMicFail(e);
          return;
        }
        // Some old builds reject constraint objects they do not know.
        log('mic with raw constraints failed (' + name + '), retrying plain');
        md.getUserMedia({ audio: true }).then(onMic, onMicFail);
      });
      return;
    }

    var legacy = navigator.getUserMedia || navigator.webkitGetUserMedia || navigator.mozGetUserMedia;
    if (legacy) {
      log('mic api: legacy callback getUserMedia');
      legacy.call(navigator, { audio: true }, onMic, onMicFail);
      return;
    }

    var insecure = location.protocol !== 'https:' && location.hostname !== 'localhost';
    log('FAIL: no mic API here' + (insecure ? ' (page is not HTTPS, that alone hides it)' : ''));
  }

  function onMic(stream) {
    dbg.stream = stream;
    micSource = dbg.micSource = ctx.createMediaStreamSource(stream);
    micSource.connect(processor);
    var tracks = stream.getAudioTracks ? stream.getAudioTracks() : [];
    // iOS may change the context sample rate once the mic opens; that is why
    // the tape is only allocated when REC is pressed.
    log('mic OK' + (tracks[0] && tracks[0].label ? ' (' + tracks[0].label + ')' : '') +
        ', sampleRate now ' + ctx.sampleRate + ', state ' + ctx.state);
    enable('rec');
  }

  function onMicFail(e) {
    log('FAIL: mic refused: ' + errName(e) + '. TEST TONE still works.');
  }

  function ensureTape() {
    if (tape && tapeRate === ctx.sampleRate) { return; }
    tapeRate = ctx.sampleRate;
    tapeLen = Math.round(tapeRate * REC_SECONDS);
    tape = dbg.tape = new Float32Array(tapeLen);
    log('tape: ' + tapeLen + ' samples at ' + tapeRate + ' Hz');
  }

  function closeLoop() {
    var fade = Math.min(Math.round(tapeRate * FADE_MS / 1000), tapeLen >> 1);
    var i, g;
    for (i = 0; i < fade; i++) {
      g = i / fade;
      tape[i] *= g;
      tape[tapeLen - 1 - i] *= g;
    }
    head = 0;
    state = 'play';
    loopJustClosed = true; // logged by the status timer, not from the audio callback
  }

  function onAudio(e) {
    var inp = e.inputBuffer.getChannelData(0);
    var out = e.outputBuffer.getChannelData(0);
    var n = out.length;
    var i, s, a, i0, i1, o;

    callbacks++;

    for (i = 0; i < n; i++) {
      s = inp[i];
      a = s < 0 ? -s : s;
      if (a > inPeak) { inPeak = a; }

      // The mic is never copied straight to the output (no monitoring), so
      // the speaker cannot howl back into the mic.
      o = 0;

      if (state === 'rec') {
        tape[recPos++] = s;
        if (recPos >= tapeLen) { closeLoop(); }
      } else if (state === 'play') {
        // Linear interpolation between the two samples around the head.
        i0 = head | 0;
        i1 = i0 + 1;
        if (i1 >= tapeLen) { i1 = 0; }
        o = tape[i0] + (tape[i1] - tape[i0]) * (head - i0);
        head += speed;
        if (head >= tapeLen) { head -= tapeLen; }
        a = o < 0 ? -o : o;
        if (a > outPeak) { outPeak = a; }
      }

      out[i] = o;
    }
  }

  // ---- buttons -------------------------------------------------------------

  function rec() {
    wake();
    ensureTape();
    recPos = 0;
    state = 'rec';
    log('REC: recording ' + REC_SECONDS + ' s');
  }

  // Fills the tape with four notes so the playback path (and the speed change)
  // can be checked on a device where the mic is missing or refused.
  function tone() {
    var notes = [220, 277.18, 329.63, 440];
    var per, i, k, t, env;
    wake();
    ensureTape();
    state = 'idle';
    per = Math.floor(tapeLen / notes.length);
    for (i = 0; i < tapeLen; i++) {
      k = Math.min((i / per) | 0, notes.length - 1);
      t = (i - k * per) / tapeRate;
      env = Math.exp(-4 * t); // plucked decay
      tape[i] = 0.4 * env * Math.sin(2 * Math.PI * notes[k] * t);
    }
    closeLoop();
    log('TEST TONE on tape');
  }

  function stop() {
    wake();
    if (state !== 'off') { state = 'idle'; }
    log('STOP');
  }

  function setSpeed(v) {
    wake();
    speed = v;
    log('speed ' + v + 'x');
  }

  byId('power').onclick = power;
  byId('rec').onclick = rec;
  byId('tone').onclick = tone;
  byId('stop').onclick = stop;

  (function () {
    var btns = document.querySelectorAll('.speed');
    var i;
    function bind(btn) {
      btn.onclick = function () {
        setSpeed(parseFloat(btn.getAttribute('data-speed')));
      };
    }
    for (i = 0; i < btns.length; i++) { bind(btns[i]); }
  }());

  // ---- diagnostics ---------------------------------------------------------

  var lastCallbacks = 0;
  var lastTick = Date.now();

  setInterval(function () {
    var now = Date.now();
    var perSec = (callbacks - lastCallbacks) * 1000 / (now - lastTick);
    lastCallbacks = callbacks;
    lastTick = now;

    if (loopJustClosed) {
      loopJustClosed = false;
      log('loop closed, playing at ' + speed + 'x');
    }

    if (!ctx) {
      statusEl.textContent = 'off';
      return;
    }
    // callbacks/s should sit near sampleRate / BUFFER_SIZE (about 21.5 at
    // 44.1 kHz). Lower means the device is dropping audio.
    statusEl.textContent = state +
      ' | ctx ' + ctx.state + ' ' + ctx.sampleRate + ' Hz' +
      ' | callbacks/s ' + perSec.toFixed(1) +
      ' (want ' + (ctx.sampleRate / BUFFER_SIZE).toFixed(1) + ')' +
      ' | in ' + inPeak.toFixed(3) +
      ' | out ' + outPeak.toFixed(3) +
      ' | head ' + (tapeRate ? (head / tapeRate).toFixed(2) : '0.00') + ' s';
    inPeak = 0;
    outPeak = 0;
  }, 500);

  // Read by the automated check; handy from a remote inspector too.
  dbg.peek = function () {
    var peak = 0;
    var i, a;
    if (tape) {
      for (i = 0; i < tapeLen; i++) {
        a = tape[i] < 0 ? -tape[i] : tape[i];
        if (a > peak) { peak = a; }
      }
    }
    return {
      state: state, speed: speed, head: head, callbacks: callbacks,
      tapeLen: tapeLen, tapeRate: tapeRate, tapePeak: peak,
      ctxState: ctx ? ctx.state : 'none'
    };
  };

  window.onerror = function (msg, src, line) {
    log('JS ERROR: ' + msg + ' (line ' + line + ')');
  };

  document.addEventListener('visibilitychange', function () {
    log('page ' + (document.hidden ? 'hidden' : 'visible') + (ctx ? ', ctx ' + ctx.state : ''));
  });

  log(navigator.userAgent);
  log('protocol ' + location.protocol +
      ' | AudioContext ' + (window.AudioContext ? 'yes' : (window.webkitAudioContext ? 'webkit' : 'NO')) +
      ' | mediaDevices ' + (navigator.mediaDevices && navigator.mediaDevices.getUserMedia ? 'yes' : 'no') +
      ' | legacy gUM ' + (navigator.getUserMedia || navigator.webkitGetUserMedia ? 'yes' : 'no'));
}());
