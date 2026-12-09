# Settings ▸ inside networks (#1486, parts 2 and 3) — round 10

2026-12-07. Issue #1486 (networks.home follow-ups), the two parts that
are design calls. Part 1 (IPv6 in the frontend's `isPublicIp`) is a plain
build and is not in this round.

## The problem

MikroView sorts every address into inside or outside. Private, loopback
and link-local addresses are always inside. Anything else is inside only
if `networks.home` in `config.yaml` lists it (#1481, the IDS `HOME_NET`
pattern). The list decides the inside/outside filters, the detections
that look at one side, each router's WAN, and which addresses are looked
up for country and reputation.

Two questions, each allowed to end in "close with a reason":

- **Part 2.** Should Settings show `networks.home`, and how? The server
  already serves it (`GET /api/networks`, any signed-in user) and the
  config editor already carries it. The editor is a text editor that
  checks the file and hands back a download; nothing in the UI writes
  `config.yaml`.
- **Part 3.** Should MikroView suggest entries from the router's pushed
  `/ip/address` rows on non-WAN interfaces?

## Decisions shared by every direction

- **A suggestion is a line to copy, never an input.** The ruling on #1481
  stands: an ISP's WAN subnet is a connected network, and a LAN behind a
  second router is routed, not connected. Nothing a router reports changes
  how an address is sorted. Only the file does.
- **What is suggested.** A network on a router interface that is not
  private, not on a WAN interface, and not already covered by a listed
  entry. For such a network MikroView is very likely sorting its devices
  wrongly today.
- **Which interface is WAN.** The members of that router's interface list
  named `WAN` (pushed since #1548; RouterOS's default configuration makes
  one). A router with no such list gets no suggestions: guessing the WAN
  is the exact hazard the ruling names. Proposed here; the owner can
  overrule.
- **The hand-off is round 9's ratified idiom** (AR): a tick, then one
  block to copy. The block is the whole `networks:` key, listed entries
  muted and new ones bright with the router and interface as a comment,
  so it is pasted over the old key in the file or the config editor.
- **Nothing is drawn that cannot be said truthfully.** A listed network no
  router reports (an IPv6 prefix, a LAN behind a router that does not
  push) says "no router reports it" and is not marked wrong.
- **Viewers** see the facts and no ticks or block, per DESIGN.md.

## Carried forward, verbatim

- From round 9: the `app.css` tokens, `.lab`, `.olink`, the tickable row
  with its ink stripe and wash, the paste block with Copy on its right
  edge, the phone outline and the sheet chrome.
- From the built page: the settings card (`.og`, `.stsection`), and the
  config group's hint, rows and "Open the editor" (`ConfigCard.svelte`).
- From DESIGN.md: colour is meaning. No new colour is minted, so the
  dataviz validator has nothing to check. BC's notice uses the built
  `--caution` ink of the setup-drift line.

## Data story

Two routers, rb5009 and hap-ax3, from `docs/design/sample-names.md`.
`config.yaml` lists the LAN (`198.51.100.0/27`, rb5009 `bridge1`),
Servers (`198.51.100.32/27`, rb5009 `vlan20`), Workshop
(`198.51.100.160/27`, hap-ax3 `bridge1`) and an IPv6 prefix
(`2001:db8:1::/48`, which no router reports because routers do not push
IPv6 addresses). rb5009 also carries Guest (`198.51.100.96/27`, `vlan30`)
and `wg0` (`198.51.100.128/27`), neither listed. Its WAN is `ether1`
(`192.0.2.0/29`), in its `WAN` list. Documentation ranges only; they
stand in here for a public block routed to a home.

## Directions

| Letter | Name | What is different |
|---|---|---|
| BA | One line that opens | One line in the config group: `inside networks · private ranges only`, or `private ranges and 4 listed · 2 more on your routers` with `show`. Opened, it unfolds in place to the list and the suggestions. Costs one line in a home that needs nothing. A suggestion is one click away, flagged only by the words on the line. |
| BB | The inside list | The same list as a group of its own, always open. An unlisted network is seen without opening anything. In a home with only private networks it is a whole group holding one row and one sentence, on a page that already has more than ten groups. |
| BC | Only when a router disagrees | Part 2 closed: Settings never shows the list. A notice appears in the config group only when a router carries an unlisted network. Cheapest at rest. Because it is a warning it needs a "stop telling me", and MikroView must store that answer; and a router with no `WAN` list shows nothing, so "nothing to suggest" and "cannot tell" look the same. |

Not drawn: **close both parts.** The case for it is under the
recommendation.

Files: `ba-one-line-that-opens.html`, `bb-the-inside-list.html`,
`bc-only-when-a-router-disagrees.html`, built by `build.py` from `src/`
so data and wording cannot drift apart.

## Scenes

| Scene | Shows |
|---|---|
| s1 | A home with only private networks: nothing listed, nothing to suggest |
| s2 | Four listed, two on rb5009 that are not |
| s3 | One suggestion ticked and the block; and rb5009 sending no `WAN` list |
| s4 | 390 px |

## Recommendation: BA, "One line that opens", for both parts

- **Part 2 is worth building, small.** The list changes every
  inside/outside answer in the app and today no screen says what it is.
  DESIGN.md's rule is that the room states what is and the file decides.
  But most homes have only private networks, so the right size at rest
  is one line, not a group (against BB).
- **Part 3 is worth building, with its limit stated.** The check is
  narrow and exact: when it fires, devices are being sorted as outside
  and sent to country and reputation lookups. The list it needs is
  the one part 2 already draws, so the suggestion is a few rows more.
- **A passive list needs no dismissal.** In BA and BB an unticked
  suggestion just sits there. BC turns the same fact into a warning,
  which needs remembered state and a way to be silenced, and still hides
  the "cannot tell" case.
- **The limit.** Routers push `/ip/address` only, so suggestions are
  IPv4. That covers a routed public block, which is rare. The common
  misclassified home network is an ISP's IPv6 prefix on the LAN, and it
  cannot be suggested until routers also push `/ipv6/address` (a new push
  kind, not in #1486) and part 1 lands. If the owner would rather not
  build a suggestion that fires for few homes, the fallback is BA's line
  and list without the "on your routers" rows, and part 3 closed until
  IPv6 addresses are pushed.

**Close both** is defensible only on cost: the file and the reference
already say everything, and the list is short. Rejected because the one
place a wrong inside/outside answer can be noticed and explained is
here, and the build is small.

## For the build

- One read endpoint joins `networks.home`, each device's pushed
  `/ip/address` rows and its `WAN` list members. `GET /api/networks`
  keeps its shape for the classifier; the join is not read by it.
- "Covered" means contained in a listed prefix, not equal to one.
- The block's order is the file's order, then ticked rows in the order
  shown. Comments are `# <router> <interface>`.
- `show` is a button that says whether the list is open
  (`aria-expanded`). It is offered only when something is listed,
  something is suggested, or a router has no `WAN` list. It starts
  closed on every visit.
- The line's wording: `private ranges only`; `private ranges and N
  listed`; then ` · N more on your routers` in the brighter ink.

## Capture

`python3 build.py`, then from `frontend/`:
`node ../docs/design/screens/settings/round-10/capture.mjs`. 12 shots in
`shots/`, at 2x, dark only. All 12 were looked at. Fixed along the way:
the built-in row's words ran under the next column (the row now spans
both, and wraps on the phone); the block's comment wrapped on the phone
(shortened to router and interface, and the block's type eased down);
BC's block wrapped again inside its notice on the phone (tighter padding
there).

## Open for the owner

1. **Which direction**, or close either part. Recommended: BA, both parts.
2. **The WAN rule**: the router's `WAN` interface list and nothing else,
   so a router without one gets no suggestions (drawn, recommended).

## Owner verdicts

- 2026-12-08, on the three pages: "So far I like the inside/outside list
  the most, I think. But I don't fully understand the purpose of the
  list." The round was then reviewed, and the owner chose 2a: redraw
  **BB**, the inside list, so it explains itself, without suggestions.
  - **BB** goes forward to round 11. Nothing is built from this round.
  - **BA** is dropped: its closed line has no room for the reason, and it
    sits in the config group, which only admins see.
  - **BC** is dropped: it never shows the list.
  - **Part 3, suggestions, is closed for now.** Routers push no IPv6
    addresses, so it would miss the common case, and it could offer a
    provider's network as the owner's. It can return when routers push
    `/ipv6/address`. The WAN rule under "Open for the owner" goes with it.

### What round 11 draws

- A group of its own, "Inside and outside", visible to viewers.
- It opens with: "MikroView treats private addresses (192.168.x, 10.x and
  the like) as your network and everything else as the internet. If some
  of your own devices use public addresses, list those networks in
  config.yaml. Otherwise MikroView shows them as external and looks them
  up for country and reputation."
- Under the label "Listed as yours · config.yaml", two columns: the
  network, and "seen on". No built-in row and no "counts as" column.
- A listed network no router reports says so without reading as an error.
- With nothing listed the group still shows: the reason, then "Nothing
  listed. That is right unless your own devices use public addresses, such
  as an IPv6 prefix from your provider." No table header.
- Admins also see: "Set under `networks.home` in config.yaml; restart
  MikroView after changing it."
- No ticks, no block to copy, no "left out" note, no WAN sentence.
