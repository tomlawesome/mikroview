#!/usr/bin/env python3
"""Carries wizard round 15's ratified journey into way-in/, unchanged.

    python3 build-way-in.py

Copies round 15's styles and scripts as they are, and writes
way-in/journey.js: lines 23 to 167 of round 15's an.js (the box, the neon
letters, the journey and the strike), wrapped so way-in.js can call them.
Not a line of the journey is edited here.
"""
import os
import shutil

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(HERE, '..', '..', 'wizard', 'round-15')
OUT = os.path.join(HERE, 'way-in')
COPIED = ['shell.css', 'fall.css', 'inks.css', 'wizard.css', 'fullfall.css', 'door.css', 'an.css',
          'engine.js', 'fall.js', 'track.js', 'wizard.js', 'fx.js']
FIRST, LAST = 23, 167

os.makedirs(OUT, exist_ok=True)
for name in COPIED:
    shutil.copyfile(os.path.join(SRC, name), os.path.join(OUT, name))
with open(os.path.join(SRC, 'an.js')) as f:
    lines = f.read().split('\n')
body = '\n'.join(lines[FIRST - 1:LAST])
assert body.lstrip().startswith('const $ = s =>') and 'const strike = ' in lines[LAST - 1], 'an.js has moved'
with open(os.path.join(OUT, 'journey.js'), 'w') as f:
    f.write(f"/* Written by build-way-in.py. Lines {FIRST} to {LAST} of wizard round 15's an.js,\n"
            "   unchanged: the journey ratified on #1386. Edit nothing here. */\n"
            "window.JOURNEY = (() => {\n" + body + "\n  return { journey, strike };\n})();\n")
print('copied', len(COPIED), 'files; journey.js', LAST - FIRST + 1, 'lines')
