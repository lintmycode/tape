/*
 * tape / mono: the minimal face. Same engine as the tape deck (js/engine.js),
 * but the loop is drawn as a bar graph with a playhead instead of reels.
 *
 * ES5 ONLY: must parse on iOS 12 Safari and Chrome 49. Canvas 2D, touch
 * events with mouse fallback, no libraries.
 */
(function () {
  'use strict';

  var E = window.TapeEngine;
  var TOUCH = 'ontouchstart' in window;
  var HOLD_MS = 1000;

  // The whole palette. One accent, used only while recording.
  // Keep in step with scss/mono.scss.
  var BG = '#0a0a0a';
  var FG = '#ededeb';
  var DIM = '#5e5e5c';
  var FAINT = '#242424';
  var ACCENT = '#ff4d2e';

  var MARGIN = 24;  // left/right inset of the graph, matches the rows below it
  var PITCH = 4;    // one bar every 4 px: 2 px bar, 2 px gap

  function $(id) {
    return document.getElementById(id);
  }

  function setClass(el, name, on) {
    // classList.toggle(name, force) is unreliable on old WebKit.
    if (on) { el.classList.add(name); } else { el.classList.remove(name); }
  }

  // ---- the graph -----------------------------------------------------------

  var cv = $('cv');
  var g = cv.getContext('2d');
  var dpr = 1, W = 0, H = 0;
  var cols = 0;
  var peaks = null;   // loudest sample in each bar's slice of the tape
  var stale = true;   // everything needs recomputing
  var rev = -1;
  var span = 0;       // samples of tape the full width stands for
  var win = 0;        // first take: current width of the time window
  var dirty = 0;      // frames left to keep refreshing bars near the head
  var vu = 0;

  function size() {
    var box = $('graph');
    dpr = window.devicePixelRatio || 1;
    W = box.clientWidth;
    H = box.clientHeight;
    // Backing store in device pixels, or the 1 px lines blur on retina.
    cv.width = Math.round(W * dpr);
    cv.height = Math.round(H * dpr);
    cv.style.width = W + 'px';
    cv.style.height = H + 'px';
    cols = Math.max(8, Math.floor((W - 2 * MARGIN) / PITCH));
    peaks = new Float32Array(cols);
    stale = true;
  }

  // Peak of one bar. `limit` is how far the tape holds anything (the loop
  // length, or the head during a first take). Long slices are probed, not
  // scanned: at most ~96 samples a bar, which keeps a 30 s loop cheap.
  function computeCol(c, data, limit) {
    var a = Math.floor(c * span / cols);
    var b = Math.floor((c + 1) * span / cols);
    var p = 0;
    var i, v, step;
    if (b > limit) { b = limit; }
    step = Math.max(1, Math.floor((b - a) / 96));
    for (i = a; i < b; i += step) {
      v = data[i];
      if (v < 0) { v = -v; }
      if (v > p) { p = v; }
    }
    peaks[c] = p;
  }

  function update(st) {
    var data = E.getTape();
    var sr = st.sampleRate;
    var newSpan, limit, c, k, n, lag;

    // What the width stands for:
    //  - a loop: exactly the loop;
    //  - a first take (length not known yet): a window that starts at 4 s
    //    and doubles each time the recording reaches its right edge.
    if (st.loopSamples) {
      newSpan = st.loopSamples;
      win = 0;
    } else if (st.firstPass) {
      if (!win) { win = 4 * sr; }
      while (st.head > win && win < st.maxSamples) { win = Math.min(win * 2, st.maxSamples); }
      newSpan = win;
    } else {
      newSpan = 0;
      win = 0;
    }

    if (!data || !newSpan) {
      span = 0;
      return;
    }
    limit = st.loopSamples || Math.ceil(st.head);

    if (stale || st.rev !== rev || newSpan !== span) {
      span = newSpan;
      rev = st.rev;
      stale = false;
      for (c = 0; c < cols; c++) { computeCol(c, data, limit); }
    } else if (st.recording || dirty > 0) {
      // Only the bars the write head has just been over can have changed.
      // It trails the playhead by the latency; refresh generously behind it.
      lag = (st.latencyMs / 1000 + 0.3) * sr * 2;
      n = Math.min(cols, Math.ceil(lag / span * cols) + 2);
      c = Math.floor(st.head / span * cols);
      for (k = 0; k <= n; k++) {
        if (c < 0) {
          if (!st.loopSamples) { break; }
          c += cols; // went round the loop start
        }
        if (c < cols) { computeCol(c, data, limit); }
        c--;
      }
    }
    // Keep refreshing a little after REC goes off: the write head is still
    // finishing the take.
    if (st.recording) { dirty = 40; } else if (dirty > 0) { dirty--; }
  }

  function draw(st) {
    var x0 = MARGIN;
    var iw = W - 2 * MARGIN;
    var mid = Math.round(H / 2);
    var half = H / 2 - 36;
    var bar = iw / cols;
    var sr = st.sampleRate;
    var i, h, p, pc, x, secs, step, t, level, db;

    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = BG;
    g.fillRect(0, 0, W, H);

    // Level: input while recording, output otherwise. A thin line, not a meter.
    level = st.recording ? st.inPeak : st.outPeak;
    vu = Math.max(level, vu * 0.9);
    db = 20 * Math.log(Math.max(vu, 0.0001)) / Math.LN10;
    p = (db + 54) / 54;
    if (p < 0) { p = 0; } else if (p > 1) { p = 1; }
    g.fillStyle = FAINT;
    g.fillRect(x0, 9, iw, 1);
    if (st.powered) {
      g.fillStyle = st.recording ? ACCENT : DIM;
      g.fillRect(x0, 8, iw * p, 3);
    }

    // Zero line. Not while off: "tap to start" sits exactly there.
    if (st.powered) {
      g.fillStyle = FAINT;
      g.fillRect(x0, mid, iw, 1);
    }

    if (!span) {
      if (st.powered && st.ready) {
        g.fillStyle = DIM;
        g.font = '11px Menlo, Courier, monospace';
        g.textAlign = 'center';
        g.fillText(st.hasMic ? 'REC TO START A LOOP' : 'NO TAPE', W / 2, mid - 14);
      }
      return;
    }

    // Bars, mirrored about the zero line. Up to the playhead they are lit,
    // after it dim, so the graph doubles as the position display. During a
    // first take everything recorded so far is in the accent colour.
    pc = st.head / span * cols;
    g.fillStyle = st.firstPass ? ACCENT : FG;
    for (i = 0; i < cols; i++) {
      if (i > pc) {
        if (st.firstPass) { break; } // nothing recorded beyond the head yet
        g.fillStyle = DIM;
      }
      p = peaks[i];
      if (p > 1) { p = 1; }
      // Power curve: mic takes are quiet, a linear scale would look empty.
      h = Math.pow(p, 0.55) * half;
      if (h < 0.5) { h = 0.5; }
      g.fillRect(x0 + i * bar, mid - h, 2, h * 2);
    }

    // Playhead.
    x = x0 + st.head / span * iw;
    g.fillStyle = st.recording ? ACCENT : FG;
    g.fillRect(Math.round(x), 22, 1, H - 50);

    // Time axis: a tick every 1, 2 or 5 seconds, whichever keeps it sparse.
    secs = span / sr;
    step = secs <= 8 ? 1 : (secs <= 16 ? 2 : 5);
    g.fillStyle = DIM;
    g.font = '10px Menlo, Courier, monospace';
    g.textAlign = 'left';
    for (t = 0; t <= secs + 0.001; t += step) {
      x = Math.round(x0 + t / secs * iw);
      if (x > x0 + iw - 1) { x = x0 + iw - 1; }
      g.fillRect(x, H - 22, 1, 6);
      if (x < x0 + iw - 14) { g.fillText(String(t), x + 4, H - 8); }
    }
  }

  // ---- buttons -------------------------------------------------------------

  // Act on touchstart, not click: REC timing is the instrument, and a click
  // arrives late. preventDefault stops the follow-up mouse events and zoom.
  function onPress(el, down, up) {
    function release() {
      el.classList.remove('down');
      if (up) { up(); }
    }
    if (TOUCH) {
      el.addEventListener('touchstart', function (e) {
        e.preventDefault();
        el.classList.add('down');
        down();
      });
      el.addEventListener('touchend', function (e) {
        e.preventDefault();
        release();
      });
      el.addEventListener('touchcancel', release);
    }
    el.addEventListener('mousedown', function (e) {
      e.preventDefault();
      el.classList.add('down');
      down();
    });
    el.addEventListener('mouseup', release);
    el.addEventListener('mouseleave', function () {
      if (el.classList.contains('down')) { release(); }
    });
  }

  // Power is on `click`: iOS only lets audio start from a touchend/click,
  // and this path was proven on the iPad by the spike.
  function togglePower() {
    if (E.getState().powered) { E.sleep(); } else { E.power(); }
  }
  $('start').addEventListener('click', togglePower);
  $('power').addEventListener('click', togglePower);

  onPress($('rec'), function () { E.toggleRec(); });
  onPress($('play'), function () { E.togglePlay(); });

  // CLEAR must be held, so a stray touch cannot wipe the loop. The bar along
  // its bottom edge fills while holding (a CSS transition on .holding).
  var clearKey = $('clear');
  var clearTimer = null;
  onPress(clearKey, function () {
    if (!E.getState().powered) { return; }
    clearKey.classList.add('holding');
    clearTimer = setTimeout(function () {
      clearKey.classList.remove('holding');
      E.erase();
    }, HOLD_MS);
  }, function () {
    clearKey.classList.remove('holding');
    clearTimeout(clearTimer);
  });

  // Desktop convenience: space = play/stop, R = rec.
  document.addEventListener('keydown', function (e) {
    if (e.keyCode === 32) { e.preventDefault(); E.togglePlay(); }
    if (e.keyCode === 82) { E.toggleRec(); }
  });

  // ---- sliders -------------------------------------------------------------

  // Drag sideways anywhere on the control; the value moves with the finger
  // rather than jumping to it, so a stray touch changes nothing. Double-tap
  // resets. `snap` is a value it clicks into when close (1x on SPEED).
  function makeSlider(id, start, snap, format, onChange) {
    var el = $(id);
    var track = el.querySelector('.track');
    var fill = el.querySelector('.fill');
    var thumb = el.querySelector('.thumb');
    var val = el.querySelector('.val');
    var raw = start;
    var touchId = null;
    var startX = 0;
    var startV = 0;
    var lastTap = 0;

    function apply() {
      var v = raw;
      if (snap !== null && Math.abs(v - snap) < 0.04) { v = snap; }
      fill.style.width = (v * 100).toFixed(2) + '%';
      thumb.style.left = (v * 100).toFixed(2) + '%';
      val.textContent = format(v);
      onChange(v);
    }

    function begin(x) {
      var now = Date.now();
      if (now - lastTap < 320) {
        raw = start; // double tap
        apply();
      }
      lastTap = now;
      startX = x;
      startV = raw;
    }

    function move(x) {
      raw = startV + (x - startX) / (track.offsetWidth || 1);
      if (raw < 0) { raw = 0; } else if (raw > 1) { raw = 1; }
      apply();
    }

    if (TOUCH) {
      el.addEventListener('touchstart', function (e) {
        var t = e.changedTouches[0];
        e.preventDefault();
        touchId = t.identifier;
        el.classList.add('down');
        begin(t.clientX);
      });
      // Each slider follows only the finger that started on it, so two can
      // be moved at once.
      el.addEventListener('touchmove', function (e) {
        var i;
        e.preventDefault();
        for (i = 0; i < e.changedTouches.length; i++) {
          if (e.changedTouches[i].identifier === touchId) { move(e.changedTouches[i].clientX); }
        }
      });
      el.addEventListener('touchend', function () { el.classList.remove('down'); });
      el.addEventListener('touchcancel', function () { el.classList.remove('down'); });
    }

    el.addEventListener('mousedown', function (e) {
      function drag(ev) { move(ev.clientX); }
      function drop() {
        el.classList.remove('down');
        document.removeEventListener('mousemove', drag);
        document.removeEventListener('mouseup', drop);
      }
      e.preventDefault();
      el.classList.add('down');
      begin(e.clientX);
      document.addEventListener('mousemove', drag);
      document.addEventListener('mouseup', drop);
    });

    apply();
  }

  function percent(v) {
    return Math.round(v * 100) + '%';
  }

  // SPEED is exponential so the middle of the track is 1x: 0.5x .. 1x .. 2x.
  makeSlider('sSpeed', 0.5, 0.5,
    function (v) { return Math.pow(2, 2 * v - 1).toFixed(2) + '×'; },
    function (v) { E.setSpeed(Math.pow(2, 2 * v - 1)); });
  // "Feedback" is the engine's FADE: how much of the old layer survives a pass.
  makeSlider('sFeedback', 0.85, null, percent, function (v) { E.setFade(v); });
  makeSlider('sAge', 0.35, null, percent, function (v) { E.setAge(v); });

  // ---- page behaviour ------------------------------------------------------

  // Not a document: no scrolling, rubber-banding or pinch zoom.
  // {passive:false} is required on iOS 11.3+ for preventDefault to work;
  // old browsers read the object as "capture", which is harmless here.
  document.addEventListener('touchmove', function (e) { e.preventDefault(); }, { passive: false });
  document.addEventListener('gesturestart', function (e) { e.preventDefault(); });

  // Locking the iPad or switching app stops the audio: drop to off, keep the loop.
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) { E.sleep(); }
  });

  window.addEventListener('resize', size);
  // iOS reports the old size for a moment after rotating.
  window.addEventListener('orientationchange', function () { setTimeout(size, 300); });

  // ---- frame ---------------------------------------------------------------

  var app = $('app');
  var statusEl = $('status');
  var timeEl = $('time');
  var pwText = $('pwText');
  var keyRec = $('rec');
  var keyPlay = $('play');
  var lastStatus = null;
  var lastTime = null;
  var lastPlay = null;
  var lastPower = null;

  function clock(s) {
    var t = Math.floor(s * 10) / 10;
    return (t < 10 ? '0' : '') + t.toFixed(1);
  }

  function status(st) {
    if (!st.powered) { return st.mic === 'missing' && !st.ready ? 'no audio in this browser' : 'off'; }
    if (!st.ready) { return 'allow the microphone'; }
    if (st.firstPass) { return 'recording'; }
    if (st.recording) { return 'overdub'; }
    if (!st.hasMic) { return (st.mic === 'refused' ? 'mic refused' : 'no mic') + ' · demo loop'; }
    if (st.empty) { return 'ready'; }
    return st.running ? 'loop' : 'stopped';
  }

  function frame() {
    var st = E.getState();
    var text, time, play;

    update(st);
    draw(st);

    text = status(st);
    if (text !== lastStatus) {
      lastStatus = text;
      statusEl.textContent = text;
    }
    time = st.loopSamples ? clock(st.seconds) + ' / ' + clock(st.loopSeconds) : clock(st.seconds);
    if (time !== lastTime) {
      lastTime = time;
      timeEl.textContent = time;
    }
    play = st.running ? 'stop' : 'play';
    if (play !== lastPlay) {
      lastPlay = play;
      keyPlay.textContent = play;
    }
    if (st.powered !== lastPower) {
      lastPower = st.powered;
      pwText.textContent = st.powered ? 'on' : 'off';
    }

    setClass(app, 'on', st.powered);
    setClass(app, 'recording', st.recording);
    setClass(keyRec, 'on', st.recording);
    setClass(keyPlay, 'on', st.running);
    setClass(keyRec, 'disabled', st.powered && st.ready && !st.hasMic);

    raf(frame);
  }

  var raf = window.requestAnimationFrame || window.webkitRequestAnimationFrame ||
    function (fn) { return setTimeout(fn, 16); };

  size();
  raf(frame);
}());
