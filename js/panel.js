/*
 * tape panel: draws the machine, turns touches into engine calls, and moves
 * the reels, needle, counter and lamps from the engine's state.
 *
 * ES5 ONLY: must parse on iOS 12 Safari and Chrome 49. No Pointer Events
 * (Safari 13+): touch events, with mouse as the desktop fallback.
 */
(function () {
  'use strict';

  var E = window.TapeEngine;
  var STAGE_W = 1000;
  var STAGE_H = 620;
  var ERASE_HOLD_MS = 1000;
  var TOUCH = 'ontouchstart' in window;

  function $(id) {
    return document.getElementById(id);
  }

  function setTransform(el, value) {
    el.style.webkitTransform = value;
    el.style.transform = value;
  }

  function setClass(el, name, on) {
    // classList.toggle(name, force) is unreliable on old WebKit.
    if (on) { el.classList.add(name); } else { el.classList.remove(name); }
  }

  // ---- fit the fixed-size panel to the window ------------------------------

  var stage = $('stage');

  function fit() {
    var s = Math.min(window.innerWidth / STAGE_W, window.innerHeight / STAGE_H);
    setTransform(stage, 'scale(' + s.toFixed(4) + ')');
  }

  fit();
  window.addEventListener('resize', fit);
  // iOS reports the old size for a moment after rotating.
  window.addEventListener('orientationchange', function () { setTimeout(fit, 300); });

  // ---- drawings, built once as inline SVG ----------------------------------

  function pt(cx, cy, r, deg) {
    var a = deg * Math.PI / 180;
    return (cx + r * Math.cos(a)).toFixed(1) + ' ' + (cy + r * Math.sin(a)).toFixed(1);
  }

  // A reel: dark well, tape pack, and a metal flange with three windows
  // (cut out with fill-rule evenodd) so the turning is visible.
  function reelSvg(pack) {
    var d = 'M2 100A98 98 0 1 0 198 100A98 98 0 1 0 2 100Z';
    var i, a, k;
    for (i = 0; i < 3; i++) {
      a = 30 + i * 120;
      d += 'M' + pt(100, 100, 44, a - 42) + 'L' + pt(100, 100, 88, a - 42) +
        'A88 88 0 0 1 ' + pt(100, 100, 88, a + 42) + 'L' + pt(100, 100, 44, a + 42) +
        'A44 44 0 0 0 ' + pt(100, 100, 44, a - 42) + 'Z';
    }
    k = '<svg viewBox="0 0 200 200" width="100%" height="100%">' +
      '<circle cx="100" cy="100" r="98" fill="#1c1712"/>' +
      '<circle cx="100" cy="100" r="' + pack + '" fill="#4a2e1b"/>' +
      '<circle cx="100" cy="100" r="' + (pack - 6) + '" fill="none" stroke="#5c3a22" stroke-width="2"/>' +
      '<path d="' + d + '" fill="#d8d3c8" fill-rule="evenodd" stroke="#7d786d" stroke-width="1.5"/>' +
      '<circle cx="100" cy="100" r="34" fill="#c4bfb3" stroke="#7d786d" stroke-width="1.5"/>';
    for (i = 0; i < 3; i++) {
      k += '<circle cx="' + pt(100, 100, 20, 90 + i * 120).replace(' ', '" cy="') + '" r="5" fill="#3a332b"/>';
    }
    return k + '<circle cx="100" cy="100" r="8" fill="#2a241e"/></svg>';
  }

  // Tape from each reel's pack, round a guide post, under the head cover.
  // The tangent points are computed so the tape really leaves the pack edge.
  function pathSvg() {
    var reels = [
      { cx: 200, cy: 158, r: 80 * 1.3, post: [338, 300], side: 1 },
      { cx: 800, cy: 158, r: 56 * 1.3, post: [662, 300], side: -1 }
    ];
    var s = '<svg viewBox="0 0 1000 330" width="1000" height="330">';
    var i, R, dx, dy, dist, th, al, tx, ty;
    for (i = 0; i < reels.length; i++) {
      R = reels[i];
      dx = R.post[0] - R.cx;
      dy = R.post[1] - R.cy;
      dist = Math.sqrt(dx * dx + dy * dy);
      th = Math.atan2(dy, dx);
      al = Math.acos(R.r / dist);
      tx = R.cx + R.r * Math.cos(th + R.side * al);
      ty = R.cy + R.r * Math.sin(th + R.side * al);
      s += '<line x1="' + tx.toFixed(1) + '" y1="' + ty.toFixed(1) + '" x2="' + R.post[0] + '" y2="' + (R.post[1] + 7) +
        '" stroke="#4a2e1b" stroke-width="3"/>' +
        '<circle cx="' + R.post[0] + '" cy="' + R.post[1] + '" r="9" fill="#cfcabf" stroke="#6f6a60" stroke-width="2"/>' +
        '<circle cx="' + R.post[0] + '" cy="' + R.post[1] + '" r="3" fill="#6f6a60"/>';
    }
    return s + '<line x1="338" y1="308" x2="662" y2="308" stroke="#4a2e1b" stroke-width="3"/></svg>';
  }

  // VU scale. Needle position is linear in dB from -40 to +3, pivot below
  // the window. vuAngle() below must use the same mapping.
  function scaleSvg() {
    var marks = [[-20, '20'], [-10, '10'], [-5, '5'], [0, '0'], [3, '3']];
    var s = '<svg viewBox="0 0 180 110" width="180" height="110">';
    var i, a;
    s += '<path d="M' + pt(90, 122, 86, vuAngle(-40) - 90) + 'A86 86 0 0 1 ' + pt(90, 122, 86, vuAngle(0) - 90) +
      '" fill="none" stroke="#2e2218" stroke-width="2"/>' +
      '<path d="M' + pt(90, 122, 86, vuAngle(0) - 90) + 'A86 86 0 0 1 ' + pt(90, 122, 86, vuAngle(3) - 90) +
      '" fill="none" stroke="#b5301f" stroke-width="5"/>';
    for (i = 0; i < marks.length; i++) {
      a = vuAngle(marks[i][0]) - 90;
      s += '<path d="M' + pt(90, 122, 80, a) + 'L' + pt(90, 122, 92, a) + '" stroke="' +
        (marks[i][0] >= 0 ? '#b5301f' : '#2e2218') + '" stroke-width="2"/>' +
        '<text x="' + pt(90, 122, 101, a).replace(' ', '" y="') + '" font-size="10" text-anchor="middle" fill="' +
        (marks[i][0] >= 0 ? '#b5301f' : '#2e2218') + '">' + marks[i][1] + '</text>';
    }
    return s + '<text x="90" y="88" font-size="15" font-weight="bold" text-anchor="middle" fill="#2e2218">VU</text></svg>';
  }

  // Tick ring round a knob, with a label at each end and one in the middle.
  function ticksSvg(labels) {
    var s = '<svg viewBox="0 0 150 150" width="150" height="150">';
    var i, a;
    for (i = 0; i <= 10; i++) {
      a = -225 + i * 27; // -135..135 degrees from the top
      s += '<path d="M' + pt(75, 75, 55, a) + 'L' + pt(75, 75, i % 5 === 0 ? 63 : 60, a) +
        '" stroke="#2e2218" stroke-width="' + (i % 5 === 0 ? 2.5 : 1.5) + '"/>';
    }
    s += '<text x="24" y="136" font-size="12" text-anchor="middle" fill="#2e2218">' + labels[0] + '</text>' +
      '<text x="75" y="8" font-size="12" text-anchor="middle" fill="#2e2218">' + labels[1] + '</text>' +
      '<text x="126" y="136" font-size="12" text-anchor="middle" fill="#2e2218">' + labels[2] + '</text>';
    return s + '</svg>';
  }

  function vuAngle(db) {
    var p = (db + 40) / 43;
    if (p < 0) { p = 0; } else if (p > 1.04) { p = 1.04; }
    return -45 + 90 * p;
  }

  $('reelL').innerHTML = reelSvg(80);
  $('reelR').innerHTML = reelSvg(56);
  $('path').innerHTML = pathSvg();
  $('scale').innerHTML = scaleSvg();

  // ---- keys ----------------------------------------------------------------

  // Keys act on touchstart, not click: REC timing is the instrument, and a
  // click arrives late. preventDefault stops the follow-up mouse events and
  // double-tap zoom.
  function onPress(el, down, up) {
    if (TOUCH) {
      el.addEventListener('touchstart', function (e) {
        e.preventDefault();
        el.classList.add('down');
        down();
      });
      el.addEventListener('touchend', function (e) {
        e.preventDefault();
        el.classList.remove('down');
        if (up) { up(); }
      });
      el.addEventListener('touchcancel', function () {
        el.classList.remove('down');
        if (up) { up(); }
      });
    }
    el.addEventListener('mousedown', function (e) {
      e.preventDefault();
      el.classList.add('down');
      down();
    });
    el.addEventListener('mouseup', function () {
      el.classList.remove('down');
      if (up) { up(); }
    });
    el.addEventListener('mouseleave', function () {
      if (el.classList.contains('down')) {
        el.classList.remove('down');
        if (up) { up(); }
      }
    });
  }

  // POWER is the one key on `click`: iOS only lets audio start from a
  // touchend/click, and this exact path was proven on the iPad by the spike.
  $('power').addEventListener('click', function () {
    if (E.getState().powered) { E.sleep(); } else { E.power(); }
  });

  onPress($('rec'), function () { E.toggleRec(); });
  onPress($('play'), function () { E.togglePlay(); });

  // ERASE must be held, so a stray touch cannot wipe the tape.
  var eraseTimer = null;
  var erasing = false;
  onPress($('erase'), function () {
    if (!E.getState().powered) { return; }
    erasing = true;
    eraseTimer = setTimeout(function () {
      erasing = false;
      E.erase();
    }, ERASE_HOLD_MS);
  }, function () {
    erasing = false;
    clearTimeout(eraseTimer);
  });

  // Desktop convenience: space = play/stop, R = rec.
  document.addEventListener('keydown', function (e) {
    if (e.keyCode === 32) { e.preventDefault(); E.togglePlay(); }
    if (e.keyCode === 82) { E.toggleRec(); }
  });

  // ---- knobs ---------------------------------------------------------------

  // Drag up/down to turn (200 px = full travel), double-tap to reset.
  // `snap` is a value the knob clicks into when close: the 1x detent on SPEED.
  function makeKnob(id, labels, start, snap, onChange) {
    var el = $(id);
    var cap = el.querySelector('.cap');
    var raw = start;      // where the finger has dragged it
    var touchId = null;
    var startY = 0;
    var startV = 0;
    var lastTap = 0;

    el.querySelector('.ticks').innerHTML = ticksSvg(labels);

    function apply() {
      var v = raw;
      if (snap !== null && Math.abs(v - snap) < 0.05) { v = snap; }
      setTransform(cap, 'rotate(' + (-135 + 270 * v).toFixed(1) + 'deg)');
      onChange(v);
    }

    function begin(y) {
      var now = Date.now();
      if (now - lastTap < 320) {
        raw = start; // double tap
        apply();
      }
      lastTap = now;
      startY = y;
      startV = raw;
    }

    function move(y) {
      raw = startV + (startY - y) / 200;
      if (raw < 0) { raw = 0; } else if (raw > 1) { raw = 1; }
      apply();
    }

    if (TOUCH) {
      el.addEventListener('touchstart', function (e) {
        var t = e.changedTouches[0];
        e.preventDefault();
        touchId = t.identifier;
        begin(t.clientY);
      });
      // Each knob follows only the finger that started on it, so two knobs
      // can be turned at once.
      el.addEventListener('touchmove', function (e) {
        var i;
        e.preventDefault();
        for (i = 0; i < e.changedTouches.length; i++) {
          if (e.changedTouches[i].identifier === touchId) { move(e.changedTouches[i].clientY); }
        }
      });
    }

    el.addEventListener('mousedown', function (e) {
      function drag(ev) { move(ev.clientY); }
      function drop() {
        document.removeEventListener('mousemove', drag);
        document.removeEventListener('mouseup', drop);
      }
      e.preventDefault();
      begin(e.clientY);
      document.addEventListener('mousemove', drag);
      document.addEventListener('mouseup', drop);
    });

    apply();
  }

  // SPEED is exponential so the middle of the knob is 1x: 0.5x .. 1x .. 2x.
  makeKnob('knobSpeed', ['½', '1', '2'], 0.5, 0.5, function (v) { E.setSpeed(Math.pow(2, 2 * v - 1)); });
  makeKnob('knobFade', ['0', '', '∞'], 0.85, null, function (v) { E.setFade(v); });
  makeKnob('knobAge', ['new', '', 'old'], 0.35, null, function (v) { E.setAge(v); });

  // ---- page behaviour ------------------------------------------------------

  // The panel is not a document: no scrolling, rubber-banding or pinch zoom.
  // {passive:false} is required on iOS 11.3+ for preventDefault to work;
  // old browsers read the object as "capture", which is harmless here.
  document.addEventListener('touchmove', function (e) { e.preventDefault(); }, { passive: false });
  document.addEventListener('gesturestart', function (e) { e.preventDefault(); });

  // Locking the iPad or switching app stops the audio. Rather than pretend,
  // drop to powered-off: one tap on POWER brings it back, tape intact.
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) { E.sleep(); }
  });

  // ---- animation -----------------------------------------------------------

  var reelL = $('reelL');
  var reelR = $('reelR');
  var needle = $('needle');
  var digits = $('counter').getElementsByTagName('span');
  var msg = $('msg');
  var lampPower = $('lampPower');
  var lampRec = $('lampRec');
  var keyRec = $('rec');
  var keyPlay = $('play');
  var keyErase = $('erase');

  var angleL = 0;
  var angleR = 0;
  var vu = 0;          // meter level, falls back slowly like a real VU
  var needleAt = -45;
  var lastT = 0;
  var lastMsg = null;
  var lastCount = -1;

  function message(st) {
    if (!st.powered) { return st.mic === 'missing' && !st.ready ? 'no audio in this browser' : 'press power'; }
    if (!st.ready) { return 'allow the microphone'; }
    if (erasing) { return 'hold to erase'; }
    if (st.firstPass) { return 'recording · rec again to loop'; }
    if (st.recording) { return 'overdub'; }
    if (!st.hasMic) { return st.mic === 'refused' ? 'mic refused · demo tape' : 'no mic · demo tape'; }
    if (st.empty) { return 'press rec and play'; }
    if (!st.running) { return 'stopped'; }
    return 'loop ' + st.loopSeconds.toFixed(1) + ' s';
  }

  function frame(t) {
    var st = E.getState();
    var dt = lastT ? Math.min((t - lastT) / 1000, 0.1) : 0;
    var level, db, target, count, text, blink;
    lastT = t;

    // Reels: half a turn per second at 1x. Both turn the same way, as on a
    // real deck (supply and take-up).
    angleL = (angleL - st.tapeSpeed * dt * 180) % 360;
    angleR = (angleR - st.tapeSpeed * dt * 250) % 360; // smaller pack turns faster
    setTransform(reelL, 'rotate(' + angleL.toFixed(1) + 'deg)');
    setTransform(reelR, 'rotate(' + angleR.toFixed(1) + 'deg)');

    // VU: input while recording, output otherwise.
    level = st.recording ? st.inPeak : st.outPeak;
    vu = Math.max(level, vu * 0.88);
    db = 20 * Math.log(Math.max(vu, 0.0001)) / Math.LN10;
    target = st.powered ? vuAngle(db + 6) : -45; // +6: typical mic levels sit mid-scale
    needleAt += (target - needleAt) * 0.25;       // needle inertia
    setTransform(needle, 'rotate(' + needleAt.toFixed(1) + 'deg)');

    // Counter: tenths of a second along the tape.
    count = Math.floor(st.seconds * 10) % 1000;
    if (count !== lastCount) {
      lastCount = count;
      digits[0].textContent = Math.floor(count / 100);
      digits[1].textContent = Math.floor(count / 10) % 10;
      digits[2].textContent = count % 10;
    }

    // First take: lamp blinks (the loop is still open). Overdub: steady.
    blink = st.firstPass ? (Math.floor(t / 250) % 2 === 0) : true;
    setClass(lampRec, 'on', st.recording && blink);
    setClass(lampPower, 'on', st.powered);
    setClass(stage, 'on', st.powered);
    setClass(keyRec, 'on', st.recording);
    setClass(keyPlay, 'on', st.running);
    setClass(keyRec, 'disabled', st.powered && st.ready && !st.hasMic);
    setClass(keyErase, 'on', erasing);

    text = message(st);
    if (text !== lastMsg) {
      lastMsg = text;
      msg.textContent = text;
    }

    raf(frame);
  }

  var raf = window.requestAnimationFrame || window.webkitRequestAnimationFrame ||
    function (fn) { return setTimeout(function () { fn(Date.now()); }, 16); };

  raf(frame);
}());
