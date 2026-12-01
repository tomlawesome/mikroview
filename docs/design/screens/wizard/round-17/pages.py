# Generates round 17's direction pages from round 15's page (an-neon.html,
# carried forward untouched), so the wizard's frame is the ratified one
# exactly and only r16.css / r16.js (round 16, carried as drawn) and r17.css / r17.js differ. Run from this folder.
import pathlib
here = pathlib.Path(__file__).resolve().parent
base = (here / 'an-neon.html').read_text()
DIRS = [
    ('au-dial', 'AU', 'The dial', "{ drop: 'ap', paste: 'aq' }", "{ timer: 'dial' }"),
    ('av-bar', 'AV', 'The bar', "{ drop: 'ap', paste: 'aq' }", "{ timer: 'bar' }"),
]
for slug, letter, title, cfg, cfg17 in DIRS:
    page = base.replace('<title>MikroView setup — AN · The neon, sparks done properly</title>', '<title>MikroView setup — %s · %s</title>' % (letter, title))
    page = page.replace('<link rel="stylesheet" href="an.css">', '<link rel="stylesheet" href="an.css">\n<link rel="stylesheet" href="r16.css">\n<link rel="stylesheet" href="r17.css">')
    page = page.replace('<script src="an.js"></script>', '<script>window.R16 = %s;</script>\n<script src="r16.js"></script>\n<script>window.R17 = %s;</script>\n<script src="r17.js"></script>\n<script src="an.js"></script>' % (cfg, cfg17))
    assert 'r17.js' in page and 'r17.css' in page
    (here / (slug + '.html')).write_text(page)
print('%d pages written' % len(DIRS))
