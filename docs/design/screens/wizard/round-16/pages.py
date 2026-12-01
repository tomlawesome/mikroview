# Generates round 16's direction pages from round 15's page (an-neon.html,
# carried forward untouched), so the wizard's frame is the ratified one
# exactly and only r16.css / r16.js differ. Run from this folder.
import pathlib
here = pathlib.Path(__file__).resolve().parent
base = (here / 'an-neon.html').read_text()
DIRS = [
    ('ao-one-box', 'AO', 'One box', "{ drop: 'ao', paste: 'aq' }"),
    ('ap-form-row', 'AP', 'A row of the form', "{ drop: 'ap', paste: 'aq' }"),
    ('aq-track-joins', 'AQ', 'The track joins below', "{ drop: 'ao', paste: 'aq' }"),
    ('ar-instruction-at-copy', 'AR', 'The instruction sits with Copy', "{ drop: 'ao', paste: 'ar' }"),
    ('as-finished-green', 'AS', 'Finished is green', "{ drop: 'ao', paste: 'ar', inks: 'green' }"),
    ('at-lane-blue', 'AT', 'Rules wear the lane blue', "{ drop: 'ao', paste: 'ar', inks: 'blue' }"),
    ('today', 'today', 'As built in v0.7.1, for comparison', "{ drop: 'today', paste: 'today', close: false, inks: 'guest' }"),
]
for slug, letter, title, cfg in DIRS:
    page = base.replace('<title>MikroView setup — AN · The neon, sparks done properly</title>', '<title>MikroView setup — %s · %s</title>' % (letter, title))
    page = page.replace('<link rel="stylesheet" href="an.css">', '<link rel="stylesheet" href="an.css">\n<link rel="stylesheet" href="r16.css">')
    page = page.replace('<script src="an.js"></script>', '<script>window.R16 = %s;</script>\n<script src="r16.js"></script>\n<script src="an.js"></script>' % cfg)
    assert 'r16.js' in page and 'r16.css' in page
    (here / (slug + '.html')).write_text(page)
print('%d pages written' % len(DIRS))
