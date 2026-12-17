/* Round 16 (#1584, #1585, #1586). Round 15's wizard.js is carried
   forward untouched; this file redraws only what the round is about, by
   replacing three of its bodies and adding to its bar and footer:

     step 1  the drop box caution under Back up nightly   R16.drop  = ao | ap | today
     step 3  block, instruction and track together        R16.paste = aq | ar | today
     the bar a way out: Close, and Escape                 every direction but today

   A direction page sets window.R16 before this file loads. ?scene=…
   stands the wizard in one still scene (no timers), so every scene has
   a link of its own; without it the prototype runs live from step 1. */
(() => {
  const R = window.R16 || { drop: 'ao', paste: 'aq' };
  const S = MV.story; const esc = MV.esc; const st = MV.state;
  S.dropPort = 2222;
  /* DESIGN.md's name for step 2 (the prototype predates it) */
  STEPS[1].title = 'Mint the ingest token';
  /* direction pages always open in the wizard; the door is round 15's and not under review */
  if (!location.search.includes('skipdoor')) history.replaceState(null, '', location.pathname + (location.search ? location.search + '&' : '?') + 'skipdoor');
  const scene = (location.search.match(/scene=([a-z-]+)/) || [])[1] || '';

  /* ---------- step 1: the router, with the drop box ---------- */
  const CAVEAT = 'RouterOS never checks who it is sending to — anyone on the path between your router and MikroView could read the backup and the ingest token. Only open this on a network you trust, or use the HTTPS-only alternative: choose HTTPS under deliver by in Settings → router backups, which needs no open port at all.';
  const SAY_CLOSED = '<b>The drop box is closed</b> — a backup would have nowhere to arrive.';
  const sayOpen = () => `<b>The drop box is open on port ${S.dropPort}</b> — the router must be able to reach this host there.`;
  const passRow = (cls = '') => `<div class="dbx-act ${cls}"><label for="f-dbpass">Your password</label><div class="dbx-row"><input id="f-dbpass" type="password" data-field="dbpass" value="${esc(st.dbpass || '')}" autocomplete="current-password"><button type="button" class="primary" data-act="db-open" ${st.dbpass ? '' : 'disabled'}>Open</button><button type="button" data-act="db-cancel">Cancel</button></div></div>`;
  const drop = {
    /* AO — one box: the caution, the caveat, the password and the two acts share one outline */
    ao(s) {
      if (s.dropbox === 'open') return `<div class="dbx open" aria-live="polite"><p class="dbx-say">${sayOpen()}</p></div>`;
      if (!s.dbOpening) return `<div class="dbx" aria-live="polite"><p class="dbx-say">${SAY_CLOSED} <button type="button" class="linkish" data-act="db-unfold">Open it now</button>, or later from Settings → router backups.</p></div>`;
      return `<div class="dbx unfolded" role="group" aria-label="Open the drop box"><p class="dbx-say">${SAY_CLOSED} Opening it listens on a new port for the routers to send to.</p><p class="dbx-caveat">${CAVEAT}</p>${passRow()}</div>`;
    },
    /* today — as built in v0.7.1, for comparison: the box, then loose pieces under it */
    today(s) {
      if (s.dropbox === 'open') return `<p class="t-opened" aria-live="polite">The drop box is open on port ${S.dropPort} — the router must be able to reach this host there.</p>`;
      const box = `<div class="cautionbox t-dropbox" aria-live="polite">${SAY_CLOSED} ${s.dbOpening ? 'Opening it listens on a new port for the routers to send to.' : '<button type="button" class="linkish" data-act="db-unfold">Open it now</button>, or later from Settings → router backups.'}</div>`;
      if (!s.dbOpening) return box;
      return `${box}<div class="t-dbox"><p class="t-caveat">${CAVEAT}</p><label class="t-lab">your password<input type="password" data-field="dbpass" value="${esc(st.dbpass || '')}"></label><span class="t-acts"><button type="button" data-act="db-cancel">cancel</button><button type="button" class="${st.dbpass ? 'primary' : ''}" data-act="db-open" ${st.dbpass ? '' : 'disabled'}>open</button></span></div>`;
    },
  };
  /* AP — a row of the form: the drop box gets its own label and sits on the form's grid */
  function dropRow(s) {
    const k = `<label class="k dbk ${s.dropbox === 'open' ? 'open' : ''}" id="l-dropbox"><i></i>The drop box<small>Where every router’s backup arrives.</small></label>`;
    if (s.dropbox === 'open') return `${k}<div class="v dbv open" aria-live="polite"><p class="dbx-say">${sayOpen()}</p></div>`;
    if (!s.dbOpening) return `${k}<div class="v dbv" aria-live="polite"><p class="dbx-say">${SAY_CLOSED} <button type="button" class="linkish" data-act="db-unfold">Open it now</button>, or later from Settings → router backups.</p></div>`;
    return `${k}<div class="v dbv unfolded" role="group" aria-labelledby="l-dropbox"><p class="dbx-say">${SAY_CLOSED} Opening it listens on a new port for the routers to send to.</p><p class="dbx-caveat">${CAVEAT}</p>${passRow('wide')}</div>`;
  }
  routerBody = function (s) {
    const prob = MV.addrProblem(s.addr);
    const seg = id => `<div class="seg" role="radiogroup"><button type="button" class="${s[id] === true ? 'on' : ''}" data-act="set" data-q="${id}" data-v="yes" role="radio" aria-checked="${s[id] === true}">Yes</button><button type="button" class="${s[id] === false ? 'on no' : ''}" data-act="set" data-q="${id}" data-v="no" role="radio" aria-checked="${s[id] === false}">No</button></div>`;
    const under = R.drop === 'ap' ? '' : drop[R.drop](s);
    /* what stands on evidence says so; what never arrived is asked again, never shown as a No */
    const stood = id => !s.reenrol ? '' : s.known && s.known[id] ? `<p class="stood">${esc(s.known[id])}</p>` : s[id] === null ? `<p class="unknown">${id === 'push' ? 'No push has' : 'No backup has'} arrived from ${esc(s.name)}, so MikroView cannot tell what you chose before. Choose again.</p>` : '';
    const head = s.reenrol ? `<h3>Re-enrol ${esc(s.name)}.</h3><p class="hint">A fresh token for a router MikroView already knows. Its name stands; check the rest, then one paste. Nothing touches the router until you paste, and MikroView never connects to it — the router sends.</p>` : `<h3>Your first router.</h3><p class="hint">Four things, then one paste. Nothing touches the router until you paste, and MikroView never connects to it — the router sends.</p>`;
    if (s.reenrol) return `${head}
  <div class="form r16-${R.drop}">
    <label class="k" for="f-name">Name<small>What MikroView calls it on the fall, the stream and Entities.</small></label><div class="v"><p class="fixed" id="f-name">${esc(s.name)}</p></div>
    <label class="k" for="f-addr">Its address<small>Its own address on the network MikroView sits on. The enrolment window opens for this address alone.</small></label><div class="v"><input id="f-addr" type="text" data-field="addr" value="${esc(s.addr)}" autocomplete="off" class="${prob ? 'bad' : ''}" aria-invalid="${prob ? 'true' : 'false'}"><p class="problem" data-problem aria-live="polite">${esc(prob)}</p></div>
    <label class="k">Push router state<small>Every 20 minutes the router posts its rule table, address lists, leases and interfaces.</small></label><div class="v">${seg('push')}${stood('push')}</div>
    <label class="k">Back up nightly<small>At 03:00 the router exports its configuration and posts it, kept encrypted under your key file.</small></label><div class="v">${seg('backup')}${stood('backup')}${under}</div>
    ${R.drop === 'ap' ? dropRow(s) : ''}
  </div>`;
    return `${head}
  <div class="form r16-${R.drop}">
    <label class="k" for="f-name">Name<small>What MikroView calls it on the fall, the stream and Entities.</small></label><div class="v"><input id="f-name" type="text" data-field="name" value="${esc(s.name)}" placeholder="rb5009" autocomplete="off"></div>
    <label class="k" for="f-addr">Its address<small>Its own address on the network MikroView sits on. The enrolment window opens for this address alone.</small></label><div class="v"><input id="f-addr" type="text" data-field="addr" value="${esc(s.addr)}" placeholder="198.51.100.1" autocomplete="off" class="${prob ? 'bad' : ''}" aria-invalid="${prob ? 'true' : 'false'}"><p class="problem" data-problem aria-live="polite">${esc(prob)}</p></div>
    <label class="k">Push router state<small>Every 20 minutes the router posts its rule table, address lists, leases and interfaces.</small></label><div class="v">${seg('push')}</div>
    <label class="k">Back up nightly<small>At 03:00 the router exports its configuration and posts it, kept encrypted under your key file.</small></label><div class="v">${seg('backup')}${under}</div>
    ${R.drop === 'ap' ? dropRow(s) : ''}
  </div>`;
  };

  /* ---------- step 3: paste once, and the router's turn, on one page ---------- */
  const copiedAt = () => MV.hms(S.t0);
  const INSTR = 'Into the router’s <b>terminal</b> (WinBox ▸ New Terminal, or ssh), not a script.';
  const tokenLife = () => `<span class="token-life">Token good until ${S.tokenUntil} (15 minutes) · <button type="button" class="linkish" data-act="reroll">Reroll</button></span>`;
  const pre = () => `<pre class="script" aria-label="The block to paste">${blockHtml()}</pre>`;
  const again = s => `<button type="button" data-act="r16-again">${s.r16flash ? 'Copied' : 'Copy again'}</button>`;
  /* #1594 — the wait between the paste and an arrival. One figure, S.usual
     (seconds), is the longest a part usually takes; it is not measured yet,
     so everything below reads it and nothing else. */
  S.usual = 180;
  const mmss = n => `${Math.floor(n / 60)}:${String(Math.floor(n % 60)).padStart(2, '0')}`;
  const usual = () => { const m = Math.round(S.usual / 60); return m <= 1 ? 'a minute' : `${m} minutes`; };
  const NEXT = { cert: 'the certificate fetch', enrol: 'the enrol line', push: 'the first push', backup: 'the backup’s schedule' };
  const SINCE = { copy: 'Copy', cert: 'the certificate', enrol: 'the enrol line', push: 'the first push' };
  const CHECKS = {
    cert: () => [`Was the block pasted into the router’s <b>terminal</b>? Copy again is above if the clipboard has moved on.`, `Read the terminal: a line in red there is a part that did not run.`, `Can the router reach <span class="mono">${S.mv}</span>? The certificate fetch is its first call to this host.`],
    enrol: () => [`Read the terminal: a line in red there is a part that did not run.`, `Look in the router’s own log for <span class="mono">mikroview-enrol</span>. If it is not there, paste the enrol line again — Show the block has it.`, `If it is there, the line is not reaching this host: check the logging action’s address and anything between that drops it. Lines from another address show here as refused.`],
    other: () => [`Read the terminal: a line in red there is a part that did not run.`, `Paste that part again — Show the block has it. Parts already arrived are not undone by it.`],
  };
  function waitPart(s) {
    const sts = TRACK.stations(s); const next = sts.find(x => x.state === 'wait' && x.id !== 'copy');
    if (!next || s.refused) return '';
    const last = sts.filter(x => x.state === 'done').at(-1); const from = last.id === 'copy' ? 0 : S.at[last.id];
    const el = Math.max(0, s.clock - from); const since = SINCE[last.id] || 'Copy';
    if (el <= S.usual) return `<div class="obs waiting"><span>${next.id === 'cert' ? 'Waiting for the router — the certificate fetch comes first.' : `Waiting for ${NEXT[next.id]}.`}</span><small><span data-el="${from}">${mmss(el)}</span> since ${since} · usually within ${usual()}</small></div>`;
    const checks = (CHECKS[next.id] || CHECKS.other)();
    return `<div class="cautionbox longwait" aria-live="polite"><p><b><span data-el="${from}">${mmss(el)}</span> since ${since}, and ${next.id === 'cert' ? 'nothing has arrived' : `no ${NEXT[next.id].replace(/^the /, '')}`}</b> — longer than the usual ${usual()}. Nothing is lost and nothing needs doing over: this page keeps waiting, and the token is good until ${S.tokenUntil}.</p><ol>${checks.map(c => `<li>${c}</li>`).join('')}</ol></div>`;
  }
  function trackPart(s) {
    const last = TRACK.stations(s).filter(x => x.state === 'done').at(-1);
    const latest = last && last.id !== 'copy' ? `<div class="obs arrived">${esc(MV.ev(last.undo === 'logs' ? 'enrol' : last.id) ? MV.ev(last.undo === 'logs' ? 'enrol' : last.id).h : last.lab)}<small>${esc(last.st.split(' · ')[0])}</small></div>` : '';
    return `${TRACK.render(s)}${latest}${waitPart(s)}`;
  }
  /* the elapsed time keeps counting between renders */
  setInterval(() => document.querySelectorAll('[data-el]').forEach(e => { if (!document.documentElement.classList.contains('still')) e.textContent = mmss(Math.max(0, MV.state.clock - +e.dataset.el)); }), 500);
  /* the two recoveries and the stream, exactly as round 15 drew them */
  function tail(s) {
    const refused = s.refused ? `<div class="warnbox" style="max-width:720px"><span><b>Lines from ${S.other} arrived without the enrol line and were refused.</b> If that is this router, its logging action is sending from another address — usually an older <span class="mono">remote</span> action, or a <span class="mono">src-address</span> left from a previous setup. Fix it on the router, then paste the last line of the block again:</span><pre>${esc(MV.fixSrc())}\n${esc(MV.sections().at(-1).lines[0])}</pre><span>Or, if ${S.other} is the address it should send from: <button type="button" class="linkish" data-act="use-other">enrol at ${S.other} instead</button>.</span></div>` : '';
    const ahead = MV.has('push') && s.standing === 'ahead' ? `<div class="cautionbox" style="max-width:720px"><b>RouterOS ${s.version} is newer than these commands were reviewed on (${S.reviewed}).</b> They ran and the push arrived. If anything reads wrong, this is the first suspect.</div>` : '';
    const stream = MV.has('enrol') ? `<div class="stream" aria-label="Lines arriving">${s.tail.slice(-6).map(l => `<div class="l"><span class="dim">${l.t}</span> <b>${l.pre}</b> ${esc(l.text.slice(l.pre.length))}</div>`).join('')}</div>` : '';
    return refused + ahead + stream;
  }
  const parts = () => MV.sections().filter(x => x.on);
  /* once the router has answered, the block folds to one line where it stood, and opens again on request */
  function folded(s, inner) {
    return `<div class="fold ${s.r16show ? 'shown' : ''}"><div class="fold-h"><span class="fold-t"><b>The block</b> · ${parts().length} parts · copied ${copiedAt()}</span><button type="button" class="linkish" data-act="r16-show" aria-expanded="${!!s.r16show}">${s.r16show ? 'Hide the block' : 'Show the block'}</button></div>${s.r16show ? inner : ''}</div>`;
  }
  const leads = {
    before: withInstr => `<h3>One paste.</h3><p class="hint">${parts().length} parts, in order — ${parts().map(x => x.title.toLowerCase()).join(', ')}.${withInstr ? ' ' + INSTR : ''}</p>`,
    copied: withInstr => `<h3>Now paste it.</h3><p class="hint">The block is on your clipboard, not on the router yet.${withInstr ? ' Paste it into the router’s <b>terminal</b> (WinBox ▸ New Terminal, or ssh), not a script.' : ''} Each part answers in its own time — every station that lights is something that arrived.</p>`,
    turn: () => `<h3>The router’s turn.</h3><p class="hint">The block is on the router. Each part answers in its own time — every station that lights is something that arrived.</p>`,
    done: s => `<h3>${esc(s.name)} is sending.</h3><p class="hint">Everything you chose has arrived; each station stands on evidence.</p>`,
  };
  const paste = {
    /* AQ — the track joins below: the page keeps its shape, the lead carries the instruction */
    aq(s) {
      if (MV.arrivedAll()) return `${leads.done(s)}${trackPart(s)}${tail(s)}`;
      if (MV.has('cert') || s.refused) return `${leads.turn()}${folded(s, `${pre()}<div class="copyrow">${again(s)}<span class="instr">${INSTR}</span></div><div class="copyrow">${tokenLife()}</div>`)}${trackPart(s)}${tail(s)}`;
      if (s.copied) return `${leads.copied(true)}${pre()}<div class="copyrow">${again(s)}<span class="copied-at">Copied ${copiedAt()}</span>${tokenLife()}</div>${trackPart(s)}`;
      return `${leads.before(true)}${pre()}<div class="copyrow"><button type="button" class="primary" data-act="copy">Copy</button>${tokenLife()}</div><div class="obs waiting">Nothing has arrived yet. Copy, paste, and this line will say what the router did.</div>`;
    },
    /* AR — the instruction sits with Copy: block, Copy and where-to-paste are one card */
    ar(s) {
      const card = foot => `<div class="bcard">${pre()}${foot}</div><p class="note under">${tokenLife()}</p>`;
      if (MV.arrivedAll()) return `${leads.done(s)}${trackPart(s)}${tail(s)}`;
      if (MV.has('cert') || s.refused) return `${leads.turn()}${folded(s, `${pre()}<div class="bfoot">${again(s)}<span class="instr">${INSTR}</span></div>`)}${trackPart(s)}${tail(s)}`;
      if (s.copied) return `${leads.copied(false)}${card(`<div class="bfoot now"><span class="tick" aria-hidden="true">✓</span><span class="instr"><b class="c">Copied ${copiedAt()}.</b> Now paste it into the router’s <b>terminal</b> (WinBox ▸ New Terminal, or ssh), not a script.</span>${again(s)}</div>`)}${trackPart(s)}`;
      return `${leads.before(false)}${card(`<div class="bfoot"><button type="button" class="primary" data-act="copy">Copy</button><span class="instr">Then paste it into the router’s <b>terminal</b> (WinBox ▸ New Terminal, or ssh), not a script.</span></div>`)}<div class="obs waiting">Nothing has arrived yet. Copy, paste, and this line will say what the router did.</div>`;
    },
  };
  if (R.paste !== 'today') { pasteBody = s => paste[R.paste](s); watchBody = s => paste[R.paste](s); }

  /* ---------- the footer: Back stays until the router answers ---------- */
  const foot15 = renderFoot;
  renderFoot = function (s) {
    foot15(s);
    if (s.reenrol && stageOf(s) === 'router') { const h = document.querySelector('#foot .fhint'); if (h) h.textContent = routerDone(s) ? '' : 'Both answered, then Next'; }
    if (R.paste !== 'today' && s.stage === 'watch' && !MV.has('cert') && !s.refused) $('#foot').insertAdjacentHTML('afterbegin', '<button type="button" data-act="r16-back">Back</button>');
  };
  /* ---------- the bar: the way out (#1586) ---------- */
  if (R.close !== false) document.querySelector('.bar').insertAdjacentHTML('beforeend', '<button type="button" class="wclose" data-act="leave" aria-label="Close setup" title="Close setup (Esc). Admin ▸ Run setup… reopens it at the first step still waiting.">Close<span aria-hidden="true">✕</span></button>');

  /* ---------- acts ---------- */
  const focusPass = () => { const i = document.querySelector('[data-field=dbpass]'); if (i) i.focus(); };
  const openBox = () => { if (!st.dbpass) return; st.dropbox = 'open'; st.dbOpening = false; st.dbpass = ''; MV.render(); };
  document.addEventListener('click', e => {
    const b = e.target.closest('[data-act]'); if (!b || b.disabled) return; const a = b.dataset.act;
    if (a === 'db-unfold') { st.dbOpening = true; MV.render(); focusPass(); }
    else if (a === 'db-cancel') { st.dbOpening = false; st.dbpass = ''; MV.render(); }
    else if (a === 'db-open') openBox();
    else if (a === 'r16-show') { st.r16show = !st.r16show; MV.render(); }
    else if (a === 'r16-again') { st.r16flash = true; MV.render(); setTimeout(() => { st.r16flash = false; MV.render(); }, 1200); }
    else if (a === 'r16-back') { const keep = { name: st.name, addr: st.addr, push: st.push, backup: st.backup, dropbox: st.dropbox, q: 4 }; MV.act('restart'); Object.assign(st, keep); MV.render(); }
  });
  document.addEventListener('input', e => { if (e.target.dataset.field === 'dbpass') { const b = document.querySelector('[data-act=db-open]'); if (b) { b.disabled = !e.target.value; if (R.drop === 'today') b.classList.toggle('primary', !!e.target.value); } } });
  /* Enter in the drop box's password opens it (and must not reach the engine's "next"); Escape cancels it, else closes setup */
  document.addEventListener('keydown', e => {
    if (e.target.dataset && e.target.dataset.field === 'dbpass' && e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); openBox(); }
    else if (e.key === 'Escape' && WIZ.phase === 'wiz') { if (st.dbOpening) { st.dbOpening = false; st.dbpass = ''; MV.render(); } else if (R.close !== false) MV.act('leave'); }
  }, true);

  /* ---------- still scenes ---------- */
  const answers = { name: S.router, addr: S.addr, push: true, backup: true };
  const evd = (k, h, at) => ({ k, h, t: MV.hms(S.t0 + at) });
  const LINES = [
    ['in-ssh', 'input: in:ether1 out:(unknown 0), proto TCP (SYN), 203.0.113.7:43323->192.0.2.140:22, len 60'],
    ['est-rel', 'forward: in:bridge out:ether1, proto TCP (ACK), 198.51.100.13:41833->203.0.113.53:443, len 52'],
    ['est-rel', 'forward: in:ether1 out:bridge, proto UDP, 203.0.113.99:52289->198.51.100.10:53, len 71'],
    ['icmp', 'forward: in:ether1 out:bridge, proto ICMP, 203.0.113.35->198.51.100.12, len 84'],
    ['in-ssh', 'input: in:ether1 out:(unknown 0), proto TCP (SYN), 203.0.113.23:40767->192.0.2.140:22, len 60'],
    ['est-rel', 'forward: in:bridge out:ether1, proto TCP (ACK), 198.51.100.17:42991->203.0.113.206:443, len 52'],
  ];
  const scenes = {
    'drop-closed': () => Object.assign(st, answers),
    'drop-unfolded': () => Object.assign(st, answers, { dbOpening: true, dbpass: 'correct horse' }),
    'drop-opened': () => Object.assign(st, answers, { dropbox: 'open' }),
    'reenrol': () => Object.assign(st, { name: S.router, addr: S.addr, push: true, backup: null, reenrol: true, known: { push: 'Arriving — last push 13:43:21, RouterOS 7.24.4.' } }),
    'paste-before': () => Object.assign(st, answers, { dropbox: 'open', pass: 'correct horse', q: 4, stage: 'paste' }),
    'paste-copied': () => Object.assign(st, answers, { dropbox: 'open', pass: 'correct horse', q: 4, stage: 'watch', copied: true, clock: 4 }),
    'paste-first': () => Object.assign(st, answers, { dropbox: 'open', pass: 'correct horse', q: 4, stage: 'watch', copied: true, clock: 10, evidence: [evd('cert', `Certificate fetched by ${S.addr}`, 8)] }),
    'paste-long': () => { scenes['paste-copied'](); st.clock = 260; },
    'paste-first-long': () => { scenes['paste-first'](); st.clock = 268; },
    'paste-first-shown': () => { scenes['paste-first'](); st.r16show = true; },
    'paste-arrived': () => Object.assign(st, answers, { dropbox: 'open', pass: 'correct horse', q: 4, stage: 'watch', copied: true, clock: 39, version: '7.24.4', standing: 'reviewed', lines: 37,
      evidence: [evd('cert', `Certificate fetched by ${S.addr}`, 8), evd('enrol', `Enrol line from ${S.addr}`, 14), evd('push', `First push from ${S.router}`, 31), evd('backup', 'Nightly backup scheduled', 32)],
      tail: LINES.map(([p, x], i) => ({ t: MV.hms(S.t0 + 33 + i), pre: p, text: `${p} ${x}` })) }),
  };
  /* #1597 — where setup stands, every step finished: the scene the rules ink is judged in */
  scenes.stand = () => { scenes['paste-arrived'](); Object.assign(st, { stage: 'done', tagged: true, tuneCopied: true, tunedAt: '14:04:12', lines: 212 }); };
  if (R.inks && R.inks !== 'green') document.documentElement.classList.add('inks', 'rules-' + R.inks);
  if (scenes[scene]) { scenes[scene](); document.documentElement.classList.add('still'); window.addEventListener('load', () => setTimeout(() => { if (scene === 'drop-unfolded') focusPass(); }, 60)); }
})();
