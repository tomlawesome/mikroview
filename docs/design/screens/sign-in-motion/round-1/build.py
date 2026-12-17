# Generates the three direction pages. They share every byte but the
# direction's letter and name, so the door, the app behind it and the
# shared motion cannot drift apart between directions. The rain's forty
# strokes are read out of Fullfall.svelte, as wizard round 15 does.
# Run from this folder:  python3 build.py
import pathlib
import re

here = pathlib.Path(__file__).resolve().parent
sv = (here.parents[4] / 'frontend/src/components/Fullfall.svelte').read_text()
rain = '<div class="fullfall door" aria-hidden="true">' + ''.join(re.findall(r'<i[^>]*></i>', sv)) + '</div>'

rail = ''.join('<div class="stcard%s"><span class="nm">%s</span></div>' % (' on' if i == 0 else '', n) for i, n in enumerate(
    ['The fall', 'Topography', 'Metrics', 'Stream', 'The docket', 'Entities', 'Settings', 'Log every rule']))

PAGE = """<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>MikroView sign-in motion — %(letter)s · %(name)s</title>
<link rel="stylesheet" href="fall.css">
<link rel="stylesheet" href="fullfall.css">
<link rel="stylesheet" href="motion.css">
</head>
<body data-dir="%(dir)s">
<!-- the app behind the door: wizard round 15's fall page, standing in for the shell -->
<div class="page off" id="page">
  <div class="bar g"><span class="wm" id="barwm">MIKRO<em>VIEW</em></span><div class="chips data" id="chips"><span class="att ok"><i></i>live · 7/s</span><span class="att dark"><i></i>1 boundary dark</span><span class="att"><i></i>rb5009</span></div><div class="right"><span class="data">48,112 lines</span><button type="button" class="acct" id="acct" aria-haspopup="menu" aria-expanded="false">alex ▾</button></div>
    <div class="menu" id="menu" role="menu" hidden><button type="button" role="menuitem">Account</button><button type="button" role="menuitem" id="signout">Sign out</button></div>
    <div class="banner" role="status">Connecting to MikroView…</div>
  </div>
  <div class="striprow g g1 data" id="strip"></div>
  <div class="fallframe"><div class="axis g g5 data" id="axis"></div><div class="fall"><div class="cols" id="cols"></div><div class="fallbody g g5 data" id="fb"></div></div></div>
  <p class="loadline g g5" role="status">Reading pushed firewall rules…</p>
  <nav class="siderail g g6" aria-label="Sections"><div class="stcards">%(rail)s</div></nav>
</div>
<!-- the door: AuthScreen.svelte's markup -->
<div class="door off" id="door">
  <div class="screen">
    %(rain)s
    <div class="stack">
      <div class="wm-box" id="wmbox"><span class="wm">MIKRO<em>VIEW</em></span></div>
      <div class="col"><form class="form-body" id="form" novalidate></form></div>
    </div>
  </div>
</div>
<div class="ride" id="ride" aria-hidden="true" hidden><span class="wm">MIKRO<em>VIEW</em></span></div>
<div class="veil" id="veil" aria-hidden="true"></div>
<div class="white" id="white" aria-hidden="true"></div>
<div class="proto" role="group" aria-label="Prototype controls, not part of the design">
  <a href="index.html">‹ round 1</a><b>%(letter)s · %(name)s</b><span class="sep"></span>
  <span class="set" id="scenes" role="group" aria-label="Play a scene">
    <button type="button" data-scene="cold">Cold load</button>
    <button type="button" data-scene="wrong">Wrong password</button>
    <button type="button" data-scene="code">Password → code</button>
    <button type="button" data-scene="recovery">Recovery code instead</button>
    <button type="button" data-scene="app">Code → app</button>
    <button type="button" data-scene="out">Sign out</button>
  </span>
  <span class="brk"></span>
  <span class="set" role="group" aria-label="Which version"><button type="button" data-mode="today">Today</button><button type="button" data-mode="proposed">Proposed</button></span>
  <label><input type="checkbox" id="slow"> Slow server</label>
  <label><input type="checkbox" id="quarter"> Quarter speed</label>
  <label><input type="checkbox" id="rm"> Reduced motion</label>
  <span class="sep"></span>
  <span class="what" id="what" aria-live="polite"></span>
</div>
<script src="fall.js"></script>
<script src="motion.js"></script>
</body>
</html>
"""

for d, letter, slug, name in [('ao', 'AO', 'fade', 'Fade'), ('ap', 'AP', 'let-go', 'Let go'), ('aq', 'AQ', 'wordmark', 'The wordmark travels')]:
    (here / ('%s-%s.html' % (d, slug))).write_text(PAGE % {'dir': d, 'letter': letter, 'name': name, 'rain': rain, 'rail': rail})
print('pages written')
