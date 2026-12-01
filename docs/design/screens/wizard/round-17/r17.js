/* Round 17 (#1585, #1594; the owner's verdicts on round 16 and the CHR
   findings on #1589, #1591, #1593): step 3 with the track first and the
   instruction plus the one block below it; the block in its real shape —
   wrapped in { }, the enrol line before anything that posts to MikroView,
   the first push and backup started in the background and retried by the
   router itself; and a timer, 0 to S.usual, while the enrol line is awaited.

   window.R17 = { timer: 'dial' | 'bar' }.
   AU — the dial: a ring that fills, the time in its middle.
   AV — the bar: one long bar under the track, minutes marked on it.

   Step 3 is its own small state machine here (st.r17p), not round 15's
   simulated router, which knows only the old block:
   0 before Copy · 1 copied · 2 certificate fetched, the timer runs ·
   3 enrolled, the timer stops · 5 everything arrived. */
(() => {
  const R = window.R17 || { timer: 'dial' };
  const S = MV.story; const esc = MV.esc; const st = MV.state;
  const scene = (location.search.match(/scene=([a-z-]+)/) || [])[1] || '';
  const at = n => MV.hms(S.t0 + n);
  /* the story's seconds after Copy: the enrol line lands 0:42 after the certificate */
  const AT = { cert: 8, enrol: 50, push: 56, backup: 57 };
  S.usual = 180;            /* the one figure: how long the router keeps trying (not measured yet) */

  /* ---------- the block, in its real shape ---------- */
  const retry = name => `:execute { :local n 0; :while ($n < ${Math.round(S.usual / 5)}) do={ :do { /system script run ${name}; :set n ${Math.round(S.usual / 5)} } on-error={ :delay 5s; :set n ($n + 1) } } }`;
  const BLOCK = [
    { title: 'Trust the certificate', lines: [
      `:do { /tool fetch url="https://${S.mv}/ca.crt" check-certificate=no dst-path=mikroview-ca.crt } on-error={ :error "MikroView: could not fetch the certificate from ${S.mv}. Nothing else was run." }`,
      `/certificate import file-name=mikroview-ca.crt passphrase=""`] },
    { title: 'Send logs', lines: [
      `/system logging action add name=mikroview target=remote remote=${S.mvHost} remote-port=6514 remote-protocol=tcp remote-log-format=syslog src-address=${S.addr}`,
      `/system logging add topics=firewall action=mikroview`,
      `/system logging add topics=script,info action=mikroview`] },
    { title: 'Enrol', lines: [`/log info "mikroview-enrol ${S.token}"`] },
    { title: 'Push router state', note: 'saved, scheduled, first run retried in the background', lines: [
      `/system script add name=mv-push policy=read,test source=":local ruleRecs [:toarray \\"\\"]`,
      `:foreach i,v in=[/ip/firewall/filter print as-value] do={ :local rec {\\"ordinal\\"=\\$i; \\"comment\\"=(\\$v->\\"comment\\"); \\"chain\\"=(\\$v->\\"chain\\"); \\"action\\"=(\\$v->\\"action\\")}; :set ruleRecs (\\$ruleRecs, {\\$rec}) }`,
      `\u2026 address-list, dhcp-lease, arp, ip-address, wireguard and logging pages follow the same shape \u2026"`,
      `/system scheduler add name=mv-push interval=20m policy=read,test on-event="/system script run mv-push"`,
      retry('mv-push')] },
    { title: 'Back up nightly', note: 'saved, scheduled, first run retried in the background', lines: [
      `/system script add name=mv-backup policy=read,test,sensitive,ftp source="/system backup save name=mv dont-encrypt=yes; /export file=mv; /tool fetch url=\\"https://${S.mv}/api/ingest/backup\\" http-method=post src-path=mv.backup http-header-field=(\\"Authorization: Bearer mvt-demo000000000000\\") check-certificate=yes output=none"`,
      `/system scheduler add name=mv-backup start-time=03:00:00 interval=1d policy=read,test,sensitive,ftp on-event="/system script run mv-backup"`,
      retry('mv-backup')] },
  ];
  const blockHtml = () => `<span class="brace">{</span>\n${BLOCK.map((x, i) => `<span class="c"># ${i + 1} · ${esc(x.title)}${x.note ? ' — ' + x.note : ''}</span>\n${x.lines.map(esc).join('\n')}`).join('\n')}\n<span class="brace">}</span>`;
  const pre = () => `<pre class="script r17" aria-label="The block to paste">${blockHtml()}</pre>`;
  const names = () => BLOCK.map(x => x.title.toLowerCase()).join(', ');
  const INSTR = 'Paste this into the router’s <b>terminal</b> (WinBox ▸ New Terminal, or ssh), not a script. The braces make the router read all of it before it runs any of it.';
  const tokenLife = () => `<span class="token-life">Token good until ${S.tokenUntil} (15 minutes) · <button type="button" class="linkish" data-act="reroll">Reroll</button></span>`;

  /* ---------- the track: first, always ---------- */
  function stations(p) {
    return [
      { lab: 'copied', st: p >= 1 ? at(0) : 'not yet', state: p >= 1 ? 'done' : 'wait' },
      { lab: 'certificate', st: p >= 2 ? at(AT.cert) : 'fetches /ca.crt', state: p >= 2 ? 'done' : p === 1 ? 'wait' : 'later' },
      { lab: 'logs', st: p >= 3 ? `${at(AT.enrol)} · ${st.lines} lines` : `enrol line from ${S.addr}`, state: p >= 3 ? 'done' : p === 2 ? 'wait' : 'later' },
      { lab: 'push', st: p >= 5 ? `${at(AT.push)} · v7.24.4` : 'the router retries', state: p >= 5 ? 'done' : p >= 3 ? 'wait' : 'later' },
      { lab: 'backup', st: p >= 5 ? `${at(AT.backup)} · 03:00` : 'after the push', state: p >= 5 ? 'done' : 'later' },
    ];
  }
  function track(p) {
    const s = stations(p), n = s.length, c = i => ((i + 0.5) / n) * 100;
    const last = s.reduce((a, x, i) => x.state === 'done' ? i : a, -1);
    let segs = ''; for (let i = 0; i < last; i++) segs += `<div class="seg" style="left:${c(i)}%;width:${c(i + 1) - c(i)}%;background:var(--accept)"></div>`;
    const f = p === 2 ? Math.min(0.92, Math.max(0.06, (st.clock - AT.cert) / S.usual)) : 0.4;
    const now = last >= 0 && last < n - 1 ? `<div class="now" style="left:calc(${c(last) + (c(last + 1) - c(last)) * f}% - 1px)"></div>` : '';
    return `<div class="track" aria-label="What has arrived"><div class="wire"></div>${segs}${now}${s.map(x => `<div class="stn ${x.state}" style="--ink:var(--accept)"><div class="dot"></div><div class="lab">${esc(x.lab)}</div><div class="st">${esc(x.st)}</div></div>`).join('')}</div>`;
  }

  /* ---------- the timer (#1594): 0 to S.usual while the enrol line is awaited ----------
     It starts when the certificate is fetched — the first thing MikroView
     sees of the paste, and the moment the router's own retrying starts.
     Its ink travels blue → amber → orange and never reaches the alarm red;
     landed, it stops and turns green; past the figure it stays full. */
  const mmss = n => `${Math.floor(n / 60)}:${String(Math.floor(n % 60)).padStart(2, '0')}`;
  const mins = () => `${Math.round(S.usual / 60)} minutes`;
  const ink = f => f < 0.5 ? `color-mix(in oklab, var(--now) ${Math.round(f * 200)}%, var(--log))` : `color-mix(in oklab, var(--warn) ${Math.round((f - 0.5) * 200)}%, var(--now))`;
  function timer(el, state) {
    /* state: run | landed | over */
    const f = Math.max(0, Math.min(1, el / S.usual)); const col = state === 'landed' ? 'var(--accept)' : ink(f);
    const say = state === 'landed' ? [`The enrol line arrived after ${mmss(el)}.`, `${esc(st.name)} is enrolled and its lines are flowing. The router is still trying its first push by itself; that station lights when it lands.`]
      : state === 'over' ? [`${mins().replace('minutes', 'minutes have')} passed, and no enrol line.`, 'The router has stopped trying the first push; it will come on its schedule once the router is enrolled. This page keeps waiting.']
      : ['Waiting for the enrol line.', `It can take up to ${mins()}. The router keeps trying by itself — nothing to do, and nothing to paste again.`];
    const text = `<div class="tm-say"><b>${say[0]}</b><span>${say[1]}</span></div>`;
    if (R.timer === 'bar') {
      const ticks = Array.from({ length: Math.round(S.usual / 60) + 1 }, (_, i) => `<i style="left:${(i * 60 / S.usual) * 100}%"><em>${i === 0 ? '0' : i + 'm'}</em></i>`).join('');
      return `<div class="tm long ${state}" role="timer" aria-label="Waiting for the enrol line" style="--f:${f};--ink:${col}">${text}<div class="tm-rail"><div class="tm-fill"></div><div class="tm-head ${f > 0.94 ? 'end' : f < 0.04 ? 'start' : ''}"><b data-tm>${mmss(el)}</b></div>${ticks}</div></div>`;
    }
    const r = 42, c = 2 * Math.PI * r;
    return `<div class="tm dial ${state}" role="timer" aria-label="Waiting for the enrol line" style="--f:${f};--ink:${col}"><div class="tm-ring"><svg viewBox="0 0 100 100" aria-hidden="true"><circle class="bg" cx="50" cy="50" r="${r}"/><circle class="fg" cx="50" cy="50" r="${r}" stroke-dasharray="${(c * f).toFixed(1)} ${c.toFixed(1)}" transform="rotate(-90 50 50)"/></svg><div class="tm-num"><b data-tm>${mmss(el)}</b><small>${state === 'landed' ? 'arrived' : `of ${mmss(S.usual)}`}</small></div></div>${text}</div>`;
  }
  const CHECKS = () => `<div class="cautionbox longwait" aria-live="polite"><p><b>What to check</b> — nothing is lost and nothing needs doing over; the token is good until ${S.tokenUntil}.</p><ol><li>Read the terminal: a line in red there is where the block stopped; nothing after it ran.</li><li>Look in the router’s own log for <span class="mono">mikroview-enrol</span>. If it is not there, paste the block again — Show the block has it.</li><li>If it is there, the line is not reaching this host: check the logging action’s address and anything between that drops it. Lines from another address show here as refused.</li></ol></div>`;

  const arrived = (h, t) => `<div class="obs arrived">${h}<small>${t}</small></div>`;
  function obs(p) {
    if (p === 0) return `<div class="obs waiting">Nothing has arrived yet. Copy, paste, and this line will say what the router did.</div>`;
    if (p === 1) return `<div class="obs waiting">Copied. Waiting for the router — the certificate fetch comes first.</div>`;
    const el = st.clock - AT.cert;
    if (p === 2) return arrived(`Certificate fetched by ${S.addr}`, at(AT.cert)) + (el > S.usual ? timer(el, 'over') + CHECKS() : timer(el, 'run'));
    if (p === 3) return timer(AT.enrol - AT.cert, 'landed');
    return arrived('Nightly backup scheduled', at(AT.backup));
  }

  /* ---------- the instruction and the block, below the track ---------- */
  const copyRow = copied => `<div class="copyrow"><button type="button" class="${copied ? '' : 'primary'}" data-act="r17-copy">${copied ? (st.r17flash ? 'Copied' : 'Copy again') : 'Copy'}</button>${copied ? `<span class="copied-at">Copied ${at(0)}</span>` : ''}${tokenLife()}</div>`;
  const open = copied => `<div class="pastebox"><p class="instr">${INSTR}</p>${pre()}${copyRow(copied)}</div>`;
  const folded = () => `<div class="fold ${st.r17show ? 'shown' : ''}"><div class="fold-h"><span class="fold-t"><b>The block</b> · ${BLOCK.length} parts · copied ${at(0)}</span><button type="button" class="linkish" data-act="r17-show" aria-expanded="${!!st.r17show}">${st.r17show ? 'Hide the block' : 'Show the block'}</button></div>${st.r17show ? `${pre()}<div class="copyrow"><button type="button" data-act="r17-again">${st.r17flash ? 'Copied' : 'Copy again'}</button><span class="instr">Into the router’s <b>terminal</b> (WinBox ▸ New Terminal, or ssh), not a script.</span></div>` : ''}</div>`;
  const stream = () => `<div class="stream" aria-label="Lines arriving">${st.tail.slice(-6).map(l => `<div class="l"><span class="dim">${l.t}</span> <b>${l.pre}</b> ${esc(l.text.slice(l.pre.length))}</div>`).join('')}</div>`;

  const lead = (h, p) => `<h3>${h}</h3><p class="hint">${p}</p>`;
  function body(s) {
    const p = st.r17p;
    if (p === 5) return `${lead(`${esc(s.name)} is sending.`, 'Everything you chose has arrived; each station stands on evidence.')}${track(p)}${obs(p)}${stream()}`;
    if (p === 0) return `${lead('One paste.', `${BLOCK.length} parts — ${names()}. MikroView takes nothing from a router until its enrol line has arrived, so the router starts its first push and backup in the background and keeps trying them by itself.`)}${track(p)}${obs(p)}${open(false)}`;
    if (p === 1) return `${lead('Now paste it.', 'The block is on your clipboard, not on the router yet. Each part answers in its own time — every station that lights is something that arrived.')}${track(p)}${obs(p)}${open(true)}`;
    return `${lead('The router’s turn.', 'The block is on the router. Each part answers in its own time — every station that lights is something that arrived.')}${track(p)}${obs(p)}${folded()}${p >= 3 ? stream() : ''}`;
  }
  pasteBody = body; watchBody = body;

  /* ---------- the engine's state, set to match each phase (rail, bar, footer) ---------- */
  const LINES = [
    ['in-ssh', 'input: in:ether1 out:(unknown 0), proto TCP (SYN), 203.0.113.7:43323->192.0.2.140:22, len 60'],
    ['est-rel', 'forward: in:bridge out:ether1, proto TCP (ACK), 198.51.100.13:41833->203.0.113.53:443, len 52'],
    ['est-rel', 'forward: in:ether1 out:bridge, proto UDP, 203.0.113.99:52289->198.51.100.10:53, len 71'],
    ['icmp', 'forward: in:ether1 out:bridge, proto ICMP, 203.0.113.35->198.51.100.12, len 84'],
    ['in-ssh', 'input: in:ether1 out:(unknown 0), proto TCP (SYN), 203.0.113.23:40767->192.0.2.140:22, len 60'],
    ['est-rel', 'forward: in:bridge out:ether1, proto TCP (ACK), 198.51.100.17:42991->203.0.113.206:443, len 52'],
  ];
  const evd = (k, h, n) => ({ k, h, t: at(n) });
  function apply(p, clock) {
    const ev = [];
    if (p >= 2) ev.push(evd('cert', `Certificate fetched by ${S.addr}`, AT.cert));
    if (p >= 3) ev.push(evd('enrol', `Enrol line from ${S.addr}`, AT.enrol));
    if (p >= 5) ev.push(evd('push', `First push from ${S.router}`, AT.push), evd('backup', 'Nightly backup scheduled', AT.backup));
    Object.assign(st, { name: S.router, addr: S.addr, push: true, backup: true, dropbox: 'open', pass: 'correct horse', q: 4,
      stage: p === 0 ? 'paste' : 'watch', copied: p >= 1, evidence: ev, r17p: p,
      clock: clock != null ? clock : [0, 4, AT.cert + 20, AT.enrol + 3, 0, AT.backup + 4][p], lines: [0, 0, 0, 9, 0, 37][p], version: p >= 5 ? '7.24.4' : st.version, standing: 'reviewed',
      tail: p >= 3 ? LINES.map(([a, x], i) => ({ t: at(AT.enrol + 1 + i + (p - 3) * 3), pre: a, text: `${a} ${x}` })) : [] });
  }
  st.r17p = 0;

  /* ---------- acts. Live, the router answers by itself and time runs 12× so
     the three minutes pass in fifteen seconds; ?late lets them run out. ---------- */
  const still = () => document.documentElement.classList.contains('still');
  const late = location.search.includes('late');
  const go = (p, clock) => { apply(p, clock); MV.render(); };
  document.addEventListener('click', e => {
    const b = e.target.closest('[data-act]'); if (!b || b.disabled) return; const a = b.dataset.act;
    if (a === 'r17-copy' && st.r17p === 0) go(1, 0);
    else if (a === 'r17-copy' || a === 'r17-again') { st.r17flash = true; MV.render(); setTimeout(() => { st.r17flash = false; MV.render(); }, 1200); }
    else if (a === 'r17-show') { st.r17show = !st.r17show; MV.render(); }
    else if (a === 'r16-back') { e.stopImmediatePropagation(); go(0); }
  }, true);
  setInterval(() => {
    if (still() || st.r17p < 1 || st.r17p >= 5) return;
    st.clock += 3; const p = st.r17p;
    if (p === 1 && st.clock >= AT.cert) go(2, st.clock);
    else if (p === 2 && !late && st.clock >= AT.enrol) go(3, st.clock);
    else if (p === 3 && st.clock >= AT.backup + 24) go(5);   /* live, the landed timer is held a moment so it can be read */
    else if (p === 2 && !st.r17show) MV.render();
  }, 250);

  /* ---------- still scenes ---------- */
  const scenes = {
    'paste-before': () => apply(0), 'paste-copied': () => apply(1),
    'timer-early': () => apply(2, AT.cert + 20), 'timer-mid': () => apply(2, AT.cert + 95), 'timer-late': () => apply(2, AT.cert + 165),
    'timer-past': () => apply(2, AT.cert + 260), 'timer-shown': () => { apply(2, AT.cert + 95); st.r17show = true; },
    'enrol-landed': () => apply(3), 'paste-arrived': () => apply(5),
  };
  if (scenes[scene]) { scenes[scene](); document.documentElement.classList.add('still'); }
})();
