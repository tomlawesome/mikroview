/* Sign-in motion, round 5: the animated way in on every sign-in, and
   three new ways out to choose from.

   Round 4's page, carried forward. The journey itself is wizard round
   15's, ratified on #1386, and is not touched: round 2's
   way-in/journey.js is cut from round 15's an.js by its build-way-in.py,
   and this page loads round 2's copies. It plays from the door onto the
   fall, at the length Finish plays it (the owner's 6b). New in this
   round: three ways out that are their own (the iris, the shutters, the
   tiles), each about four seconds. Round 4's flight out is kept beside
   them, unchanged, as the owner's "it's an option". Everything else is
   the door's own small moves, a reload, and the buttons that play them. */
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
  /* The flight out: the journey, played backwards. Four seconds from the
     click to the dark; the door's box is lit about half a second later.
       the falter   the app dips like a tube; the bar's wordmark strikes
                    amber and leaves the bar as the box, growing
       the wipe     the line comes down from the top edge with the storm
                    behind it, picks the box up and stops at the middle;
                    what is left of the app below it browns out
       the storm    the line lets go of what it caught; the whole screen
                    is the rain at full swell, in every colour
       the draw     the line's two ends run back in to the box
       the return   the storm ebbs to the door's rain while the box
                    shrinks and rides up to its place on the door, amber
       out, and on  the box goes out like a tube; the page reloads in the
                    dark (as it does today); the box strikes on at the door
     The drawing follows the journey's (round 15's an.js) part for part;
     that file is not touched. */
  const OUT = { DIP: 130, FLY: 700, LINE_ON: 150, LINE_DOWN: 900, SWELL: 750, BROWN_ON: 700, BROWN: 550, HOLD_END: 900, LET_GO: 1600, DRAW_ON: 2700, DRAW: 500, BACK_ON: 2800, BACK: 1000, EBB_ON: 2850, EBB: 1000, DIE_ON: 3850, DIE: 150 };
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
  const KINDS = ['buzz', 'stutter', 'dropout', 'hold', 'buzz', 'stutter'];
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
  function flightOut(then) {
    const r = run, cl = FX.clamp, sm = FX.smooth, O = OUT;
    const cubic = p => p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2;
    const easeOut = p => 1 - Math.pow(1 - p, 3);
    const mixed = (a, b, q) => a.map((v, i) => Math.round(v + (b[i] - v) * q));
    const AMBER = rgb(FX.INKS.now);
    const bar = $('#barwm'), from = bar.getBoundingClientRect();
    const box = makeRide(); bar.style.visibility = 'hidden';
    const { cx, W: CW, H: CH } = FX.open();
    const s0 = from.width / box.wmW, c0 = { x: from.left + from.width / 2, y: from.top + from.height / 2 };
    const sD = wmW0 / box.wmW, doorY = parseFloat(stack.style.top) + boxH / 2;   // the door's box: its size and its middle (the door is not laid out while the app shows)
    const big = Math.min(1.5, (CW - 80) / box.w);   // the box at its largest: half as big again, or what a narrow screen has room for
    const topY = 10 + box.h * big / 2;
    let rect = box.put(c0.x, c0.y, s0);
    const ps = [], beads = []; let lineL = -20, lineR = CW + 20;
    let inkA = AMBER, inkB = AMBER, inkT = 0, home = false, flickerAt = 400, dipUntil = 0, dipNext = 0, calm = false;
    const wobble = (u, t, amp) => Math.sin(u * 6.3 + t * 0.0021) * amp + Math.sin(u * 13.1 - t * 0.0033) * amp * 0.5 + Math.sin(u * 2.2 + t * 0.0012) * amp * 0.7;
    box.letters.forEach((L, i) => schedule(L, FX.INKS.now, 'stutter', 0, i * 45 + FX.rnd(0, 30)));   // the sign strikes, letter by letter
    FX.loop((t, dt) => {
      if (r !== run) return false;
      /* --- the curves --- */
      const fly = cubic(cl(t / O.FLY, 0, 1)), down = cubic(cl((t - O.LINE_ON) / O.LINE_DOWN, 0, 1)), back = cubic(cl((t - O.BACK_ON) / O.BACK, 0, 1));
      const k = t < O.LINE_ON ? 0 : t < O.EBB_ON ? Math.pow(cl((t - O.LINE_ON) / O.SWELL, 0, 1), 1.2) : Math.pow(cl(1 - (t - O.EBB_ON) / O.EBB, 0, 1), 1.6);
      const hold = cl(1 - (t - O.HOLD_END) / (O.LET_GO - O.HOLD_END), 0, 1);   // how much of the rain the line still keeps
      const grow = t < O.DRAW_ON ? 1 : easeOut(cl(1 - (t - O.DRAW_ON) / O.DRAW, 0, 1));
      const die = cl((t - O.DIE_ON) / O.DIE, 0, 1), alive = die <= 0 ? 1 : die < 0.2 ? 1 : die < 0.35 ? 0.15 : die < 0.55 ? 0.8 : die < 0.7 ? 0.1 : die < 0.85 ? 0.5 : 0;
      const lift = Math.pow(Math.sin(Math.PI * cl((t - 600) / 2500, 0, 1)), 2) * 3;   // the speed of the flight, as streaks in the rain
      /* --- the box --- */
      const s = t < O.BACK_ON ? s0 + (big - s0) * fly : big + (sD - big) * back;
      let lineY = -16 + (CH / 2 + 16) * down;
      let by = Math.max(c0.y + (topY - c0.y) * fly, lineY);
      if (t >= O.BACK_ON) { by = CH / 2 + (doorY - CH / 2) * back; lineY = by; }
      rect = box.put(c0.x + (CW / 2 - c0.x) * fly, by, s);
      box.el.style.opacity = alive;
      /* the tube's ink: amber at the click, gliding through the rain's colours, amber again for the door */
      if (!home && t > 300 && t >= inkT) { inkA = inkB; inkB = rgb(FX.pick(FX.ALL)); inkT = t + FX.rnd(380, 720); }
      if (!home && t >= O.BACK_ON + 100) { home = true; inkA = mixed(inkA, inkB, sm(1 - cl((inkT - t) / 550, 0, 1))); inkB = AMBER; inkT = t + 550; }
      const ink = `rgb(${mixed(inkA, inkB, inkT ? sm(1 - cl((inkT - t) / 550, 0, 1)) : 0).join(',')})`;
      /* --- the rain --- */
      const want = t < O.LINE_ON ? 0 : 70 + Math.round(k * 2300), spd = 1 + k * 5.5 + lift * 0.8, len = 13 + k * 62 + lift * 14, wid = 2.5 + k * 1.4, al = 0.42 + k * 0.4;
      const wide = cl((k - 0.15) / 0.5, 0, 1);
      while (ps.length < want) { const p = FX.stroke(FX.rnd(-40, CW + 40), FX.rnd(-CH * 0.3, -10)); if (Math.random() < wide) p.ink = FX.pick(FX.ALL); p.vx = FX.rnd(-14, 14); ps.push(p); }
      const hw = rect.hw + 4; lineL = (rect.cx - hw) * (1 - grow) - 20 * grow; lineR = (rect.cx + hw) + (CW + 20 - rect.cx - hw) * grow;
      for (let i = ps.length - 1; i >= 0; i--) {
        const p = ps[i]; p.y += p.vy * spd * dt; p.x += p.vx * dt;
        if (!p.below && grow > 0 && p.y >= lineY && p.x >= lineL && p.x <= lineR) {
          if (Math.random() < hold) { if (beads.length < 420) beads.push({ x: p.x, ink: p.ink, born: t, go: Math.max(t, O.HOLD_END) + FX.rnd(40, 700) }); ps.splice(i, 1); continue; }
          p.below = true;
        }
        if (p.y - len > CH + 10) { if (ps.length <= want) { p.y = FX.rnd(-CH * 0.3, -10); p.x = FX.rnd(-40, CW + 40); p.below = false; } else ps.splice(i, 1); }
      }
      /* the line lets go: each bead it held drops off as rain */
      for (let i = beads.length - 1; i >= 0; i--) { const d = beads[i]; if (t < d.go) continue; const p = FX.stroke(d.x, lineY + 2, d.ink); p.below = true; p.a = 0.65; p.vx = FX.rnd(-14, 14); ps.push(p); beads.splice(i, 1); }
      /* --- paint --- */
      cx.globalCompositeOperation = 'source-over'; cx.clearRect(0, 0, CW, CH); cx.fillStyle = '#06080e';
      /* the falter: the whole app dips like a tube at the click */
      if (t < O.DIP) { cx.globalAlpha = t < 40 ? 0.55 : t < 80 ? 0.08 : 0.4; cx.fillRect(0, 0, CW, CH); }
      /* the dark behind the line, and the brown-out of what is left below it */
      if (t >= O.LINE_ON) { cx.globalAlpha = 1; cx.fillRect(0, 0, CW, Math.max(0, lineY)); }
      const bu = (t - O.BROWN_ON) / O.BROWN, below = bu <= 0 ? 0 : bu >= 1 ? 1 : (0.25 + 0.75 * bu) * (bu > 0.15 && bu < 0.25 ? 0.3 : bu > 0.5 && bu < 0.58 ? 0.5 : 1);
      if (below > 0) { cx.globalAlpha = below; cx.fillRect(0, Math.max(0, lineY), CW, CH); }
      cx.globalCompositeOperation = 'lighter';
      for (const p of ps) FX.drawStroke(p, len * (0.7 + p.a * 0.6), wid, al * (0.55 + p.a * 0.7) * (die > 0 ? 1 - die : 1), k > 0.35 && k < 0.85);
      /* the hum: now and then the tube dips for a few frames */
      if (t > dipNext) { dipUntil = t + FX.rnd(25, 70); dipNext = dipUntil + FX.rnd(250, 900) * (k > 0.1 ? 1 : 3); }
      const hum = (t < dipUntil ? 0.45 : 1) * (0.96 + Math.random() * 0.04) * alive;
      const amp = (0.6 + k * 3.2) * sm(t / 300);
      cx.globalCompositeOperation = 'source-over'; cx.strokeStyle = ink; cx.lineJoin = 'round'; cx.lineCap = 'round';
      const drawBox = (a, lw, inf) => {
        cx.globalAlpha = a; cx.lineWidth = lw; cx.beginPath(); const L = rect.cx - rect.hw - inf, R = rect.cx + rect.hw + inf, Tp = rect.cy - rect.hh - inf, B = rect.cy + rect.hh + inf; const n = 14;
        for (let i = 0; i <= n; i++) { const u = i / n; const px = L + (R - L) * u; const py = Tp + wobble(u, t, amp); i ? cx.lineTo(px, py) : cx.moveTo(px, py); }
        for (let i = 1; i <= n; i++) { const u = i / n; cx.lineTo(R + wobble(u + 1, t, amp), Tp + (B - Tp) * u); }
        for (let i = 1; i <= n; i++) { const u = i / n; cx.lineTo(R - (R - L) * u, B + wobble(u + 2, t, amp)); }
        for (let i = 1; i <= n; i++) { const u = i / n; cx.lineTo(L + wobble(u + 3, t, amp), B - (B - Tp) * u); }
        cx.closePath(); cx.stroke();
      };
      const boxA = sm(t / 220) * hum;
      if (boxA > 0) { drawBox(boxA * 0.35, 6 + k * 6, 4 * s / big); drawBox(boxA, 1.5 + k * 0.8, 4 * s / big); }
      if (t >= O.LINE_ON && grow > 0 && lineY > -30) {
        const wet = cl(beads.length / 120, 0, 1); const u = (t - O.LINE_ON) / 340;
        const lineA = (u < 0.15 ? 1 : u < 0.25 ? 0.2 : u < 0.4 ? 1 : u < 0.5 ? 0.4 : 1) * hum;   // the line strikes as it comes in
        const seg = (x0, x1, lw, a) => { if (x1 <= x0) return; cx.globalAlpha = a * lineA; cx.lineWidth = lw; cx.beginPath(); for (let x = x0; x <= x1; x += 24) { const py = lineY + wobble(x / CW * 3, t, amp * 0.5); x === x0 ? cx.moveTo(x, py) : cx.lineTo(x, py); } cx.lineTo(x1, lineY + wobble(x1 / CW * 3, t, amp * 0.5)); cx.stroke(); };
        const apart = Math.abs(rect.cy - lineY) > rect.hh + 4;   // the box is not on the line yet: the line is whole
        const gapL = apart ? lineR : rect.cx - rect.hw - 4, gapR = apart ? lineR : rect.cx + rect.hw + 4;
        cx.strokeStyle = ink;
        seg(lineL, gapL, 5 + wet * 8, 0.18 + wet * 0.25); seg(gapR, lineR, 5 + wet * 8, 0.18 + wet * 0.25);
        seg(lineL, gapL, 1.6, 0.95); seg(gapR, lineR, 1.6, 0.95);
        /* the current runs back in: a bright head at each end while the line draws in */
        if (grow < 1) { cx.globalCompositeOperation = 'lighter'; for (const hx of [lineL, lineR]) { const g = cx.createRadialGradient(hx, lineY, 0, hx, lineY, 22); g.addColorStop(0, '#fff7e6'); g.addColorStop(0.35, ink); g.addColorStop(1, 'rgba(0,0,0,0)'); cx.fillStyle = g; cx.globalAlpha = 0.95 * alive; cx.beginPath(); cx.arc(hx, lineY, 22, 0, 6.29); cx.fill(); } cx.globalCompositeOperation = 'source-over'; }
        /* what the line holds: each drop a bead on it */
        cx.globalCompositeOperation = 'lighter';
        for (const d of beads) { if (d.x < lineL || d.x > lineR) continue; const age = cl((t - d.born) / 600, 0, 1); cx.globalAlpha = (0.95 - 0.55 * age) * lineA; cx.fillStyle = d.ink; const rr = 1.6 + age * 1.6; cx.beginPath(); cx.ellipse(d.x, lineY - 1 + wobble(d.x / CW * 3, t, amp * 0.5), rr * 1.6, rr, 0, 0, 6.29); cx.fill(); }
      }
      /* --- the letters --- */
      if (t < O.BACK_ON + 200 && t >= flickerAt) {
        flickerAt = t + FX.rnd(110, 300); const i = (Math.random() * box.letters.length) | 0; const L = box.letters[i];
        if (!L._seq) { const inkL = FX.pick(k > 0.3 ? FX.ALL : FX.FALL), kind = FX.pick(KINDS); schedule(L, inkL, kind, t); const N2 = box.letters[i + 1]; if (N2 && !N2._seq && Math.random() < 0.3) schedule(N2, inkL, kind, t, FX.rnd(10, 40)); }
      }
      runLetters(box.letters, t);
      if (!calm && back >= 0.6) { calm = true; box.letters.forEach(L => { L._seq = null; plain(L); }); }
      return t < O.DIE_ON + O.DIE;
    }, () => { box.el.remove(); if (r === run) body.add('dark'); FX.close(); if (r === run) then(); });
  }
  /* ---- round 5: three ways out of their own ----
     The owner on round 4's flight out: "it's alright, it's an option,
     but you copied the intro instead of creating somwthing unique...".
     These three share nothing with the journey: no rain, no line, no
     riding box. Each lasts 4.0 s from the click to the dark, is one loop
     on the canvas, and ends on the sign (the door's box) lit alone at
     the door's place before it goes out for the reload.
       the iris      a twelve-blade lens stops down on the app in three
                     clicks, holds on the sign, and shuts
       the shutters  six roller shutters drop over the app, the sign
                     comes on in front, the shutters' lights go out
       the tiles     the app turns over into small lit tiles from the
                     click outwards, then they turn off towards the sign */
  const EXIT = { DIE_ON: 3850, DIE: 150, END: 4000 };
  const GROUND = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim() || '#06080e';
  const TAU = Math.PI * 2;
  const outCubic = p => 1 - Math.pow(1 - p, 3), inCubic = p => p * p * p;
  const overshoot = p => 1 + 2.4 * Math.pow(p - 1, 3) + 1.4 * Math.pow(p - 1, 2);   // lands a little past, and springs back
  const tubeOff = u => u < 0.2 ? 1 : u < 0.35 ? 0.15 : u < 0.55 ? 0.8 : u < 0.7 ? 0.1 : u < 0.85 ? 0.5 : 0;
  const tubeOn = u => u < 0 ? 0 : u < 0.18 ? 0.85 * u / 0.18 : u < 0.26 ? 0.12 : u < 0.4 ? 1 : u < 0.52 ? 0.45 : 1;   // the door's box-strike
  const tint = (ink, a) => `rgba(${rgb(ink).join(',')},${a})`;
  /* what the three share: the canvas, and the sign waiting unlit at the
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

  /* the iris: MikroVIEW is a lens. Twelve blades, one of each ink. */
  function irisOut(then) {
    exitStage(then, S => {
      const { cx, CW, CH } = S, cl = FX.clamp, N = 12, inks = FX.ALL;
      const R0 = Math.hypot(Math.max(S.x, CW - S.x), Math.max(S.y, CH - S.y)) + 30;   // open: past the farthest corner
      const Rh = Math.hypot(S.hw, S.hh) + 24, far = R0 * 2.4;                           // the hold: just round the sign
      const r1 = Rh + (R0 - Rh) * 0.52, r2 = Rh + (R0 - Rh) * 0.2;
      const STOPS = [[0, 550, R0, r1], [750, 1250, r1, r2], [1450, 1950, r2, Rh]];
      const SIGN = 2000, SHUT = 3000, SHUT_MS = 450, PULL = 3450, PULL_MS = 380;
      return t => {
        let R = R0, click = 0;
        for (const [a, b, from, to] of STOPS) if (t >= a) { R = from + (to - from) * overshoot(cl((t - a) / (b - a), 0, 1)); if (t >= b - 60 && t < b + 240) click = 1 - (t - b + 60) / 300; }
        const shut = inCubic(cl((t - SHUT) / SHUT_MS, 0, 1)), pull = inCubic(cl((t - PULL) / PULL_MS, 0, 1));
        if (t >= SHUT) R = Rh * (1 - shut);
        if (t >= SIGN) S.strike(t);
        S.sign.el.style.clipPath = t >= SHUT ? `circle(${Math.max(0, R / S.scale - 2)}px at 50% 50%)` : '';   // the blades shut over the sign
        const th = -0.6 + 2.3 * (1 - R / R0) + t * 0.00034 + pull * 1.2, Rv = R / Math.cos(Math.PI / N), len = far * (1 - pull);
        const V = [], D = [];
        for (let i = 0; i < N; i++) { const a = th + i * TAU / N, d = a + Math.PI / N + Math.PI / 2; V.push([S.x + Math.cos(a) * Rv, S.y + Math.sin(a) * Rv]); D.push([Math.cos(d), Math.sin(d)]); }
        const hole = () => { cx.moveTo(V[0][0], V[0][1]); for (let i = 1; i < N; i++) cx.lineTo(V[i][0], V[i][1]); cx.closePath(); };
        /* the blades: dark outside the hole */
        cx.fillStyle = GROUND; cx.beginPath(); cx.rect(-10, -10, CW + 20, CH + 20); hole(); cx.fill('evenodd');
        /* what is left in the hole dims, so the sign comes on over dark */
        const dim = cl((t - 1250) / 700, 0, 1); if (dim > 0) { cx.globalAlpha = dim; cx.beginPath(); hole(); cx.fill(); cx.globalAlpha = 1; }
        cx.globalCompositeOperation = 'lighter';
        const live = 1 - cl((t - PULL - PULL_MS) / 120, 0, 1);
        /* each blade's face catches its edge's light */
        for (let i = 0; i < N && pull < 1; i++) {
          const j = (i + 1) % N, [vx, vy] = V[j], a = D[i], b = D[j];
          let nx = -b[1], ny = b[0]; if (nx * a[0] + ny * a[1] < 0) { nx = -nx; ny = -ny; }
          const g = cx.createLinearGradient(vx, vy, vx + nx * 190, vy + ny * 190);
          g.addColorStop(0, tint(inks[j], (0.3 + click * 0.25) * (1 - pull))); g.addColorStop(1, tint(inks[j], 0));
          cx.fillStyle = g; cx.beginPath(); cx.moveTo(vx, vy); cx.lineTo(vx + a[0] * len, vy + a[1] * len); cx.lineTo(vx + b[0] * len, vy + b[1] * len); cx.closePath(); cx.fill();
        }
        /* the blade edges: twelve tubes, round the hole and out past the screen */
        cx.lineCap = 'round';
        const edge = (lw, al, white) => { for (let i = 0; i < N; i++) { cx.strokeStyle = white ? '#fff' : inks[i]; cx.lineWidth = lw; cx.globalAlpha = al * live; cx.beginPath(); cx.moveTo(V[i][0], V[i][1]); cx.lineTo(V[i][0] + D[i][0] * len, V[i][1] + D[i][1] * len); cx.stroke(); } };
        if (R < R0 - 1 && len > 1) { edge(11 + click * 9, 0.16 + click * 0.2); edge(2.4, 0.95); edge(1, 0.25 + click * 0.6, true); }
        /* the last light: a point where the sign was */
        if (t >= SHUT + 250) {
          const a = cl((t - SHUT - 250) / 250, 0, 1) * (t < EXIT.DIE_ON ? 1 : tubeOff((t - EXIT.DIE_ON) / EXIT.DIE)), rr = 16 + 60 * pull * (1 - cl((t - PULL - PULL_MS) / 300, 0, 1) * 0.6);
          const g = cx.createRadialGradient(S.x, S.y, 0, S.x, S.y, rr); g.addColorStop(0, '#fff7e6'); g.addColorStop(0.3, FX.INKS.now); g.addColorStop(1, 'rgba(0,0,0,0)');
          cx.globalAlpha = a; cx.fillStyle = g; cx.beginPath(); cx.arc(S.x, S.y, rr, 0, TAU); cx.fill();
        }
      };
    });
  }

  /* the shutters: closing up for the night. One shutter to a group. */
  function shuttersOut(then) {
    exitStage(then, S => {
      const { cx, CW, CH } = S, cl = FX.clamp, I = FX.INKS;
      const n = CW >= 900 ? 6 : CW >= 560 ? 4 : 3, w = CW / n, SLAT = 16, FALL_MS = 440;
      const inks = [I.accept, I.drop, I.iot, I.srv, I.nat, I.guest];   // no two alike
      const sh = []; for (let k = 0; k < n; k++) { const i = k % 2 ? n - 1 - (k >> 1) : k >> 1; sh.push({ i, ink: inks[i], down: 60 + k * 150, off: 2300 + k * (850 / (n - 1)) }); }   // the outer ones first, both to fall and to go out
      const SIGN = 1400;
      return t => {
        if (t >= SIGN) S.strike(t);
        let shake = 0; for (const s of sh) { const b = t - s.down - FALL_MS; if (b >= 0 && b < 320) shake += 5 * Math.exp(-b / 80) * Math.cos(b / 26); }
        cx.save(); cx.translate(0, shake);
        for (const s of sh) {
          const p = (t - s.down) / FALL_MS; if (p <= 0) continue;
          const b = t - s.down - FALL_MS, y = p < 1 ? CH * p * p : b < 700 ? CH - 34 * Math.abs(Math.sin(b / 120 * Math.PI)) * Math.exp(-b / 130) : CH;
          const x0 = s.i * w, lightsOut = (t - s.off) / 300, light = lightsOut <= 0 ? 1 : tubeOff(lightsOut), ghost = lightsOut <= 0 ? 0 : 0.07 * (1 - cl((t - s.off - 300) / 500, 0, 1));
          cx.globalCompositeOperation = 'source-over'; cx.globalAlpha = 1; cx.fillStyle = GROUND; cx.fillRect(x0, -20, w, y + 20);
          const a = Math.max(light, ghost); if (a <= 0) continue;
          cx.globalCompositeOperation = 'lighter';
          const g = cx.createLinearGradient(0, y - CH, 0, y); g.addColorStop(0, tint(s.ink, 0.1)); g.addColorStop(1, tint(s.ink, 0.34));
          cx.globalAlpha = a; cx.fillStyle = g; cx.fillRect(x0 + 3, -20, w - 6, y + 20);
          /* the slats, and the light that runs up them when the shutter lands, then idles down */
          cx.strokeStyle = s.ink; cx.lineWidth = 1.6; cx.globalAlpha = 0.62 * a; cx.beginPath();
          for (let yy = y - SLAT; yy > -SLAT; yy -= SLAT) { cx.moveTo(x0 + 7, yy); cx.lineTo(x0 + w - 7, yy); } cx.stroke();
          const band = b < 0 ? null : b < 520 ? y - (b / 520) * (CH + 120) : ((t * 0.28 + s.i * 170) % (CH + 300)) - 150;
          if (band !== null) { cx.lineWidth = 3; for (let yy = y - SLAT; yy > -SLAT; yy -= SLAT) { const near = 1 - Math.abs(yy - band) / (b < 520 ? 110 : 70); if (near <= 0) continue; cx.globalAlpha = near * (b < 520 ? 0.95 : 0.5) * a; cx.beginPath(); cx.moveTo(x0 + 7, yy); cx.lineTo(x0 + w - 7, yy); cx.stroke(); } }
          /* the rails, and the bottom bar */
          cx.lineWidth = 1.6; cx.globalAlpha = 0.7 * a; cx.beginPath(); cx.moveTo(x0 + 3.5, -20); cx.lineTo(x0 + 3.5, y); cx.moveTo(x0 + w - 3.5, -20); cx.lineTo(x0 + w - 3.5, y); cx.stroke();
          cx.lineCap = 'butt'; cx.globalAlpha = 0.3 * a; cx.lineWidth = 16; cx.beginPath(); cx.moveTo(x0 + 3, y - 4); cx.lineTo(x0 + w - 3, y - 4); cx.stroke();
          cx.globalAlpha = a; cx.lineWidth = 5; cx.beginPath(); cx.moveTo(x0 + 3, y - 4); cx.lineTo(x0 + w - 3, y - 4); cx.stroke();
          cx.strokeStyle = '#fff'; cx.globalAlpha = 0.6 * a; cx.lineWidth = 1.4; cx.beginPath(); cx.moveTo(x0 + 6, y - 4); cx.lineTo(x0 + w - 6, y - 4); cx.stroke();
        }
        cx.restore();
      };
    });
  }

  /* the tiles: Mikro is small. The app turns over, a tile at a time. */
  function tilesOut(then) {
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
  const EXITS = { iris: irisOut, shutters: shuttersOut, tiles: tilesOut, flight: flightOut };
  let exitKind = 'iris';   // which way out Sign out plays; the buttons along the bottom choose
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
