#!/usr/bin/env python3
"""Turns the frame recordings of the running app into the clips today.html plays.

    python3 build-today.py <folder holding the recordings>

Each recording is a folder of PNG frames named by the time they were taken,
in milliseconds after the click (a frame is kept only when the screen
changed). They are re-saved as WebP under today/<clip>/ and listed in
today/clips.js with the notes below. Nothing is drawn or retimed here: the
page shows each frame for as long as the app did.
"""
import json
import os
import sys

from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))

# id, recording folder, name, who and where, notes as (ms, what is on screen)
CLIPS = [
    ('journey', 'G6-admin-code-to-wizard-journey', 'The animated way in (today: fresh install only)',
     'Today this plays only for an admin signing in to an instance with no router yet, when the wizard is about to open. No other sign-in plays it. Clock starts on "Continue".',
     [(0, 'The fields drop away; the box moves to the centre and grows'),
      (1100, 'The swell: the rain thickens and takes every colour; the letters strike like neon'),
      (2500, 'A line grows from each side of the box'),
      (3100, 'The line catches the rain'),
      (3700, 'The line rises and wipes the screen; the box rides up to the bar'),
      (4350, 'The wizard arrives in groups'),
      (5628, 'Landed')]),
    ('app-admin', 'E2-admin-run2', 'Code to the app, as an admin (no animation)',
     'Admin with an authenticator app, on an instance that already has devices. Clock starts on "Continue".',
     [(176, 'The button says "Please wait…"'),
      (360, 'Nothing on screen at all'),
      (410, 'A bare sign-in form fades up: account, password, Enter. No rain, no code step'),
      (526, 'One-frame cut to the app: top bar, alert chips and one line of text'),
      (1660, 'The app is whole')]),
    ('app-user', 'E2-code-to-app-run1', 'Code to the app, as an ordinary user (no animation)',
     'Not an admin. Clock starts on "Continue".',
     [(139, 'One-frame cut to the app: top bar, a "Connecting" banner and one line of text'),
      (931, 'The app is whole')]),
    ('out', 'D-admin', 'Sign out',
     'Admin. The account menu is open; clock starts on "Sign out".',
     [(278, 'Last frame of the app'),
      (361, 'Nothing on screen at all'),
      (1045, 'The sign-in screen starts to fade in'),
      (1145, 'Settled')]),
    ('reload', 'R-admin-reload', 'Reload while signed in',
     'Admin. Clock starts on the reload.',
     [(221, 'Nothing on screen at all'),
      (271, 'Top bar, a "Connecting to MikroView" banner and one line of text'),
      (421, 'The banner has gone'),
      (1388, 'The app is whole')]),
    ('cold', 'A-cold-load', 'The page loads, signed out',
     'Clock starts when the address is opened.',
     [(-351, 'A white page'),
      (618, 'Cut to dark'),
      (770, 'The box and the fields fade in'),
      (1100, 'The rain starts')]),
    ('wrong', 'B-wrong-password', 'Wrong password',
     'Clock starts on "Enter".',
     [(78, 'The button says "Please wait…"'),
      (261, 'The red line pops in, left-aligned, and the box shifts up a little')]),
    ('code', 'E1-password-to-code-step-run1', 'Password to code',
     'Account with an authenticator app. Clock starts on "Enter".',
     [(128, 'The button says "Please wait…"'),
      (295, 'Box and fields gone: only the rain'),
      (311, 'The box and the code step fade up together'),
      (711, 'Settled')]),
]


def main():
    kit = sys.argv[1]
    out = []
    for cid, folder, name, who, notes in CLIPS:
        src = os.path.join(kit, folder, 'frames')
        dst = os.path.join(HERE, 'today', cid)
        os.makedirs(dst, exist_ok=True)
        names = {int(f[:-4]): f for f in os.listdir(src) if f.endswith('.png')}
        times = sorted(names)
        for t in times:
            Image.open(os.path.join(src, names[t])).convert('RGB').save(
                os.path.join(dst, f'{t}.webp'), 'WEBP', quality=82, method=6)
        out.append({'id': cid, 'name': name, 'who': who, 'times': times,
                    'notes': [{'ms': ms, 'text': text} for ms, text in notes]})
        print(cid, len(times), 'frames', times[0], 'to', times[-1])
    with open(os.path.join(HERE, 'today', 'clips.js'), 'w') as f:
        f.write('window.CLIPS = ' + json.dumps(out, indent=1) + '\n')


if __name__ == '__main__':
    main()
