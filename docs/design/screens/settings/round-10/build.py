#!/usr/bin/env python3
"""Round 10 (#1486): build the three directions from one data set.

Run from anywhere:  python3 docs/design/screens/settings/round-10/build.py

The directions share the data story, the wording and the CSS; only where
the inside list lives differs. Each output file is self-contained.
"""
import json
import pathlib

HERE = pathlib.Path(__file__).resolve().parent

STUB_ABOVE = '<div class="stsection stub"><h3>new settings</h3><p>Nothing new — the group above, not redrawn</p></div>'
STUB_BELOW = '<div class="stsection stub"><h3>keys</h3><p>2 keys — the group below, not redrawn</p></div>'
STUB_CONFIG = '<div class="stsection stub"><h3>config</h3><p>config.yaml · open the config editor — unchanged, not redrawn</p></div>'

# letter, file, concept name, one line, per-scene annotation
DIRECTIONS = [
    ("BA", "ba-one-line-that-opens", "One line that opens",
     "one line in the config group says what counts as inside; it opens in place to the list and the routers' suggestions",
     {
         "s1": "<b>One more line in the config group.</b> For most homes that is all there ever is: every network is private, nothing is listed, nothing opens.",
         "s2": "<b>The line carries the count and the news.</b> “2 more on your routers” is the only sign of a suggestion until the line is opened. Opened, each listed network is read against where a router has it, and the unlisted ones sit underneath with a tick.",
         "s3": "<b>A tick builds the whole <code>networks:</code> key</b>, the listed lines muted and the new one bright, to paste over the old key. Nothing is written for you. Second card: a router with no <code>WAN</code> list gets one sentence and no suggestions.",
         "s4": "<b>At 390 px</b> the line wraps under its label and each network is two short lines.",
     }),
    ("BB", "bb-the-inside-list", "The inside list",
     "a group of its own, always open: the built-in rule, every listed network, and the routers' suggestions",
     {
         "s1": "<b>A group of its own, always there.</b> In a home with only private networks it holds one row and one sentence.",
         "s2": "<b>The same list as the other direction's opened line</b>, but always on the page, so an unlisted network is seen without opening anything.",
         "s3": "<b>A tick builds the whole <code>networks:</code> key</b> under the list. Second card: a router with no <code>WAN</code> list gets one sentence and no suggestions.",
         "s4": "<b>At 390 px</b> each network is two short lines.",
     }),
    ("BC", "bc-only-when-a-router-disagrees", "Only when a router disagrees",
     "Settings says nothing about inside networks until a router carries one the file does not list; then one notice",
     {
         "s1": "<b>Nothing is added.</b> The config group is as built. What counts as inside stays in the file and the configuration reference.",
         "s2": "<b>One notice, only when a router and the file disagree.</b> It names the networks and what follows from leaving them out. Because it is a warning, it needs a way to say “leave me alone”, and MikroView has to remember that answer.",
         "s3": "<b>The lines to add open inside the notice</b>, all of them at once. Second card: a router with no <code>WAN</code> list shows nothing at all, so the operator cannot tell “nothing to suggest” from “cannot tell”.",
         "s4": "<b>At 390 px</b> the notice is the group's last block.",
     }),
]

SCENES = [
    ("s1", "a home with only private networks: nothing listed, nothing to suggest"),
    ("s2", "four networks listed in config.yaml; rb5009 carries two more that are not"),
    ("s3", "one suggestion ticked, and a router that sends no WAN list"),
    ("s4", "at 390 px"),
]


def panel(v, **cfg):
    cfg["v"] = v
    return f"<div class=\"stsection panel\" data-cfg='{json.dumps(cfg)}'></div>"


def card(v, **cfg):
    if v == "B":
        inner = STUB_CONFIG + panel(v, **cfg) + STUB_BELOW
    else:
        inner = STUB_ABOVE + panel(v, **cfg) + STUB_BELOW
    return f'<div class="og">{inner}</div>'


def cut(label, html):
    return f'<div class="cutlab"><span class="lab">{label}</span></div>{html}'


def scenes(v):
    gap = '<div class="gapabove"></div>'
    s1 = card(v)
    if v == "A":
        s2 = cut("as it arrives", card(v, listed=True, more=True)) + gap + cut("opened", card(v, listed=True, more=True, open=True))
    else:
        s2 = card(v, listed=True, more=True)
    s3 = (cut("one ticked" if v != "C" else "the lines to add", card(v, listed=True, more=True, open=True, ticked=["198.51.100.96/27"]))
          + gap + cut("rb5009 sends no WAN list", card(v, listed=True, more=True, nowan=True, open=True)))
    phone = panel(v, listed=True, more=True, open=True, phone=True, ticked=["198.51.100.96/27"] if v != "C" else [])
    s4 = f'<div class="cuts"><div>{cut("390 px", f"""<div class="phone"><div class="og">{phone}</div></div>""")}</div></div>'
    return {"s1": s1, "s2": s2, "s3": s3, "s4": s4}


def main():
    css = (HERE / "src" / "shared.css").read_text()
    js = (HERE / "src" / "panel.js").read_text()
    tpl = (HERE / "src" / "page.html").read_text()
    for letter, name, concept, line, annos in DIRECTIONS:
        body = []
        sc = scenes(letter[1])
        for sid, title in SCENES:
            body.append(
                f'<section class="scene" id="{sid}">\n'
                f'  <div class="scene-tag"><b>{sid}</b> {title}</div>\n'
                f'  <div class="sheet">{sc[sid]}</div>\n'
                f'  <p class="anno">{annos[sid]}</p>\n</section>')
        page = (tpl.replace("/*SHARED_CSS*/", css).replace("/*SHARED_JS*/", js)
                .replace("<!--LETTER-->", letter).replace("<!--CONCEPT-->", concept)
                .replace("<!--LINE-->", line).replace("<!--SCENES-->", "\n\n".join(body)))
        (HERE / f"{name}.html").write_text(page)
        print(f"{name}.html")


if __name__ == "__main__":
    main()
