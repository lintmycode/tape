/*
 * Loop: the ring face (index.html). Design B3, specs/loop-ui/README.md.
 * Same engine as the tape deck (js/engine.js).
 *
 * ES5 ONLY: must parse on iOS 12 Safari and Chrome 49. No libraries.
 *
 * Differs from the handoff prototype on purpose:
 *   - no createLoopUI() push API. The engine's getState() is read once per
 *     frame, as the other face does, so the two can never disagree;
 *   - the ring is a canvas, not 160 SVG lines: the audio runs on this same
 *     thread, and restyling 160 elements a frame is slow on an iPad mini 3.
 */
(function () {
  'use strict';

  var E = window.TapeEngine;
  var HOLD_MS = 700; // must match the .holding transition in scss/loop.scss

  // Design pixels, from specs/loop-ui/tokens.json.
  var BOX = 640;
  var C = BOX / 2;
  var RAYS = 160;
  var RAY_R = 184; // also the radius of the REC button: $ray-r in the SCSS
  var RAY_MIN = 6, RAY_MAX = 122;
  var UNPLAYED = 0.42;
  var UNUSED = 0.14;  // the part of the loop LENGTH leaves out
  var FIRST_SPAN = 8; // seconds one turn stands for during a first take

  function $(id) {
    return document.getElementById(id);
  }

  function setClass(el, name, on) {
    // classList.toggle(name, force) is unreliable on old WebKit.
    if (on) { el.classList.add(name); } else { el.classList.remove(name); }
  }

  var app = $('app');

  // ---- size ----------------------------------------------------------------

  var cv = $('ring');
  var g = cv.getContext('2d');
  var px = 1;        // canvas pixels per design pixel
  var stale = true;  // the ring must be recomputed and redrawn

  // One scale for everything, so the design keeps its proportions on any
  // screen; the bars then stretch to the edges. All CSS sizes are in rem.
  function fit() {
    var w = window.innerWidth;
    var h = window.innerHeight;
    var portrait = h > w;
    var k = portrait ? Math.min(w / 744, h / 1133) : Math.min(w / 1133, h / 744);
    document.documentElement.style.fontSize = (100 * k).toFixed(3) + 'px';
    setClass(app, 'portrait', portrait);
    cv.width = cv.height = Math.round(BOX * k * (window.devicePixelRatio || 1));
    px = cv.width / BOX;
    stale = true;
  }

  // ---- ring: what is on the tape -------------------------------------------
  //
  // Rays are numbered along the tape: ray n starts at n * span / RAYS samples
  // and is drawn at n / RAYS turns. In a loop n is 0..159. In a first take,
  // whose length is not known yet, one turn is a fixed 8 s and n just keeps
  // counting, so the head sweeps round like a radar and each lap replaces the
  // one before it. peaks[n % RAYS] therefore always holds the latest lap.

  var peaks = new Float32Array(RAYS); // loudest sample in each ray's slice
  var span = 0;      // samples of tape one full turn stands for; 0 = blank
  var at = 0;        // samples: where the line is drawn
  var used = 0;      // samples of the loop in use (LENGTH)
  var rev = -1;
  var dirty = 0;     // frames left to keep refreshing rays near the head
  var take = null;   // first take in progress: { span, ray }
  var morph = null;  // the first take closing into a loop, see startMorph()

  // Long slices are probed, not scanned (at most ~512 samples a ray), so
  // redoing the whole ring of a 30 s loop cannot hold up the audio.
  function computeRay(n, data, limit) {
    var a = Math.floor(n * span / RAYS);
    var b = Math.min(limit, Math.floor((n + 1) * span / RAYS));
    var step = Math.max(1, Math.ceil((b - a) / 512));
    var p = 0;
    var k, v;
    for (k = a; k < b; k += step) {
      v = data[k];
      if (v < 0) { v = -v; }
      if (v > p) { p = v; }
    }
    peaks[n % RAYS] = p > 1 ? 1 : p;
  }

  // Bring peaks[] up to date. Returns true if anything may have changed.
  function update(st) {
    var data = E.getTape();
    var sr = st.sampleRate;
    var changed = stale || st.rev !== rev;
    var now = st.loopSamples || (st.firstPass ? FIRST_SPAN * sr : 0);
    var count, n, limit, end;

    if (take && st.loopSamples) { startMorph(st.loopSamples); }
    if (!st.loopSamples) { morph = null; }
    if (now !== span || st.windowSamples !== used) { changed = true; }
    used = st.windowSamples;
    span = now;
    rev = st.rev;
    stale = false;
    at = st.head;
    // During a first take the line sits on the write head, where the ring is
    // growing: that is one latency behind the playhead.
    if (st.firstPass) { at = Math.max(0, at - st.latencyMs / 1000 * sr * st.tapeSpeed); }
    if (!span || !data) {
      take = null;
      return changed;
    }

    limit = st.loopSamples || Math.ceil(st.head);
    n = Math.floor(at / span * RAYS);
    take = st.firstPass ? { span: span, ray: n } : null;
    end = st.loopSamples ? Math.ceil(used / span * RAYS) : RAYS;
    if (changed) { // all of it; a first take: its last lap
      n = st.firstPass ? n : RAYS - 1;
      end = RAYS;
    }
    if (changed || st.recording || dirty > 0 || (st.decay > 0 && st.tapeSpeed > 0)) {
      // Normally only the rays the write head has just been over can have
      // changed. It trails the playhead by the latency; refresh generously
      // behind it.
      count = changed ? RAYS : Math.ceil((st.latencyMs / 1000 + 0.3) * sr * 2 / span * RAYS) + 2;
      for (count = Math.min(end, count); count > 0; count--) {
        if (n < 0) {
          if (!st.loopSamples) { break; }
          n += end; // went round the loop start
        }
        computeRay(n, data, limit);
        n--;
      }
      changed = true;
    }
    // The write head finishes the take a little after REC goes off.
    if (st.recording) { dirty = 40; } else if (dirty > 0) { dirty--; }
    return changed;
  }

  // A first take was drawn at 8 s a turn; the loop it became is drawn at its
  // own length a turn. Glide from one scale to the other instead of jumping:
  // a short take opens out to the full circle, a long one winds its laps back
  // into one. The rays of the take fade into those of the loop on the way.
  function startMorph(length) {
    var laps = length / take.span;
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) { return; }
    morph = {
      t0: Date.now(),
      // Longer when there are laps to unwind, or it is only a blur.
      ms: Math.min(600, 300 * Math.max(1, laps - 1)),
      laps: laps,
      ray: take.ray,
      peaks: new Float32Array(peaks)
    };
  }

  // ---- ring: drawing -------------------------------------------------------

  function spoke(turns, r0, r1) {
    var a = (turns - 0.25) * 2 * Math.PI; // from 12 o'clock, clockwise
    var x = Math.cos(a);
    var y = Math.sin(a);
    g.moveTo(C + r0 * x, C + r0 * y);
    g.lineTo(C + r1 * x, C + r1 * y);
  }

  // Rays from..to-1 as a single path: far cheaper than one stroke per ray.
  // `turn` is how many turns there are between one ray and the next.
  function rays(data, from, to, turn, alpha) {
    var n, amp;
    from = Math.max(0, from);
    if (to <= from || alpha <= 0) { return; }
    g.globalAlpha = alpha;
    g.beginPath();
    for (n = from; n < to; n++) {
      // Power curve: takes from the iPad's mic are quiet, and on a linear
      // scale the ring would look empty.
      amp = Math.pow(data[n % RAYS], 0.55);
      spoke(n * turn, RAY_R, RAY_R + RAY_MIN + amp * RAY_MAX);
    }
    g.stroke();
    g.globalAlpha = 1;
  }

  // The take up to ray n: this lap in full ink, what is left of the last
  // one ahead of the head dimmed, like tape not yet played.
  function takeRays(data, n, turn, alpha) {
    var lap = n - n % RAYS;
    rays(data, lap, n + 1, turn, alpha);
    rays(data, n + 1 - RAYS, lap, turn, alpha * UNPLAYED);
  }

  function draw(st, pos) {
    var line = pos / span; // in turns
    var live = Math.ceil(used / span * RAYS); // rays in use
    var played = Math.min(RAYS, Math.ceil(line * RAYS));
    var scale = 1;  // turns the whole loop takes up; 1 except while closing
    var first = 0;  // closing a long take: start of what one turn can show
    var k = 1;
    var t;

    g.setTransform(px, 0, 0, px, 0, 0);
    g.clearRect(0, 0, BOX, BOX);
    if (!span) { return; } // blank tape: no line either, there is no position
    g.strokeStyle = ink;
    g.lineWidth = 2;
    g.lineCap = 'round';

    if (morph) {
      k = (Date.now() - morph.t0) / morph.ms;
      if (k >= 1) {
        morph = null;
        k = 1;
      } else {
        k = 1 - Math.pow(1 - k, 3); // quick start, soft landing
        scale = morph.laps + (1 - morph.laps) * k;
        first = Math.max(0, 1 - 1 / scale);
        // The line left the end of the take, which is the start of the loop.
        line = (1 + line) * scale;
      }
    }

    if (st.firstPass) {
      takeRays(peaks, Math.floor(line * RAYS), 1 / RAYS, 1);
    } else {
      if (morph) { takeRays(morph.peaks, morph.ray, scale / morph.laps / RAYS, 1 - k); }
      t = Math.ceil(first * RAYS);
      rays(peaks, t, played, scale / RAYS, Math.min(1, k * 2));
      rays(peaks, Math.max(t, played), live, scale / RAYS, Math.min(1, k * 2) * UNPLAYED);
      rays(peaks, Math.max(t, live), RAYS, scale / RAYS, Math.min(1, k * 2) * UNUSED);
    }

    g.lineWidth = 2.5;
    g.lineCap = 'butt';
    g.beginPath();
    spoke(line, 140, 316);
    g.stroke();
  }

  // ---- buttons -------------------------------------------------------------

  // With the audio on, act when the finger lands, not on click: REC timing is
  // the instrument. With it off, leave it to the click, because iOS lets
  // sound start only from a finished tap. Keyboard and VoiceOver also arrive
  // as a click.
  function onPress(el, fn) {
    var handled = false;

    function press(e) {
      if (!E.getState().powered) { return; }
      e.preventDefault(); // on touch this also cancels the click
      handled = true;
      el.classList.add('down');
      fn();
    }
    function release() {
      el.classList.remove('down');
      // Only after the click that follows a mouse press.
      setTimeout(function () { handled = false; }, 0);
    }

    el.addEventListener('touchstart', press, { passive: false });
    el.addEventListener('touchend', release);
    el.addEventListener('touchcancel', release);
    el.addEventListener('mousedown', function (e) {
      if (e.button === 0) { press(e); }
    });
    el.addEventListener('mouseup', release);
    el.addEventListener('mouseleave', release);
    el.addEventListener('click', function () {
      if (!handled) { fn(); }
    });
  }

  // On a fresh page the first tap opens the microphone and the second records,
  // hence DOUBLE TAP TO REC. The second can land before the microphone is
  // there (iOS asks for permission on every load): then it is remembered and
  // frame() starts the take as soon as it can.
  var armed = false;

  function rec() {
    var st = E.getState();
    if (st.powered && st.mic === 'asking') {
      armed = true;
      return;
    }
    if (!st.powered) { E.power(); }
    E.toggleRec(); // does nothing until the microphone is there
  }

  function transport() {
    var st = E.getState();
    if (!st.powered) {
      if (!st.loopSamples) { return; } // nothing to play
      E.power();
    }
    E.togglePlay();
    E.rewind(); // if that was a STOP, the next start is from 0
  }

  onPress($('rec'), rec);
  onPress($('play'), transport);

  // CLEAR has to be held. The sweep is a CSS transition on .holding.
  var clearKey = $('clear');
  var clearTimer = null;

  function holdStart() {
    clearTimeout(clearTimer);
    clearKey.classList.add('holding');
    clearTimer = setTimeout(function () {
      clearKey.classList.remove('holding');
      armed = false;
      E.erase();
      if (navigator.vibrate) { navigator.vibrate(20); }
      say('Tape cleared');
    }, HOLD_MS);
  }

  function holdEnd() {
    clearKey.classList.remove('holding');
    clearTimeout(clearTimer);
  }

  // Not onPress: clearing starts no sound, so it needs no click when off.
  clearKey.addEventListener('touchstart', function (e) {
    e.preventDefault();
    holdStart();
  }, { passive: false });
  clearKey.addEventListener('touchend', holdEnd);
  clearKey.addEventListener('touchcancel', holdEnd);
  clearKey.addEventListener('mousedown', function (e) {
    e.preventDefault();
    if (e.button === 0) { holdStart(); }
  });
  clearKey.addEventListener('mouseup', holdEnd);
  clearKey.addEventListener('mouseleave', holdEnd);

  // Desktop convenience: space = play/stop, R = rec. A focused control keeps
  // its own keys.
  document.addEventListener('keydown', function (e) {
    var t = e.target;
    if (e.keyCode === 9) { document.body.classList.add('keys'); } // show focus
    if (e.metaKey || e.ctrlKey || e.repeat) { return; }
    if (e.keyCode === 32 && t.tagName !== 'BUTTON') { e.preventDefault(); transport(); }
    if (e.keyCode === 82) { rec(); }
  });

  // ---- faders --------------------------------------------------------------

  // v runs 0..1 from the bottom of the track to the top. On the track the
  // level jumps to the finger, as designed. A drag that starts on the name or
  // value moves it from where it is, or touching the label would mean 100 %.
  function makeFader(id, name, start, show, spoken, apply) {
    var el = $(id);
    var v = start;
    var touchId = null;
    var offset = 0;
    var track, fill, level, val;

    el.innerHTML = '<span class="name">' + name + '</span><span class="val"></span>' +
      '<span class="track"><i class="fill"></i><i class="level"></i></span>';
    track = el.querySelector('.track');
    fill = el.querySelector('.fill');
    level = el.querySelector('.level');
    val = el.querySelector('.val');
    el.setAttribute('role', 'slider');
    el.setAttribute('tabindex', '0');
    el.setAttribute('aria-label', name.charAt(0) + name.slice(1).toLowerCase());
    el.setAttribute('aria-orientation', 'vertical');
    el.setAttribute('aria-valuemin', '0');
    el.setAttribute('aria-valuemax', '100');

    function set(to) {
      v = Math.max(0, Math.min(1, to));
      v = apply(v);
      fill.style.height = level.style.bottom = (v * 100).toFixed(2) + '%';
      val.textContent = show(v);
      el.setAttribute('aria-valuenow', String(Math.round(v * 100)));
      el.setAttribute('aria-valuetext', spoken(v));
    }

    function at(y) {
      var box = track.getBoundingClientRect();
      return (box.bottom - y) / (box.height || 1);
    }
    function begin(y) {
      offset = at(y) > 1 ? v - at(y) : 0;
      set(at(y) + offset);
    }
    function move(y) {
      set(at(y) + offset);
    }

    el.addEventListener('touchstart', function (e) {
      e.preventDefault();
      if (touchId !== null) { return; } // a second finger on the same fader
      touchId = e.changedTouches[0].identifier;
      begin(e.changedTouches[0].clientY);
    }, { passive: false });
    // Follow only the finger that started here, so faders and buttons can be
    // used at the same time.
    el.addEventListener('touchmove', function (e) {
      var i;
      for (i = 0; i < e.changedTouches.length; i++) {
        if (e.changedTouches[i].identifier === touchId) { move(e.changedTouches[i].clientY); }
      }
    });
    function end(e) {
      var i;
      for (i = 0; i < e.changedTouches.length; i++) {
        if (e.changedTouches[i].identifier === touchId) { touchId = null; }
      }
    }
    el.addEventListener('touchend', end);
    el.addEventListener('touchcancel', end);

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

    el.addEventListener('keydown', function (e) {
      var d = { 38: 0.05, 39: 0.05, 37: -0.05, 40: -0.05 }[e.keyCode];
      if (d) { e.preventDefault(); set(v + d); }
    });

    set(start);
  }

  function percent(v) { return Math.round(v * 100) + '%'; }
  function percentSpoken(v) { return Math.round(v * 100) + ' percent'; }

  // A value the fader catches on when it comes close (2 % either way).
  function near(v, marks) {
    var i;
    for (i = 0; i < marks.length; i++) {
      if (Math.abs(v - marks[i]) < 0.02) { return marks[i]; }
    }
    return v;
  }

  // SPEED and MIX start in the middle. DECAY, LENGTH and
  // FILTER start where they do nothing: in the middle they would eat every
  // loop, halve it, or muffle it.

  // 0 to 2x, 1x in the middle.
  makeFader('speed', 'SPEED', 0.5,
    function (v) { return (v * 2).toFixed(2) + '×'; },
    function (v) { return (v * 2).toFixed(2) + ' times'; },
    function (v) { v = near(v, [0.5]); E.setSpeed(v * 2); return v; });
  // Old layers against the new one, while recording over a loop.
  makeFader('mix', 'MIX', 0.5, percent, percentSpoken,
    function (v) { v = near(v, [0.5]); E.setMix(v); return v; });
  // How much of its level the loop loses on every turn.
  makeFader('decay', 'DECAY', 0, percent, percentSpoken,
    function (v) { v = near(v, [0]); E.setDecay(v); return v; });
  // How much of the loop plays. Catches on the musical fractions.
  makeFader('length', 'LENGTH', 1, percent, percentSpoken,
    function (v) { v = near(v, [1, 0.75, 0.5, 0.25]); E.setLength(v); return v; });
  // Low-pass on what is heard, not on the tape. Shows the cutoff; OPEN is off.
  makeFader('filter', 'FILTER', 1,
    function (v) {
      var hz = E.filterHz(v);
      if (v === 1) { return 'OPEN'; }
      return hz < 995 ? String(Math.round(hz / 10) * 10) : (hz / 1000).toFixed(1) + 'k';
    },
    function (v) { return v === 1 ? 'Open' : Math.round(E.filterHz(v)) + ' hertz'; },
    function (v) { v = near(v, [1]); E.setFilter(v); return v; });

  // Behaves as tape, does not sound as tape. There was an AGE fader here; to
  // bring it back see "Parked: AGE" in specs/tape.md.
  E.setClean(true);

  // Keeps the room's noise off the tape. ?nogate to hear it without.
  E.setGate(!/[?&]nogate\b/.test(window.location.search));

  // ---- page behaviour ------------------------------------------------------

  // Not a document: no scrolling, rubber-banding or pinch zoom.
  // {passive:false} is required on iOS 11.3+ for preventDefault to work;
  // old browsers read the object as "capture", which is harmless here.
  document.addEventListener('touchmove', function (e) { e.preventDefault(); }, { passive: false });
  document.addEventListener('gesturestart', function (e) { e.preventDefault(); });

  // Audio taken away (lock, app switch, call): go to idle, keep the tape.
  function interrupted() {
    armed = false;
    E.sleep();
    E.rewind();
  }
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) { interrupted(); }
  });

  window.addEventListener('resize', fit);
  // iOS reports the old size for a moment after rotating.
  window.addEventListener('orientationchange', function () { setTimeout(fit, 300); });

  // Keep the screen on while the tape moves. Only where the browser has the
  // API: iOS 12 does not, there Auto-Lock has to be set by hand.
  var wantAwake = false;
  var lock = null;
  function stayAwake(on) {
    wantAwake = on;
    if (!navigator.wakeLock) { return; }
    if (on && !lock) {
      navigator.wakeLock.request('screen').then(function (l) {
        lock = l;
        l.addEventListener('release', function () { if (lock === l) { lock = null; } });
        if (!wantAwake) { l.release(); }
      }, function () {});
    } else if (!on && lock) {
      lock.release();
    }
  }

  // ---- frame ---------------------------------------------------------------

  // For screen readers. On screen the colour, the REC hint and PLAY/STOP say it.
  var NAMES = { idle: 'Stopped', rec: 'Recording', play: 'Playing' };
  var hintEl = $('hint');
  var nowEl = $('now');
  var lenEl = $('len');
  var recKey = $('rec');
  var playKey = $('play');
  var announceEl = $('announce');
  var lapsEl = $('laps');
  var laps = 0;
  var mode = null;
  var lastCtx = '';
  var ink = '';
  var shown = {};

  function say(text) {
    announceEl.textContent = text;
  }

  // Touch the DOM only when the text is different.
  function put(el, key, text) {
    if (shown[key] !== text) {
      shown[key] = text;
      el.textContent = text;
    }
  }

  function clock(s) {
    var t = Math.floor(s * 10 + 0.0001) / 10;
    return (t < 10 ? '0' : '') + t.toFixed(1);
  }

  // NEW LOOP / OVERDUB / TAP TO CLOSE are the design's. The others cover what
  // it leaves out: getting the microphone, and not having one.
  function hint(st) {
    if (st.recording) { return 'TAP TO CLOSE'; }
    if (st.powered && st.mic === 'asking') { return 'ALLOW MIC'; }
    if (st.mic === 'refused') { return 'MIC REFUSED'; }
    if (st.mic === 'missing') { return st.ready ? 'NO MIC' : 'NO AUDIO'; }
    if (!st.ready) { return 'DOUBLE TAP TO REC'; }
    return st.loopSamples ? 'OVERDUB' : 'NEW LOOP';
  }

  function frame() {
    var st = E.getState();
    var next, changed, n;

    // iOS: a call, Siri. Only on the change: the state also reads
    // 'interrupted' for a moment after the tap that resumes it.
    if (st.ctxState === 'interrupted' && lastCtx !== 'interrupted') {
      interrupted();
      st = E.getState();
    }
    lastCtx = st.ctxState;
    if (armed && st.mic !== 'asking') {
      armed = false;
      if (!st.recording) { E.toggleRec(); } // nothing happens if it was refused
      st = E.getState();
    }

    next = st.recording ? 'rec' : (st.running ? 'play' : 'idle');
    changed = update(st);
    if (next !== mode) {
      if (mode) {
        app.classList.remove(mode);
        // CLEAR while running: its own announcement already says it.
        if (!(next === 'idle' && st.empty)) { say(NAMES[next]); }
      }
      app.classList.add(next);
      mode = next;
      changed = true;
      ink = window.getComputedStyle(app).color; // colours live in the SCSS only
      stayAwake(mode !== 'idle');
      put(playKey.querySelector('span'), 'play', mode === 'idle' ? 'PLAY' : 'STOP');
      recKey.setAttribute('aria-label', mode === 'rec' ? 'Stop recording' : 'Record');
    }

    // Stopped reads 0 at once, even while the tape is still running down.
    put(nowEl, 'now', clock(mode === 'idle' ? 0 : st.seconds));
    put(lenEl, 'len', '/ ' + (st.firstPass ? '--.-' : clock(used / (st.sampleRate || 1))) + ' s');
    put(hintEl, 'hint', hint(st));
    // One dot per full lap of a first take.
    n = st.firstPass ? Math.floor(at / span) : 0;
    if (n !== laps) {
      laps = n;
      lapsEl.className = 'laps n' + n;
    }
    setClass(recKey, 'dead', st.mic === 'refused' || st.mic === 'missing');

    if (changed || morph || mode !== 'idle') { draw(st, mode === 'idle' ? 0 : at); }
    raf(frame);
  }

  var raf = window.requestAnimationFrame || window.webkitRequestAnimationFrame ||
    function (fn) { return setTimeout(fn, 16); };

  fit();
  raf(frame);
}());
