  // Every scene is the same panel mounted with a different starting
  // state, so every scene is live: show, hide, tick, copy.
  //   data-cfg: { v: 'A'|'B'|'C', phone: bool,
  //               listed: bool   (config.yaml lists home networks),
  //               more: bool     (routers carry unlisted non-WAN networks),
  //               nowan: bool    (rb5009 sends no WAN interface list),
  //               ticked: [..], open: bool }
  const LISTED = [
    { n: '198.51.100.0/27', w: ['rb5009', 'bridge1'] },
    { n: '198.51.100.32/27', w: ['rb5009', 'vlan20'] },
    { n: '198.51.100.160/27', w: ['hap-ax3', 'bridge1'] },
    { n: '2001:db8:1::/48', w: null },
  ];
  const MORE = [
    { n: '198.51.100.96/27', w: ['rb5009', 'vlan30'] },
    { n: '198.51.100.128/27', w: ['rb5009', 'wg0'] },
  ];
  const WAN = { n: '192.0.2.0/29', w: ['rb5009', 'ether1'] };

  function mount(root) {
    const cfg = JSON.parse(root.dataset.cfg);
    const listed = cfg.listed ? LISTED : [];
    const more = cfg.more && !cfg.nowan ? MORE : [];
    const st = { ticked: new Set(cfg.ticked || []), open: !!cfg.open, copied: false, gone: false };
    const where = (w) => (w ? `${w[0]} · <code>${w[1]}</code>` : 'no router reports it');

    function rows() {
      const builtin = `<div class="nrow builtin"><span class="nm words">private, loopback and link-local addresses, built in</span>
        <span class="st">always inside</span></div>`;
      const mine = listed.map((r) => `<div class="nrow"><span class="nm">${r.n}</span>
        <span class="wh${r.w ? '' : ' none'}">${where(r.w)}</span><span class="st">inside · config.yaml</span></div>`).join('');
      let sug = '';
      if (more.length) {
        sug = `<div class="nhead"><span class="lab">on your routers, not listed <span class="n">· ${more.length}</span></span>
          <span class="cap">not private, and not on a WAN interface. MikroView counts them as outside until you list them.</span></div>`
          + more.map((r) => {
            const on = st.ticked.has(r.n);
            return `<label class="nrow${on ? ' on' : ''}"><input class="cbx" type="checkbox" data-n="${r.n}"${on ? ' checked' : ''} aria-label="add ${r.n}">
              <span class="nm">${r.n}</span><span class="wh">${where(r.w)}</span>
              <span class="st out">${on ? 'in the block below' : 'outside today'}</span></label>`;
          }).join('')
          + `<p class="nnote">Left out: <code>${WAN.n}</code> on ${WAN.w[0]} <code>${WAN.w[1]}</code>, which is in that router's <code>WAN</code> interface list. A suggestion is only ever a line to copy: nothing here changes how addresses are sorted.</p>`;
      } else if (cfg.nowan) {
        sug = `<p class="nnote">rb5009 has no interface list named <code>WAN</code>, so MikroView cannot tell which of its networks face the internet. Nothing is suggested from it.</p>`;
      } else if (cfg.v === 'B') {
        sug = `<p class="nnote">${listed.length ? 'Every other network on your routers is private or on a WAN interface.' : 'Every network on your routers is private or on a WAN interface, so there is nothing to list.'}</p>`;
      }
      return `<div class="ncols"><span class="lab">network</span><span class="lab">where your routers have it</span><span class="lab">counts as</span></div>`
        + builtin + mine + sug;
    }

    function block() {
      const picked = more.filter((r) => st.ticked.has(r.n));
      if (!picked.length) return '';
      const lines = ['<span class="c">networks:</span>', '<span class="c">  home:</span>']
        .concat(listed.map((r) => `<span class="c">    - ${r.n}</span>`))
        .concat(picked.map((r) => `<span class="y">    - ${r.n}  # ${r.w[0]} ${r.w[1]}</span>`));
      return `<div class="blockwrap"><div class="blockhead">
          <span>${listed.length ? 'Replace <code>networks:</code> in <code>config.yaml</code> with this' : 'Add this to <code>config.yaml</code>, at the top level'}, in the file or in the config editor, then restart MikroView.</span>
        </div>
        <div class="paste"><pre class="script" tabindex="0" aria-label="networks.home with the ticked networks added">${lines.join('\n')}</pre>
          <button type="button" class="copy" data-act="copy">${st.copied ? 'Copied' : 'Copy'}</button></div></div>`;
    }

    function configRows(extra) {
      return `<h3>config</h3>
        <div class="wleft"><p class="oghint">Check and update config.yaml here. MikroView checks it as you type and gives you the result as a download; it never changes the file on disk itself.</p></div>
        <div class="wrows">
          <div class="orow"><span>file</span><span class="ov">/etc/mikroview/config.yaml</span></div>
          <div class="orow"><span>written by</span><span class="ov">MikroView 0.7.1</span></div>
          <div class="orow"><span>schema</span><span class="ov">8 · this version reads 8</span></div>
          <div class="orow"><span>snapshots</span><span class="ov">3 kept (the last 10 are kept)</span></div>
          ${extra || ''}
          <div class="orow"><span>editor</span><span class="ov"><button type="button" class="olink">Open the editor</button></span></div>
        </div>`;
    }

    function render() {
      root.classList.toggle('vP', !!cfg.phone);
      if (cfg.v === 'A') {
        root.classList.add('wide');
        const can = listed.length || more.length || cfg.nowan;
        let v = listed.length ? `private ranges and ${listed.length} listed` : 'private ranges only';
        if (more.length) v += ` · <b>${more.length} more on your routers</b>`;
        const line = `<div class="orow"><span>inside networks</span><span class="ov">${v}${can
          ? `<button type="button" class="olink" data-act="open" aria-expanded="${st.open}">${st.open ? 'hide' : 'show'}</button>` : ''}</span></div>`;
        root.innerHTML = configRows(line) + (st.open && can ? `<div class="full inlist">${rows()}${block()}</div>` : '');
      } else if (cfg.v === 'B') {
        root.classList.add('own');
        root.innerHTML = `<h3>inside and outside</h3>
          <p class="oghint">Which addresses count as inside your network. Filters, detections and each router's WAN follow this, and only outside addresses are looked up for country and reputation. The list is set in config.yaml.</p>
          <div class="inlist" style="margin-top:12px">${rows()}${block()}</div>`;
      } else {
        root.classList.add('wide');
        let n = '';
        if (more.length && !st.gone) {
          const names = more.map((r) => `<code>${r.n}</code> (${r.w[1]})`).join(' and ');
          n = `<div class="full notice"><p><b>${more.length} networks on rb5009 count as outside.</b> ${names} are not private and not on its WAN interface, and <code>networks.home</code> does not list them. Their devices are sorted as outside and looked up for country and reputation.</p>
            <div class="acts"><button type="button" class="olink" data-act="open" aria-expanded="${st.open}">${st.open ? 'hide the lines' : 'show the lines to add'}</button>
            <button type="button" class="olink quiet" data-act="gone">they are outside, stop telling me</button></div>${st.open ? block() : ''}</div>`;
        }
        root.innerHTML = configRows('') + n;
      }
    }

    root.addEventListener('click', (e) => {
      const act = e.target.dataset && e.target.dataset.act;
      if (act === 'open') { st.open = !st.open; if (cfg.v === 'C') more.forEach((r) => st.ticked.add(r.n)); render(); }
      if (act === 'gone') { st.gone = true; render(); }
      if (act === 'copy') {
        const pre = root.querySelector('pre.script');
        if (navigator.clipboard) navigator.clipboard.writeText(pre.textContent).catch(() => {});
        st.copied = true; render();
      }
    });
    root.addEventListener('change', (e) => {
      const n = e.target.dataset && e.target.dataset.n;
      if (!n) return;
      if (e.target.checked) st.ticked.add(n); else st.ticked.delete(n);
      st.copied = false; render();
    });
    if (cfg.v === 'C' && st.open) more.forEach((r) => st.ticked.add(r.n));
    render();
  }
  document.querySelectorAll('[data-cfg]').forEach(mount);
