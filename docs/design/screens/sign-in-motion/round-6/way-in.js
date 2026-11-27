/* Sign-in motion, round 6: the animated way in on every sign-in, and
   the tiles way out redrawn two ways.

   Round 5's page, carried forward. The journey itself is wizard round
   15's, ratified on #1386, and is not touched: round 2's
   way-in/journey.js is cut from round 15's an.js by its build-way-in.py,
   and this page loads round 2's copies. It plays from the door onto the
   fall, at the length Finish plays it (the owner's 6b). New in this
   round: the owner picked round 5's tiles, "but its not quite right..
   it doesn't quite fit with the identity of mikroview yet". So the
   tiles keep their beats and are drawn again in the app's own hand,
   two ways, with round 5's beside them. The iris, the shutters and
   the flight out were not picked and are not on this page (rounds 4 and
   5 still play them). Everything else is the door's own small moves, a
   reload, and the buttons that play them. */
(() => {
  const $ = s => document.querySelector(s);
  const { journey, strike } = window.JOURNEY;
  const reduced = WIZ.reduced;
  const H = () => innerHeight;
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; };
  const body = document.body.classList;

  const ANSWER = 260;   // how long this page's pretend server takes to answer
  const RELOAD = 250;   // how long this page's pretend reload shows only the dark ground
  const DATA = 600;     // how long after a reload this page's pretend first data takes

  let at = 'door';      // 'door', 'busy' (something is playing) or 'app'
  const len = 0.78;     // the journey's length: as ratified on Finish, about 5 s (owner, 6b)
  let run = 0;          // goes up on every reset, so a timer from before it does nothing
  const after = (ms, f) => { const r = run; setTimeout(() => { if (r === run) f(); }, ms); };
  const lock = on => document.querySelectorAll('.play button[data-play]').forEach(b => { b.disabled = on; });

  /* ---- the door's steps: AuthScreen's markup, AuthLogin's words ---- */
  const field = (name, type, hint) => { const l = el('label'); l.append(el('span', 'sr-only', name)); const i = el('input'); i.type = type; i.placeholder = hint; i.autocomplete = 'off'; i.spellcheck = false; l.append(i); return l; };
  const submit = text => { const b = el('button', 'submit-btn', text); b.type = 'submit'; return b; };
  const link = (text, to) => { const b = el('button', 'link-btn', text); b.type = 'button'; b.dataset.to = to; return b; };
  const factor = (name, hint, other, to) => [el('h1', '', 'Enter your code'), el('p', 'subtitle', 'Your password was right. Enter the current code from your authenticator app to finish signing in.'), field(name, 'text', hint), submit('Continue'), link(other, to)];
  const STEPS = {
    password: () => [field('Account', 'text', 'account'), field('Password', 'password', 'password'), submit('Enter')],
    code: () => factor('Code', '6-digit code', 'Use a recovery code instead', 'recovery'),
    recovery: () => factor('Recovery code', 'recovery code', 'Use your authenticator app instead', 'code'),
  };
  const form = $('#form'); const stack = $('#stack');
  let step = 'password';
  function show(name, fade) {
    step = name;
    const kids = STEPS[name]();
    if (fade) kids.forEach(k => k.classList.add('in'));
    form.classList.remove('out'); form.replaceChildren(...kids);
    if (fade) form.querySelector('input').focus({ preventScroll: true });
  }
  /* a step changes: what is under the box fades out, the new step fades in */
  function change(name) { form.classList.add('out'); after(reduced ? 0 : 120, () => show(name, true)); }

  /* the box never moves: the stack hangs from where the app centres the
     password step today, whatever step is showing */
  let restH = 0, boxH = 0, wmW0 = 0;
  const hang = () => { stack.style.top = Math.max(20, Math.round((H() - restH) / 2)) + 'px'; };

  function send() {
    const btn = form.querySelector('.submit-btn'); if (at !== 'door' || btn.disabled) return;
    const word = btn.textContent; btn.disabled = true;
    const slow = setTimeout(() => { btn.textContent = 'Please wait…'; }, 400);   // only a slow answer changes the pill's word
    after(ANSWER, () => {
      clearTimeout(slow);
      if (step !== 'password') { enter(); return; }
      const pw = form.querySelectorAll('input')[1];
      if (pw.value !== 'wrong') { change('code'); return; }
      btn.textContent = word; btn.disabled = false;
      if (!form.querySelector('.error')) { const p = el('p', 'error', 'Wrong account or password'); p.setAttribute('role', 'alert'); btn.before(p); }
      pw.focus({ preventScroll: true }); pw.select();
    });
  }
  form.addEventListener('submit', e => { e.preventDefault(); send(); });
  form.addEventListener('keydown', e => e.stopPropagation());   // round 15's Enter shortcuts are the wizard's, not the door's
  form.addEventListener('click', e => { const to = e.target.dataset && e.target.dataset.to; if (to && at === 'door') change(to); });

  /* ---- the way in: round 15's journey, from the door onto the fall ---- */
  const settle = () => { body.remove('ak', 'am'); document.querySelectorAll('.strike').forEach(e => e.classList.remove('strike')); };
  const columns = () => [...document.querySelectorAll('#cols .col')];
  function arrive() { body.add('wiz'); $('#page').setAttribute('aria-hidden', 'false'); MV.state.stage = 'done'; WIZ.phase = 'wiz'; MV.render(); WIZ.phase = 'in'; }
  function enter() {
    at = 'busy'; lock(true);
    const page = $('#page'), bar = $('#barwm'), r = run;
    const landed = () => { if (r !== run) return; at = 'app'; lock(false); };
    body.add('in');
    if (reduced) { WIZ.beat(300, () => { arrive(); page.classList.add('live'); WIZ.showFall(false); WIZ.fallLive(); landed(); }); return; }
    body.add('ak', 'am');
    const src = $('#wmbox'); const from = { wm: src.querySelector('.wm').getBoundingClientRect() }; src.classList.add('gone');
    const world = $('#world'); bar.style.opacity = '0'; const to = bar.getBoundingClientRect();
    WIZ.phase = 'in';
    journey({
      from, to, D: H() * 3.2, scale: len,
      slide: y => { world.style.transform = `translateY(${-y}px)`; },
      swap: () => { arrive(); WIZ.showFall(true); body.add('ak-strip'); },
      groups: [
        [4350, () => body.add('ak-bar')],
        [4450, () => { const cols = columns(); strike(cols, 90); cols.forEach(c => c.classList.remove('pre')); }],
        [4800, () => body.add('ak-fb')],
        [5300, () => { WIZ.fallLive(); settle(); }],
      ],
      landed: () => { bar.style.opacity = ''; page.classList.add('live'); },
      done: () => { settle(); if (WIZ.phase !== 'fall') WIZ.fallLive(); landed(); },
    });
  }

  /* ---- the door again ---- */
  /* kind 'cold': the door's ordinary entrance. 'back': after sign-out. */
  function toDoor(kind) {
    run++; at = 'door'; WIZ.phase = 'door';
    ['in', 'wiz', 'out', 'fall', 'ak', 'am', 'ak-bar', 'ak-strip', 'ak-fb', 'leaving', 'dark'].forEach(c => body.remove(c));
    $('#page').setAttribute('aria-hidden', 'true'); $('#page').classList.remove('live'); $('#fallframe').classList.remove('rising');
    $('#world').style.transform = ''; $('#wmbox').classList.remove('gone'); $('#barwm').style.opacity = ''; $('#barwm').style.visibility = '';
    menu(false); show('password', false);
    const door = $('#door'); door.classList.toggle('back', kind === 'back');
    door.style.display = 'none'; void door.offsetWidth; door.style.display = '';   // the entrance plays from its first frame
    lock(false);
  }
  /* ---- the way out: sign out ---- */
  const rgb = h => { h = h.replace('#', ''); if (h.length === 3) h = h.split('').map(c => c + c).join(''); return [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16)); };
  /* the tube letters, as the journey's */
  const lit = (L, ink) => { L.style.color = ink; L.style.textShadow = `0 0 5px ${ink}, 0 0 14px ${ink}`; };
  const unlit = L => { L.style.color = 'rgba(233, 238, 251, 0.12)'; L.style.textShadow = 'none'; };
  const plain = L => { L.style.color = ''; L.style.textShadow = ''; };
  const PATTERNS = {
    buzz: () => { const out = []; const n = 5 + ((Math.random() * 6) | 0); for (let i = 0; i < n; i++) out.push([FX.rnd(18, 42), i % 2 ? 'dark' : 'lit']); out.push([0, 'plain']); return out; },
    stutter: () => [[50, 'lit'], [35, 'dark'], [70, 'lit'], [30, 'dark'], [FX.rnd(200, 320), 'lit'], [0, 'plain']],
    dropout: () => [[FX.rnd(140, 320), 'dark'], [45, 'lit'], [25, 'dark'], [FX.rnd(120, 220), 'lit'], [0, 'plain']],
    hold: () => [[FX.rnd(160, 300), 'lit'], [0, 'plain']],
  };
  const schedule = (L, ink, kind, t, delay = 0) => { let at = t + delay; L._seq = PATTERNS[kind]().map(([ms, st]) => { const step = { at, st, ink }; at += ms; return step; }); };
  function runLetters(letters, t) {
    for (const L of letters) {
      if (!L._seq) continue;
      let step = null; while (L._seq.length && L._seq[0].at <= t) step = L._seq.shift();
      if (step) step.st === 'lit' ? lit(L, step.ink) : step.st === 'dark' ? unlit(L) : plain(L);
      if (!L._seq.length) L._seq = null;
    }
  }
  /* the riding box, as the journey's: the letters in the DOM above the rain, the border on the canvas */
  function makeRide(cls = '') {
    const e = el('div', 'ride' + cls); e.setAttribute('aria-hidden', 'true');
    const wm = el('span', 'wm'), em = el('em');
    'MIKRO'.split('').forEach(c => wm.append(el('span', 'l', c))); 'VIEW'.split('').forEach(c => em.append(el('span', 'l', c))); wm.append(em); e.append(wm);
    document.body.appendChild(e);
    const w = e.offsetWidth, h = e.offsetHeight, wmW = wm.offsetWidth;
    const put = (cx, cy, s) => { e.style.transform = `translate(${cx - w / 2}px, ${cy - h / 2}px) scale(${s})`; return { cx, cy, hw: w * s / 2, hh: h * s / 2 }; };
    return { el: e, w, h, wmW, letters: [...e.querySelectorAll('.l')], put };
  }
  /* ---- the ways out ----
     Each lasts 4.0 s from the click to the dark, is one loop on the
     canvas, and ends on the sign (the door's box) lit alone at the
     door's place before it goes out for the reload. */
  const EXIT = { DIE_ON: 3850, DIE: 150, END: 4000 };
  const GROUND = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim() || '#06080e';
  const TAU = Math.PI * 2;
  const outCubic = p => 1 - Math.pow(1 - p, 3), inCubic = p => p * p * p;
  const tubeOff = u => u < 0.2 ? 1 : u < 0.35 ? 0.15 : u < 0.55 ? 0.8 : u < 0.7 ? 0.1 : u < 0.85 ? 0.5 : 0;
  const tubeOn = u => u < 0 ? 0 : u < 0.18 ? 0.85 * u / 0.18 : u < 0.26 ? 0.12 : u < 0.4 ? 1 : u < 0.52 ? 0.45 : 1;   // the door's box-strike
  /* what they share: the canvas, and the sign waiting unlit at the
     door's place. make(S) returns the exit's own draw(t, dt). */
  function exitStage(then, make) {
    const r = run, sign = makeRide(' sign');
    const { cx, W: CW, H: CH } = FX.open();
    const scale = wmW0 / sign.wmW, at = sign.put(CW / 2, parseFloat(stack.style.top) + boxH / 2, scale);
    sign.el.style.opacity = 0; sign.letters.forEach(unlit);
    const S = { cx, CW, CH, x: at.cx, y: at.cy, hw: at.hw, hh: at.hh, scale, sign, onAt: Infinity,
      strike(t) { if (S.onAt < Infinity) return; S.onAt = t; sign.letters.forEach((L, i) => schedule(L, FX.INKS.now, 'stutter', t, 60 + i * 40 + FX.rnd(0, 30))); } };
    const draw = make(S);
    FX.loop((t, dt) => {
      if (r !== run) return false;
      cx.globalCompositeOperation = 'source-over'; cx.globalAlpha = 1; cx.shadowBlur = 0; cx.clearRect(0, 0, CW, CH);
      draw(t, dt);
      sign.el.style.opacity = tubeOn((t - S.onAt) / 420) * (t < EXIT.DIE_ON ? 1 : tubeOff((t - EXIT.DIE_ON) / EXIT.DIE));
      runLetters(sign.letters, t);
      return t < EXIT.END;
    }, () => { sign.el.remove(); if (r === run) body.add('dark'); FX.close(); if (r === run) then(); });
  }

  /* round 5's tiles, as drawn there: flat squares in slanted bands of all twelve inks, white flashes. Kept to compare. */
  function tiles5Out(then) {
    exitStage(then, S => {
      const { cx, CW, CH } = S, cl = FX.clamp, inks = FX.ALL;
      const sz = CW >= 900 ? 40 : 30, cols = Math.ceil(CW / sz), rows = Math.ceil(CH / sz), x00 = (CW - cols * sz) / 2;
      const ac = $('#acct').getBoundingClientRect(), ox = ac.left + ac.width / 2, oy = ac.bottom + 30;   // where Sign out was clicked
      const reach1 = Math.hypot(Math.max(ox, CW - ox), Math.max(oy, CH - oy)), reach2 = Math.hypot(Math.max(S.x, CW - S.x), Math.max(S.y, CH - S.y));
      const ON_MS = 1050, FLIP = 240, SIGN = 1450, OFF = 2150, OFF_MS = 1180, WAVE = 1500;
      const ts = [];
      for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
        const x = x00 + c * sz, y = r * sz, mx = x + sz / 2, my = y + sz / 2, d1 = Math.hypot(mx - ox, my - oy), d2 = Math.hypot(mx - S.x, my - S.y);
        const ink = Math.random() < 0.3 ? FX.pick(inks) : inks[(((c + r * 0.7) / 2.6) | 0) % inks.length];   // bands of colour on the slant, with strays
        ts.push({ x, y, d2, ink, on: 20 + d1 / reach1 * ON_MS + FX.rnd(0, 90), off: OFF + (1 - d2 / reach2) * OFF_MS + FX.rnd(0, 90), ph: FX.rnd(0, TAU) });
      }
      return t => {
        if (t >= SIGN) S.strike(t);
        for (const k of ts) {
          const pOn = cl((t - k.on) / FLIP, 0, 1); if (pOn <= 0) continue;
          const pOff = cl((t - k.off) / FLIP, 0, 1), grow = outCubic(pOn), ww = sz * grow;
          cx.globalAlpha = 1; cx.fillStyle = GROUND; cx.fillRect(k.x + (sz - ww) / 2 - 0.5, k.y - 0.5, ww + 1, sz + 1);
          if (pOff >= 1) continue;
          const fw = (sz - 3) * grow, fh = (sz - 3) * (1 - inCubic(pOff));
          const ring = Math.max(0, 1 - Math.abs(k.d2 - (t - WAVE) * 1.15) / 90) * (t > WAVE ? 1 : 0);   // one ring of light out from the sign as it comes on
          cx.fillStyle = k.ink; cx.globalAlpha = Math.min(1, 0.5 + 0.2 * Math.sin(t * 0.005 + k.ph) + ring * 0.45);
          cx.fillRect(k.x + (sz - fw) / 2, k.y + (sz - fh) / 2, fw, fh);
          const flash = Math.max(1 - pOn, pOff > 0 ? 1 - pOff : 0) * 0.75 + ring * 0.2;
          if (flash > 0.02) { cx.fillStyle = '#fff'; cx.globalAlpha = Math.min(1, flash); cx.fillRect(k.x + (sz - fw) / 2, k.y + (sz - fh) / 2, fw, fh); }
        }
      };
    });
  }
  /* ---- round 6: the tiles, in MikroView's own drawing ----
     The owner on round 5's tiles: "I quite like the tiles, but its not
     quite right.. it doesn't quite fit with the identity of mikroview
     yet". What was off: flat squares of all twelve inks at random, with
     white flashes, is anybody's mosaic. So the beats stay (the app turns
     over from the click, the sign strikes on, a ring runs out from it,
     the tiles turn off towards the sign) and the drawing changes:
       the lanes   every tile wears the lane ink of the fall's column it
                   covers, so the screen turns over into the app's own
                   columns of colour; red only where something was
                   refused, in small bursts as the fall shows them; amber
                   only for the sign and its ring (amber is "now")
       the light   no white: a tile flashes in its own ink, and the ring
                   is amber
     and each of the two draws the tile itself in a different one of the
     app's hands:
       lit    neon cells: a glowing outline on the dark, struck on and
              flickering out like the wordmark's tubes
       lane   solid blocks, as the strip under the top bar draws a lane
     (A third, small cards each carrying a lane line and the log's marks,
     was drawn and dropped: once turned over it was mostly dark.) */
  const TB = { ON_MS: 1050, FLIP: 240, SIGN: 1450, WAVE: 1500, OFF: 2150, OFF_MS: 1180 };
  const triple = c => c[0] === '#' ? rgb(c) : (c.match(/\d+(\.\d+)?/g) || [85, 98, 138]).slice(0, 3).map(Number);
  const paintOf = (c, a = 1) => `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${a})`;
  const blend = (a, b, p) => a.map((v, i) => v + (b[i] - v) * p);
  const WHITE = [255, 255, 255];
  /* the tiles, their lanes and their times: the same for both */
  function tileField(S) {
    const { CW, CH } = S, I = FX.INKS;
    const sz = CW >= 900 ? 40 : 30, cols = Math.ceil(CW / sz), rows = Math.ceil(CH / sz), x00 = (CW - cols * sz) / 2;
    /* the lanes: the fall's columns stretched to the edges of the screen, each in its lane ink (read off the strip under the top bar) */
    const heads = columns().map(c => c.getBoundingClientRect()).filter(r => r.width > 0).sort((a, b) => a.left - b.left);
    const ticks = [...document.querySelectorAll('#strip .ovtick')].map(e => getComputedStyle(e).backgroundColor).map(c => /^rgba\(.*,\s*0\)$|transparent/.test(c) ? [85, 98, 138] : triple(c));   // a lane with no ink (not watched) is the dim grey
    const spare = [I.lan, I.srv, I.iot, I.guest].map(triple);
    let bands = heads.map((r, i) => ({ to: i < heads.length - 1 ? (r.right + heads[i + 1].left) / 2 : CW, ink: ticks.length === heads.length ? ticks[i] : spare[i % 4] }));
    if (bands.length < 2 || CW < 700) { const n = Math.max(2, Math.round(CW / (sz * 3))); bands = Array.from({ length: n }, (_, i) => ({ to: CW * (i + 1) / n, ink: spare[i % 4] })); }   // no columns to follow (a phone, or another screen): even lanes
    const laneOf = mx => bands.find(b => mx < b.to) || bands[bands.length - 1];
    const red = triple(I.drop);
    const bursts = Array.from({ length: Math.max(3, Math.round(cols * rows / 110)) }, () => ({ c: FX.rnd(0, cols), r: FX.rnd(0, rows), R: FX.rnd(1.1, 2.2) }));   // where something was refused
    const ac = $('#acct').getBoundingClientRect(), ox = ac.left + ac.width / 2, oy = ac.bottom + 30;   // where Sign out was clicked
    const reach1 = Math.hypot(Math.max(ox, CW - ox), Math.max(oy, CH - oy)), reach2 = Math.hypot(Math.max(S.x, CW - S.x), Math.max(S.y, CH - S.y));
    const ts = [];
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
      const x = x00 + c * sz, y = r * sz, mx = x + sz / 2, my = y + sz / 2, d1 = Math.hypot(mx - ox, my - oy), d2 = Math.hypot(mx - S.x, my - S.y);
      const refused = bursts.some(b => Math.hypot(c + 0.5 - b.c, r + 0.5 - b.r) < b.R) && Math.random() < 0.8;
      ts.push({ x, y, mx, my, d2, refused, ink: refused ? red : laneOf(mx).ink, tone: Math.random(), ph: FX.rnd(0, TAU),
        on: 20 + d1 / reach1 * TB.ON_MS + FX.rnd(0, 90), off: TB.OFF + (1 - d2 / reach2) * TB.OFF_MS + FX.rnd(0, 90) });
    }
    return { sz, ts, red };
  }
  /* the beats, the same for both. face(k, wide, tall, age, pOff, ring, t)
     draws one tile: wide and tall are how far it has turned (0 to 1),
     age is ms since it turned on, ring is how much of the sign's ring is
     on it. offMs is how long a tile takes to go. */
  function tilesStage(then, offMs, make) {
    exitStage(then, S => {
      const F = tileField(S), { cx } = S, cl = FX.clamp, sz = F.sz;
      const face = make(S, F);
      return t => {
        if (t >= TB.SIGN) S.strike(t);
        cx.globalAlpha = 1; cx.fillStyle = GROUND;
        for (const k of F.ts) {   // first the dark each tile turns over to
          const pOn = cl((t - k.on) / TB.FLIP, 0, 1); if (pOn <= 0) continue;
          const ww = sz * outCubic(pOn); cx.fillRect(k.x + (sz - ww) / 2 - 0.5, k.y - 0.5, ww + 1, sz + 1);
        }
        for (const k of F.ts) {   // then what is lit on it
          const age = t - k.on; if (age <= 0) continue;
          const pOff = cl((t - k.off) / offMs, 0, 1); if (pOff >= 1) continue;
          const ring = t > TB.WAVE ? Math.max(0, 1 - Math.abs(k.d2 - (t - TB.WAVE) * 1.15) / 90) : 0;   // one ring of amber light out from the sign as it comes on
          face(k, outCubic(cl(age / TB.FLIP, 0, 1)), 1 - inCubic(pOff), age, pOff, ring, t);
        }
        cx.globalCompositeOperation = 'source-over'; cx.globalAlpha = 1;
      };
    });
  }
  /* a small picture drawn once and stamped many times (a glow is too dear to draw 600 times a frame) */
  function stamp(size, draw) {
    const d = Math.min(2, devicePixelRatio || 1), c = document.createElement('canvas'); c.width = c.height = Math.ceil(size * d);
    const g = c.getContext('2d'); g.setTransform(d, 0, 0, d, 0, 0); draw(g, d); return c;   // d goes to draw because a canvas shadow is not scaled with the drawing: a glow has to be scaled by hand
  }
  const rounded = (g, x, y, w, h, r) => { g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath(); };

  /* the lit tiles: neon cells. Each tile is a tube bent into a square. */
  function litOut(then) {
    tilesStage(then, 300, (S, F) => {
      const { cx } = S, sz = F.sz, G = 12, full = sz + 2 * G, amber = triple(FX.INKS.now);
      const made = new Map();
      const stamps = ink => {
        const key = ink.join(); if (made.has(key)) return made.get(key);
        const tube = stamp(full, (g, d) => {   // the outline, glowing, with a breath of its ink inside
          g.shadowColor = paintOf(ink); g.shadowBlur = 9 * d; g.lineWidth = 1.5; g.strokeStyle = paintOf(blend(ink, WHITE, 0.3));
          rounded(g, G + 4, G + 4, sz - 8, sz - 8, 3); g.stroke(); g.stroke();
          g.shadowBlur = 0; g.fillStyle = paintOf(ink, 0.1); g.fill();
        });
        const hot = stamp(full, (g, d) => {    // the same cell full of light
          g.shadowColor = paintOf(ink); g.shadowBlur = 11 * d; g.fillStyle = paintOf(blend(ink, WHITE, 0.25), 0.85);
          rounded(g, G + 4, G + 4, sz - 8, sz - 8, 3); g.fill();
        });
        const pair = { tube, hot }; made.set(key, pair); return pair;
      };
      const put = (img, k, wide, tall, a) => { if (a <= 0.01) return; const w = full * wide, h = full * tall; cx.globalAlpha = Math.min(1, a); cx.drawImage(img, k.mx - w / 2, k.my - h / 2, w, h); };
      const amb = stamps(amber);
      return (k, wide, tall, age, pOff, ring, t) => {
        cx.globalCompositeOperation = 'lighter';
        const st = stamps(k.ink), going = pOff > 0;
        const light = going ? tubeOff(pOff) : tubeOn(age / 420);                 // struck on, and out, like the wordmark's tubes
        const steady = 0.72 + 0.2 * k.tone + 0.08 * Math.sin(t * 0.004 + k.ph);
        put(st.tube, k, wide, 1, light * steady);
        put(st.hot, k, wide, 1, (going ? 0 : Math.max(0, 1 - age / 520) * 0.8 * light) + (k.tone > 0.86 && !going ? 0.22 : 0));   // full of light as it strikes; a few stay part lit
        if (going && pOff > 0.85) put(st.tube, k, wide, 1, 0.12);                 // an afterglow
        if (ring > 0.02) { cx.globalCompositeOperation = 'source-over'; put(amb.hot, k, wide, 1, ring * 0.8); }   // laid over, not added: amber added to blue would read white
      };
    });
  }

  /* the lane tiles: solid blocks, as the strip under the top bar draws a lane. */
  function laneOut(then) {
    tilesStage(then, TB.FLIP, (S, F) => {
      const { cx } = S, sz = F.sz, amber = paintOf(triple(FX.INKS.now));
      for (const k of F.ts) { k.fill = paintOf(k.ink); k.pale = paintOf(blend(k.ink, WHITE, 0.6)); k.depth = k.tone < 0.4 ? 0.95 : k.tone < 0.75 ? 0.72 : 0.5; }   // three depths of the one ink, so a lane is not a flat sheet
      return (k, wide, tall, age, pOff, ring, t) => {
        const w = (sz - 3) * wide, h = (sz - 3) * tall, x = k.mx - w / 2, y = k.my - h / 2;
        cx.fillStyle = k.fill; cx.globalAlpha = Math.min(1, k.depth + 0.06 * Math.sin(t * 0.004 + k.ph));
        rounded(cx, x, y, w, h, Math.min(2, w / 2, h / 2)); cx.fill();
        const flash = Math.max(1 - age / TB.FLIP, pOff > 0 ? 1 - pOff : 0) * 0.8;   // in its own ink, made pale: no white
        if (flash > 0.02) { cx.fillStyle = k.pale; cx.globalAlpha = Math.min(1, flash); cx.fill(); }
        if (ring > 0.02) { cx.fillStyle = amber; cx.globalAlpha = ring * 0.8; cx.fill(); }
      };
    });
  }

  const EXITS = { lit: litOut, lane: laneOut, tiles5: tiles5Out };
  let exitKind = 'lit';   // which way out Sign out plays; the buttons along the bottom choose
  function signOut() {
    if (at !== 'app') return; at = 'busy'; lock(true); menu(false);
    const back = () => after(RELOAD, () => toDoor('back'));
    if (reduced) { body.add('leaving'); after(200, back); return; }
    EXITS[exitKind](back);
  }
  /* a reload while signed in: no journey. Dark, the bar's wordmark, and
     the groups strike on when the first data is in. */
  function reload() {
    if (at !== 'app') return; at = 'busy'; lock(true); menu(false);
    WIZ.phase = 'in';   // round 15 redraws the column heads whenever its story moves on; not while they wait to strike
    const cols = columns();
    body.add('dark', 'ak', 'am'); body.remove('ak-bar', 'ak-strip', 'ak-fb', 'fall'); cols.forEach(c => c.classList.add('pre'));
    after(RELOAD, () => {
      body.remove('dark');
      after(DATA, () => {
        body.add('ak-bar', 'ak-strip');
        after(100, () => { strike(cols, 90); cols.forEach(c => c.classList.remove('pre')); });
        after(450, () => body.add('ak-fb'));
        after(950, () => { WIZ.fallLive(); settle(); at = 'app'; lock(false); });
      });
    });
  }
  /* straight to the app, no motion: only so a play button has somewhere to start */
  function toApp() {
    toDoor('cold'); body.add('in'); arrive(); $('#page').classList.add('live'); WIZ.showFall(false); WIZ.fallLive(); at = 'app';
  }

  /* ---- the account menu, standing in for the real one ---- */
  function menu(open) { $('#menu').hidden = !open; $('#acct').setAttribute('aria-expanded', String(open)); }
  $('#acct').addEventListener('click', e => { e.stopPropagation(); if (at === 'app') menu($('#menu').hidden); });
  $('#signout').addEventListener('click', () => signOut());
  document.addEventListener('click', () => menu(false));

  /* ---- the play buttons ---- */
  function type(input, text, then) {
    input.focus({ preventScroll: true }); let i = 0;
    const key = () => { input.value = text.slice(0, ++i); i < text.length ? after(45, key) : after(250, then); };
    after(45, key);
  }
  const PLAY = {
    start: () => toDoor('cold'),
    wrong: () => { toDoor('cold'); after(900, () => { const [a, p] = form.querySelectorAll('input'); type(a, 'alex', () => type(p, 'wrong', send)); }); },
    in: () => {
      toDoor('cold');
      after(900, () => { const [a, p] = form.querySelectorAll('input'); type(a, 'alex', () => type(p, 'correct horse', () => {
        send();
        after(ANSWER + 900, () => type(form.querySelector('input'), '418203', send));
      })); });
    },
    out: () => { const go = () => { menu(true); after(700, signOut); }; if (at === 'app') go(); else { toApp(); after(1200, go); } },
    reload: () => { if (at === 'app') reload(); else { toApp(); after(1200, reload); } },
  };
  $('#play').addEventListener('click', e => {
    e.stopPropagation();
    const b = e.target.closest('button'); if (!b || b.disabled) return;
    if (b.dataset.exit) { exitKind = b.dataset.exit; document.querySelectorAll('#play [data-exit]').forEach(x => x.setAttribute('aria-pressed', x === b)); }
    if (b.dataset.play) PLAY[b.dataset.play]();
  });

  /* ---- start ---- */
  WIZ.boot({ wayIn() {}, wayOut() {} });   // round 15's wizard is never shown; its engine only feeds the fall
  /* the fall is an app that has been running a while: a router, its
     push in place, and log lines arriving */
  (() => {
    const s = MV.state, st = MV.story, t = k => MV.hms(st.t0 - k);
    Object.assign(s, { name: st.router, addr: st.addr, pass: 'x', push: true, backup: false, q: 4, tagged: true, tunedAt: t(40), version: '7.24.4', standing: 'reviewed', lines: 48112, finished: true });
    s.evidence.push({ k: 'cert', h: 'Certificate fetched', t: t(300) }, { k: 'enrol', h: 'Enrol line', t: t(290) }, { k: 'push', h: 'First push', t: t(270) });
    MV.act('copy');   // starts the engine's clock and, a few seconds on, its log lines
    /* The engine keeps only its last 40 lines, enough for the wizard's
       first minute. An app that has been running has a full fall, so the
       list here keeps what a tall screen can show, and starts with made-up
       older lines of the engine's own kind, at the engine's own rate
       (about six lines every five seconds of its clock). */
    const KEEP = 1400, tail = [];
    tail.splice = function (from, n) { return from === 0 && n < this.length ? Array.prototype.splice.call(this, 0, Math.max(0, this.length - KEEP)) : Array.prototype.splice.apply(this, arguments); };
    const pick = a => a[Math.floor(Math.random() * a.length)];
    const srcs = ['203.0.113.7', '203.0.113.23', '203.0.113.99', '203.0.113.35', '198.51.100.13', '198.51.100.17', '198.51.100.135', '203.0.113.12'];
    for (let k = 900; k > 1; k -= 0.84) { const pre = pick(MV.logging()); tail.push({ t: MV.hms(MV.now() - k), pre, src: pick(srcs), action: pre === 'nat' || pre === 'est-rel' ? 'accept' : 'drop', text: pre }); }
    s.tail = tail;
  })();
  show('password', false); restH = stack.offsetHeight; boxH = $('#wmbox').offsetHeight; wmW0 = $('#wmbox .wm').offsetWidth; hang(); addEventListener('resize', hang);
})();
