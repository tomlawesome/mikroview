  // Every scene is the same panel mounted with a different starting
  // state, so every scene is live: tick, fold, copy.
  //   data-cfg: { v: 'A'|'B'|'PA'|'PB', keys: 'all'|[..], ticked: [..],
  //               open: bool (the file group), sheet: bool (PB only) }
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const FOLD = 'Where files are kept';

  function mount(root) {
    const cfg = JSON.parse(root.dataset.cfg);
    const phone = cfg.v[0] === 'P';
    const dir = phone ? cfg.v[1] : cfg.v;
    const groups = DATA.map((g) => ({
      ...g,
      rows: g.rows.filter((r) => cfg.keys === 'all' || cfg.keys.includes(r.k)),
    })).filter((g) => g.rows.length);
    const all = groups.flatMap((g) => g.rows);
    const flat = all.length <= 5;
    const st = { ticked: new Set(cfg.ticked || []), open: !!cfg.open, sheet: !!cfg.sheet, copied: false, fresh: null };

    const picked = () => all.filter((r) => st.ticked.has(r.k));
    const lines = () => picked().reduce((n, r) => n + r.b.length, 0) + Math.max(0, picked().length - 1);

    function row(r) {
      const on = st.ticked.has(r.k);
      const pre = dir === 'A' && !phone ? '' : '<span class="pre">default: </span>';
      const ref = r.r
        ? `<a class="olink quiet rf" href="#" title="Configuration reference: ${esc(r.r)}">reference</a>`
        : '';
      return `<label class="srow${on ? ' on' : ''}">
        <input class="cbx" type="checkbox" data-k="${r.k}"${on ? ' checked' : ''} aria-label="include ${esc(r.n)}">
        <span class="nm">${esc(r.n)}</span>
        <span class="ds">${esc(r.d)}</span>
        <span class="un">${pre}${esc(r.u)}</span>
        ${ref}
      </label>`;
    }

    function list() {
      if (flat) return `<div class="grp">${all.map(row).join('')}</div>`;
      return groups.map((g) => {
        const folds = g.name === FOLD;
        const held = g.rows.some((r) => st.ticked.has(r.k));
        const shut = folds && !st.open && !held;
        const toggle = folds && !held
          ? `<button class="olink" data-act="fold">${shut ? 'show' : 'hide'}</button>` : '';
        return `<div class="grp">
          <div class="grphead">
            <span class="lab">${esc(g.name)} <span class="n">· ${g.rows.length}</span></span>
            ${g.cap ? `<span class="cap">${esc(g.cap)}</span>` : ''}
            ${toggle}
          </div>
          ${shut ? '' : g.rows.map(row).join('')}
        </div>`;
      }).join('');
    }

    function pre() {
      return picked().map((r) => {
        const cls = st.fresh === r.k ? ' class="fresh"' : '';
        return `<span${cls}>${r.b.map(([k, t]) => `<span class="${k}">${esc(t)}</span>`).join('\n')}</span>`;
      }).join('\n\n');
    }

    function tally(withCopy) {
      const n = picked().length;
      if (!n) {
        return `<span>none ticked</span>${all.length > 5
          ? `<span class="dot">·</span><button class="olink" data-act="all">tick all ${all.length}</button>` : ''}`;
      }
      return `<span><b>${n} of ${all.length}</b> ticked <span class="dot">·</span> ${lines()} lines</span>
        ${withCopy ? `<button class="p live" data-act="copy"><i>⧉</i>${st.copied ? 'copied' : 'copy block'}</button>` : ''}
        <button class="olink quiet" data-act="clear">clear</button>`;
    }

    function block(head, bare) {
      return `<div class="blockwrap">
        ${head ? `<div class="blockhead"><span class="lab">your block</span><span class="lab">· in the file's own order</span></div>` : ''}
        <div class="paste">
          <pre class="script" tabindex="0" aria-label="the block to paste into config.yaml">${pre()}</pre>
          ${bare ? '' : `<button class="copy" data-act="copy">${st.copied ? 'copied' : 'copy'}</button>`}
        </div>
      </div>`;
    }

    function head() {
      const n = all.length;
      return `<h3>new settings</h3>
        <div class="head">
          <p class="intro"><b>${n} setting${n === 1 ? '' : 's'}</b> this version understands
            ${n === 1 ? "isn't" : "aren't"} set in your config.yaml yet. Tick the ones you want and copy one
            block to paste into <code>config.yaml</code>, at the top level. Each arrives commented out, so
            pasting changes nothing until you take the <code>#</code> off a line; then restart MikroView.</p>
          <button class="close" aria-label="close">×</button>
        </div>`;
    }

    function html() {
      const any = picked().length > 0;
      if (phone && dir === 'B') {
        return `${head()}
          <div class="tally">${tally(false)}</div>
          <div class="list">${list()}</div>
          ${any ? `<div class="dock${st.sheet ? ' up' : ''}">
            <div class="dockbar">
              <span><b>${picked().length}</b> ticked <span class="dot">·</span> ${lines()} lines</span>
              <button class="olink" data-act="sheet">${st.sheet ? 'hide block' : 'show block'}</button>
              <button class="p live" data-act="copy"><i>⧉</i>${st.copied ? 'copied' : 'copy block'}</button>
            </div>
            ${st.sheet ? block(false, true) : ''}
          </div>` : ''}`;
      }
      if (dir === 'B') {
        return `${head()}
          <div class="split">
            <div class="list">${list()}</div>
            <div class="side">
              <div class="blockhead"><span class="lab">your block</span></div>
              <div class="tally">${tally(true)}</div>
              ${any ? block(false, true) : `<p class="empty">Tick a setting and its lines land here, in the file's own order, ready to copy.</p>`}
            </div>
          </div>`;
      }
      const cols = `<div class="colhead">
          <span></span><span class="lab">setting</span><span class="lab">what it does</span>
          <span class="lab">default</span><span></span></div>`;
      return `${head()}
        <div class="tally">${tally(true)}</div>
        ${phone ? '' : cols}
        <div class="list">${list()}</div>
        ${any ? `<div class="under">${block(true)}</div>` : ''}`;
    }

    function draw() {
      root.innerHTML = html();
      st.fresh = null;
    }

    root.addEventListener('change', (e) => {
      const k = e.target.dataset.k;
      if (!k) return;
      if (e.target.checked) { st.ticked.add(k); st.fresh = k; } else st.ticked.delete(k);
      st.copied = false;
      draw();
    });
    root.addEventListener('click', (e) => {
      if (e.target.closest('a.rf')) { e.preventDefault(); return; }
      const b = e.target.closest('[data-act]');
      if (!b) return;
      const act = b.dataset.act;
      if (act === 'fold') st.open = !st.open;
      if (act === 'clear') { st.ticked.clear(); st.sheet = false; }
      if (act === 'all') { all.forEach((r) => st.ticked.add(r.k)); }
      if (act === 'sheet') st.sheet = !st.sheet;
      if (act === 'copy') {
        const text = picked().map((r) => r.b.map((l) => l[1]).join('\n')).join('\n\n') + '\n';
        if (navigator.clipboard) navigator.clipboard.writeText(text).catch(() => {});
        st.copied = true;
        setTimeout(() => { st.copied = false; draw(); }, 1600);
      } else {
        st.copied = false;
      }
      draw();
    });
    draw();
  }

  document.querySelectorAll('[data-cfg]').forEach(mount);
