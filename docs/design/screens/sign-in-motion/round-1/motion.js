/* Sign-in motion, round 1 (#1573). One script for the three directions;
   <body data-dir> picks which. It plays six scenes two ways: "today"
   replays what the running app does now, from the frame-by-frame record
   on #1573, and "proposed" plays this round's motion. The looks are all
   in motion.css; this file only says when a class goes on or comes off,
   and does the two things CSS cannot: moving an element from where it
   was to where it now is (flip), and flying the wordmark (AQ). */
(() => {
  const $ = s => document.querySelector(s)
  const body = document.body
  const dir = body.dataset.dir
  const page = $('#page'), door = $('#door'), form = $('#form'), box = $('#wmbox'), ride = $('#ride')
  const veil = $('#veil'), white = $('#white'), menu = $('#menu'), acct = $('#acct'), barwm = $('#barwm')
  const chips = [...document.querySelectorAll('#chips .att')]
  const q = new URLSearchParams(location.search)
  const st = {
    mode: q.get('mode') === 'today' ? 'today' : 'proposed',
    slow: q.has('slow'),
    k: Number(q.get('k')) || 1,
    rm: q.has('rm') || matchMedia('(prefers-reduced-motion: reduce)').matches,
    scene: q.get('scene') || 'cold',
    step: 'password', busy: false, run: 0,
  }
  const today = () => st.mode === 'today'
  /* reduced motion plays every direction as its plainest form */
  const how = () => (st.rm ? 'ao' : dir)

  /* The prototype's stand-ins for the server: how long sign-in takes to
     answer, how long the shell then takes to have something to show, and
     how long a page load shows nothing. The quick set is what the running
     app measured (#1573); "slow server" is a bad day. */
  const server = () => ({ answer: st.slow ? 1600 : 250, ready: st.slow ? 2600 : 830, load: 750, reload: 300 })
  /* the numbers this round proposes, beside the three in motion.css */
  const CAP = 1500      // the door never holds longer than this for the shell
  const RELABEL = 400   // "Please wait…" only for a wait longer than this
  const BREATHE = 500   // the box starts to breathe when the hold passes this
  const EASE_MOVE = 'cubic-bezier(0.35, 0, 0.2, 1)', EASE_OUT = 'cubic-bezier(0.2, 0, 0, 1)'

  /* ---- timing: every wait is multiplied by the slow-motion factor, and a
     wait belonging to a scene that has been replaced never comes back ---- */
  class Stale extends Error {}
  const sleep = ms => { const mine = st.run; return new Promise((ok, no) => setTimeout(() => (mine === st.run ? ok() : no(new Stale())), ms * st.k)) }
  const play = fn => { st.run++; window.__end = false; return fn().then(() => { window.__end = true }, e => { if (!(e instanceof Stale)) throw e }) }
  const mark = () => { window.__mark = performance.now() }
  /* set a scene up without playing the way there */
  const snap = fn => { body.classList.add('snap'); fn(); void body.offsetWidth; body.classList.remove('snap') }

  /* ---- the app behind the door: the fall, with a made-up five minutes ---- */
  const T0 = 14 * 3600 + 2 * 60 + 50
  const hms = s => { s = Math.round(s); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60; return `${h}:${String(m).padStart(2, '0')}:${String(x).padStart(2, '0')}` }
  window.MV = {
    story: { boundaries: [
      { id: 'wan-in', name: 'ether1 · input', sub: 'internet → the router', logs: ['in-ssh'], sug: 1, lane: 'lan' },
      { id: 'fwd', name: 'bridge → ether1', sub: 'LAN to the internet', logs: ['est-rel'], sug: 0, lane: 'srv' },
      { id: 'nat', name: 'ether1 → bridge', sub: 'port-forward 443 → .10', logs: ['nat'], sug: 2, lane: 'iot' },
      { id: 'guest', name: 'bridge-guest → bridge', sub: 'guest wifi → LAN', logs: [], sug: 3, lane: 'guest' },
      { id: 'wg', name: 'wg0 · input', sub: 'VPN peers → the router', logs: ['wg-in'], sug: 4, lane: '5' },
      { id: 'icmp', name: 'any · icmp', sub: 'pings, both ways', logs: ['icmp'], sug: null, lane: 'lan' },
    ] },
    esc: s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;'),
    now: () => T0, hms, watched: b => b.logs.length > 0,
  }
  /* a seeded generator, so every load and every screenshot shows the same marks */
  let seed = 1573
  const rnd = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
  const pres = ['in-ssh', 'in-ssh', 'in-ssh', 'est-rel', 'est-rel', 'est-rel', 'est-rel', 'est-rel', 'nat', 'nat', 'wg-in', 'icmp']
  const tail = Array.from({ length: 170 }, () => {
    const pre = pres[Math.floor(rnd() * pres.length)]
    return { t: hms(T0 - rnd() * 290), pre, src: `203.0.113.${1 + Math.floor(rnd() * 250)}`, action: pre === 'in-ssh' && rnd() < 0.85 ? 'drop' : 'accept' }
  })
  let barAt = null, wmScale = 15 / 34
  function paint() {
    const cols = MV.story.boundaries.map(b => [b, MV.watched(b) ? 'watched' : 'dark'])
    $('#strip').innerHTML = FALL.strip(cols)
    const c = $('#cols'); c.style.gridTemplateColumns = `repeat(${cols.length}, 1fr)`
    c.innerHTML = cols.map(([b, s]) => FALL.header(b, s)).join('')
    c.querySelectorAll('.col').forEach(e => e.classList.add('g', 'data'))
    const fb = $('#fb'), axis = $('#axis')
    fb.innerHTML = FALL.body(cols, { tail }, fb.clientWidth || 1200, fb.clientHeight || 600, { nowCaption: false, now: true })
    const y0 = fb.getBoundingClientRect().top - axis.getBoundingClientRect().top + 64
    let a = `<span class="now-t" style="top:${y0 - 30}px;line-height:1.2">NOW<br>${hms(T0)}</span>`
    for (let k = 1; y0 + k * 66 < axis.clientHeight - 10; k++) a += `<span style="top:${y0 + k * 66 - 8}px">${hms(T0 - k * 30).slice(0, 5)}</span>`
    axis.innerHTML = a
    /* where the bar's wordmark stands, for AQ's flight */
    const r = barwm.getBoundingClientRect(); barAt = { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width }
  }

  /* ---- the door's steps: AuthScreen.svelte's markup and AuthLogin's words ---- */
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e }
  const field = (name, type, hint, value) => { const l = el('label'); l.append(el('span', 'sr-only', name)); const i = el('input'); i.type = type; i.placeholder = hint; i.value = value; i.autocomplete = 'off'; i.spellcheck = false; l.append(i); return l }
  const submit = text => { const b = el('button', 'submit-btn', text); b.type = 'submit'; return b }
  const link = text => { const b = el('button', 'link-btn', text); b.type = 'button'; return b }
  const factor = (name, hint, value, other) => [
    el('h1', '', 'Enter your code'),
    el('p', 'subtitle', 'Your password was right. Enter the current code from your authenticator app to finish signing in.'),
    field(name, 'text', hint, value), submit('Continue'), link(other),
  ]
  const STEPS = {
    password: v => [field('Account', 'text', 'account', v ? 'alex' : ''), field('Password', 'password', 'password', v ? 'correct horse' : ''), submit('Enter')],
    code: v => factor('Code', '6-digit code', v ? '418203' : '', 'Use a recovery code instead'),
    recovery: () => factor('Recovery code', 'recovery code', '', 'Use your authenticator app instead'),
  }
  function setStep(step, filled, cls) {
    const kids = STEPS[step](filled); if (cls) kids.forEach(k => k.classList.add(cls))
    form.classList.remove('out'); form.replaceChildren(...kids); st.step = step
  }
  /* the rain starts again from nothing, as it does when its screen is new */
  const rain = () => [...door.querySelectorAll('.fullfall i')].flatMap(i => i.getAnimations())
  /* slow motion slows the rain too, so a slowed scene is true to life */
  const pace = () => rain().forEach(a => { a.playbackRate = 1 / st.k })
  const restartRain = () => { const f = door.querySelector('.fullfall'); f.replaceWith(f.cloneNode(true)); pace() }
  /* ...or stands in full flow, for a door that has been open a while */
  const fullFlow = () => rain().forEach(a => { a.currentTime = 30000; a.playbackRate = 1 / st.k })

  /* FLIP (first, last, invert, play): note where things stand, change the
     page, then ease each thing from where it was to where it now is. New
     arrivals ride with the box, so nothing crosses anything on the way. */
  function flip(change) {
    const things = () => [box, ...form.children]
    const was = new Map(things().map(e => [e, e.getBoundingClientRect().top]))
    change()
    if (today() || st.rm) return
    const lead = was.get(box) - box.getBoundingClientRect().top
    for (const e of things()) {
      const dy = was.has(e) ? was.get(e) - e.getBoundingClientRect().top : lead
      if (Math.abs(dy) >= 0.5) e.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], { duration: 420 * st.k, easing: EASE_MOVE })
    }
  }
  /* the button's words change and its pill eases to the new width */
  function relabel(btn, text) {
    if (btn.textContent === text) return
    const w0 = btn.getBoundingClientRect().width; btn.textContent = text
    if (today() || st.rm) return
    btn.animate([{ width: w0 + 'px' }, { width: btn.getBoundingClientRect().width + 'px' }], { duration: 220 * st.k, easing: EASE_OUT })
  }

  /* ---- what happens when the door's button is pressed ---- */
  async function press() {
    mark()
    const btn = form.querySelector('.submit-btn'), label = btn.textContent, s = server()
    const pw = form.querySelector('input[type=password]')
    const refused = st.step === 'password' && (!pw.value || pw.value === 'wrong')
    st.busy = true
    if (today()) {
      await sleep(80); btn.disabled = true; btn.textContent = 'Please wait…'; await sleep(s.answer - 80)
    } else {
      /* dims at once; says "Please wait…" only if the wait is worth saying */
      btn.disabled = true
      if (s.answer > RELABEL) { await sleep(RELABEL); relabel(btn, 'Please wait…'); await sleep(s.answer - RELABEL) } else await sleep(s.answer)
    }
    st.busy = false
    if (refused) return refuse(btn, label)
    if (st.step === 'password') return toCode()
    return toApp()
  }
  function refuse(btn, label) {
    flip(() => {
      form.querySelector('.error')?.remove()
      const e = el('p', 'error in', 'Invalid username or password'); e.setAttribute('role', 'alert')
      btn.before(e); btn.disabled = false; relabel(btn, label)
    })
  }
  async function toCode() {
    if (today()) {
      /* one whole screen is swapped for another: a frame of nothing, then
         the entrances play again and the rain starts over */
      door.className = 'door void'; await sleep(35)
      snap(() => { setStep('code', false); restartRain() }); door.className = 'door enter-all'
      return
    }
    /* fade through: the old step out, the new step in; the box glides */
    form.classList.add('out'); await sleep(120)
    flip(() => setStep('code', false, 'in'))
  }
  async function instead() {
    mark()
    const to = st.step === 'code' ? 'recovery' : 'code'
    if (today()) return setStep(to, false)
    const old = [form.querySelector('label'), form.querySelector('.link-btn')]
    old.forEach(e => e.classList.add('out1')); await sleep(120)
    const fresh = STEPS[to](false); st.step = to
    for (const [o, n] of [[old[0], fresh[2]], [old[1], fresh[4]]]) { n.classList.add('in1'); o.replaceWith(n) }
  }
  async function toApp() {
    const s = server()
    if (today()) {
      /* a cut to the shell, which has only its bar, a banner and one line
         of words until its data is in; then everything pops */
      snap(() => { door.className = 'door off'; page.className = 'page loading banner'; chips.forEach(c => c.classList.add('unlit')) })
      await sleep(300); page.classList.remove('banner')
      await sleep(s.ready - 300); page.classList.remove('loading')
      for (const c of chips) { await sleep(70); c.classList.remove('unlit') }
      return
    }
    /* what is under the box lets go at once; the box and the rain hold
       until the shell has something to show, or the cap */
    door.classList.add('letgo')
    const began = performance.now()
    const late = s.ready > CAP, hold = Math.max(Math.min(s.ready, CAP), 320)
    if (hold > BREATHE) { await sleep(BREATHE); door.classList.add('hold'); await sleep(hold - BREATHE) } else await sleep(hold)
    await leaveDoor(late)
    if (late) { await sleep(Math.max(0, s.ready - (performance.now() - began) / st.k)); page.classList.remove('loading') }
  }
  /* the door goes and the app arrives: the part the directions differ in */
  async function leaveDoor(late) {
    const pageCls = 'page' + (late ? ' loading' : '')
    if (how() === 'ao') {
      /* AO: one fade, over an app that is already whole */
      snap(() => { page.className = pageCls })
      door.classList.add('gone'); await sleep(st.rm ? 220 : 300)
    } else if (how() === 'ap') {
      /* AP: the door fades, the box opening a little, and the app comes
         up behind it in groups */
      snap(() => { page.className = pageCls; body.classList.add('pre') })
      door.classList.add('gone', 'ap'); await sleep(80)
      body.classList.remove('pre'); await sleep(640)
    } else {
      /* AQ: the box leaves the door and flies to the bar, its border
         going out on the way. The bar comes up at once; the strip and
         what is under it wait until the wordmark has all but landed, so
         nothing rises under its path */
      const b = box.getBoundingClientRect(), glow = getComputedStyle(box).boxShadow
      snap(() => {
        page.className = pageCls; body.classList.add('pre', 'landing'); barwm.classList.add('away')
        ride.hidden = false; ride.className = 'ride still'; ride.style.boxShadow = glow
        ride.style.transform = `translate(${b.left}px, ${b.top}px)`
      })
      door.classList.add('gone', 'aq')
      ride.className = 'ride bare'; ride.style.boxShadow = ''
      ride.style.transform = `translate(${barAt.x - b.width / 2}px, ${barAt.y - b.height / 2}px) scale(${wmScale})`
      await sleep(120); body.classList.remove('pre'); await sleep(400)
      snap(() => { barwm.classList.remove('away'); ride.hidden = true })
      await sleep(260); body.classList.remove('landing')
    }
    snap(() => { door.className = 'door off' })
  }
  /* the door arrives on a page that has just loaded */
  function arrive(way) {
    const cls = today() ? 'enter-all' : st.rm ? 'enter-fade' : way === 'ap' ? 'enter-box' : way === 'aq' ? 'enter-fields' : 'enter-all'
    snap(() => { white.classList.remove('on'); setStep('password', false); door.className = 'door'; restartRain() })
    door.classList.add(cls)
  }
  async function signOut() {
    mark(); menu.hidden = true; acct.setAttribute('aria-expanded', 'false')
    const s = server(), way = how()
    if (today()) {
      /* the page reloads: a cut to an empty dark screen, and the door's
         own return holds everything invisible for its first 0.35 s */
      await sleep(130)
      snap(() => { page.className = 'page off'; setStep('password', false); door.className = 'door'; restartRain() })
      door.classList.add('enter-reverse')
      return
    }
    if (way === 'ao') {
      /* AO: the app dims to the dark ground */
      veil.classList.add('on'); await sleep(220)
    } else if (way === 'ap') {
      /* AP: the app's groups leave, last in first out */
      body.classList.add('leaving'); await sleep(380)
    } else {
      /* AQ: the app goes dark all at once and the bar's wordmark flies
         back over it to where the door's box stands, its border coming
         on as it lands */
      snap(() => { setStep('password', false); door.className = 'door measure' })
      const b = box.getBoundingClientRect()
      snap(() => {
        barwm.classList.add('away'); ride.hidden = false; ride.className = 'ride still bare'
        ride.style.transform = `translate(${barAt.x - b.width / 2}px, ${barAt.y - b.height / 2}px) scale(${wmScale})`
      })
      body.classList.add('leaving'); ride.className = 'ride boxing'
      ride.style.transform = `translate(${b.left}px, ${b.top}px)`
      await sleep(560)
    }
    /* the page reloads here. The dark ground holds through it -- and in
       AQ the box, which is part of the page's first paint */
    snap(() => {
      page.className = 'page off'; body.classList.remove('leaving'); veil.classList.remove('on')
      setStep('password', false); door.className = way === 'aq' ? 'door boxonly' : 'door off'
      ride.hidden = true; barwm.classList.remove('away')
    })
    await sleep(s.reload)
    arrive(way)
  }
  async function cold() {
    const s = server(), way = how()
    snap(() => {
      clear()
      if (today()) white.classList.add('on')
      else if (way === 'aq') { setStep('password', false); door.className = 'door boxonly' }
    })
    mark()
    /* today: white until the app's styles arrive, then dark, then the door */
    if (today()) { await sleep(600); snap(() => white.classList.remove('on')); await sleep(s.load - 600) } else await sleep(s.load)
    arrive(way)
  }

  /* ---- the scenes: set the stage, rest a moment, then do the thing ---- */
  function clear() {
    st.busy = false
    body.classList.remove('pre', 'leaving', 'landing')
    door.className = 'door off'; page.className = 'page off'
    ride.hidden = true; ride.className = 'ride'; ride.style.transform = ''; ride.style.boxShadow = ''
    veil.classList.remove('on'); white.classList.remove('on'); menu.hidden = true; barwm.classList.remove('away')
    chips.forEach(c => c.classList.remove('unlit'))
    for (const e of [box, ride]) e.getAnimations().forEach(a => a.cancel())
  }
  /* the capture script skips the rest; a person needs it to see the start */
  const REST = q.has('norest') ? 40 : 700
  const atDoor = (step, filled) => { snap(() => { clear(); setStep(step, filled); door.className = 'door' }); fullFlow() }
  const atApp = () => snap(() => { clear(); page.className = 'page' })
  const SCENES = {
    cold,
    wrong: async () => { atDoor('password', true); form.querySelector('input[type=password]').value = 'wrong'; await sleep(REST); await press() },
    code: async () => { atDoor('password', true); await sleep(REST); await press() },
    recovery: async () => { atDoor('code', false); await sleep(REST); await instead() },
    app: async () => { atDoor('code', true); await sleep(REST); await press() },
    out: async () => { atApp(); await sleep(REST); menu.hidden = false; acct.setAttribute('aria-expanded', 'true'); await sleep(500); await signOut() },
  }
  const WHAT = {
    cold: ['Today: a white page until the styles arrive, then a cut to dark.', { ao: 'Dark from the first frame. The door arrives as it does today.', ap: 'Dark from the first frame. The box lights, then the fields rise one after another.', aq: 'Dark, and the box, from the first frame. The fields rise when the app is up.' }],
    wrong: ['Today: the red line pops in and everything jumps.', 'The button dims, room opens, then the red line fades in. Nothing jumps.'],
    code: ['Today: an empty frame, the box blinks, the rain starts over.', 'The box and the rain never blink. The old step fades, the box glides up, the new step fades in.'],
    recovery: ['Today: the field and the link swap at once.', 'Only the field and the link fade over. Press the link to go back.'],
    app: ['Today: a cut to a near-empty app, then everything pops in.', { ao: 'The fields let go, the door holds until the app has something to show, then one fade.', ap: 'The fields let go, the door holds, then it fades as the app comes up in groups.', aq: 'The fields let go, the door holds, then the wordmark flies to the bar and the app comes up in groups.' }],
    out: ['Today: a cut, about a third of a second of nothing, then the door.', { ao: 'The app dims to dark, then the door arrives.', ap: 'The app leaves in groups, then the box lights and the fields rise.', aq: 'The app leaves in groups and the wordmark flies back to be the door’s box.' }],
  }
  function show() {
    body.classList.toggle('today', today()); body.classList.toggle('proposed', !today())
    body.classList.toggle('rm', st.rm); body.classList.toggle('flat', how() === 'ao'); body.classList.toggle('carry', how() === 'aq')
    document.documentElement.style.setProperty('--k', st.k)
    document.querySelectorAll('[data-scene]').forEach(b => b.setAttribute('aria-pressed', b.dataset.scene === st.scene))
    document.querySelectorAll('[data-mode]').forEach(b => b.setAttribute('aria-pressed', b.dataset.mode === st.mode))
    $('#slow').checked = st.slow; $('#quarter').checked = st.k > 1; $('#rm').checked = st.rm
    const w = WHAT[st.scene][today() ? 0 : 1]
    $('#what').textContent = (typeof w === 'string' ? w : w[how()]) + (st.rm && !today() ? ' Reduced motion: fades only, nothing moves.' : '')
  }
  const start = () => { show(); pace(); play(SCENES[st.scene]) }

  /* ---- wiring: the prototype's bar, and the door and the app themselves ---- */
  document.querySelectorAll('[data-scene]').forEach(b => b.addEventListener('click', () => { st.scene = b.dataset.scene; start() }))
  document.querySelectorAll('[data-mode]').forEach(b => b.addEventListener('click', () => { st.mode = b.dataset.mode; start() }))
  $('#slow').addEventListener('change', e => { st.slow = e.target.checked; start() })
  $('#quarter').addEventListener('change', e => { st.k = e.target.checked ? 4 : 1; start() })
  $('#rm').addEventListener('change', e => { st.rm = e.target.checked; start() })
  form.addEventListener('submit', e => { e.preventDefault(); if (!st.busy) play(press) })
  form.addEventListener('click', e => { if (e.target.closest('.link-btn') && !st.busy) play(instead) })
  acct.addEventListener('click', () => { menu.hidden = !menu.hidden; acct.setAttribute('aria-expanded', String(!menu.hidden)) })
  $('#signout').addEventListener('click', () => play(signOut))
  addEventListener('resize', paint)

  if (!SCENES[st.scene]) st.scene = 'cold'
  show()
  /* measure once, with both layers laid out and neither showing */
  snap(() => { page.className = 'page off'; setStep('password', false); door.className = 'door measure' })
  paint(); wmScale = barAt.w / box.firstElementChild.getBoundingClientRect().width
  start()
})()
