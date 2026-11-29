/* Sign-in motion, round 3: the animated way in on every sign-in, and a
   new short way out.

   Round 2's page, carried forward. The journey itself is wizard round
   15's, ratified on #1386, and is not touched: round 2's
   way-in/journey.js is cut from round 15's an.js by its build-way-in.py,
   and this page loads round 2's copies. It plays from the door onto the
   fall, at the length Finish plays it (the owner's 6b). New in this
   round: the way out on sign-out, "the close". Everything else is the
   door's own small moves, a reload, and the buttons that play them. */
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
  let restH = 0, boxH = 0;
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
    $('#world').style.transform = ''; $('#wmbox').classList.remove('gone'); $('#barwm').style.opacity = '';
    menu(false); show('password', false);
    const door = $('#door'); door.classList.toggle('back', kind === 'back');
    door.style.display = 'none'; void door.offsetWidth; door.style.display = '';   // the entrance plays from its first frame
    lock(false);
  }
  /* ---- the way out: sign out ---- */
  /* The close. Two tube lines shut on the app, one from the top edge and
     one from the bottom, and meet at the height of the door's box. The
     one line they make draws in to its middle and goes out. The page
     reloads in the dark (as it does today), and the box strikes on where
     the line went out. k slows the whole thing, for looking at it. */
  const CLOSE = 280, DRAW = 200, OUT = 70;
  function close(k, then) {
    const r = run, ink = FX.INKS.now, cl = FX.clamp;
    const { cx, W, H: CH } = FX.open();
    const y = parseFloat(stack.style.top) + boxH / 2, mid = W / 2;   // the middle of the door's box (the door is not laid out while the app shows)
    const cubic = p => p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2;
    const line = (x0, x1, ly, a) => {
      cx.strokeStyle = ink; cx.lineCap = 'round';
      cx.globalAlpha = 0.22 * a; cx.lineWidth = 7; cx.beginPath(); cx.moveTo(x0, ly); cx.lineTo(x1, ly); cx.stroke();
      cx.globalAlpha = 0.95 * a; cx.lineWidth = 1.6; cx.beginPath(); cx.moveTo(x0, ly); cx.lineTo(x1, ly); cx.stroke();
    };
    const head = (hx, rad, a) => {
      const g = cx.createRadialGradient(hx, y, 0, hx, y, rad); g.addColorStop(0, '#fff7e6'); g.addColorStop(0.35, ink); g.addColorStop(1, 'rgba(0,0,0,0)');
      cx.fillStyle = g; cx.globalAlpha = a; cx.beginPath(); cx.arc(hx, y, rad, 0, 6.29); cx.fill();
    };
    FX.loop(now => {
      if (r !== run) return false;
      const t = now / k, c = cubic(cl(t / CLOSE, 0, 1)), d = cl((t - CLOSE) / DRAW, 0, 1), o = cl((t - CLOSE - DRAW) / OUT, 0, 1);
      const top = -16 + (y + 16) * c, bot = CH + 16 - (CH + 16 - y) * c;
      cx.globalCompositeOperation = 'source-over'; cx.clearRect(0, 0, W, CH);
      /* the dark behind each line */
      cx.globalAlpha = 1; cx.fillStyle = '#06080e'; cx.fillRect(0, 0, W, Math.max(0, top)); cx.fillRect(0, bot, W, Math.max(0, CH - bot));
      if (c < 1) { line(-20, W + 20, top, 1); line(-20, W + 20, bot, 1); return true; }
      /* met: the one line flickers like a tube as it takes both, and its ends run in */
      const u = (t - CLOSE) / 90, hum = u < 0.35 ? 1 : u < 0.6 ? 0.25 : 1, half = (mid + 20) * (1 - d * d);
      if (d < 1) { line(mid - half, mid + half, y, hum); cx.globalCompositeOperation = 'lighter'; head(mid - half, 22, 0.95); head(mid + half, 22, 0.95); return true; }
      /* the two ends meet: one bright point, and out */
      cx.globalCompositeOperation = 'lighter'; head(mid, 22 + 16 * (1 - o), 1 - o);
      return o < 1;
    }, () => { if (r === run) body.add('dark'); FX.close(); if (r === run) then(); });
  }
  function signOut(k = 1) {
    if (at !== 'app') return; at = 'busy'; lock(true); menu(false);
    const back = () => after(RELOAD * k, () => toDoor('back'));
    document.documentElement.style.setProperty('--slow', k);
    if (reduced) { body.add('leaving'); after(200, back); return; }
    close(k, back);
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
    out: k => { const go = () => { menu(true); after(700, () => signOut(k)); }; if (at === 'app') go(); else { toApp(); after(1200, go); } },
    slow: () => PLAY.out(5),
    reload: () => { if (at === 'app') reload(); else { toApp(); after(1200, reload); } },
  };
  $('#play').addEventListener('click', e => {
    e.stopPropagation();
    const b = e.target.closest('button'); if (!b || b.disabled) return;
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
  show('password', false); restH = stack.offsetHeight; boxH = $('#wmbox').offsetHeight; hang(); addEventListener('resize', hang);
})();
