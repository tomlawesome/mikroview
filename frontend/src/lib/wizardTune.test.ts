// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from "vitest";
import type { RouterFilterRule } from "./api";
import { logPrefixSlug } from "./fall.svelte";
import {
  matcherFor,
  proposeRules,
  quoteScript,
  tagBlock,
  taggedInPush,
  undoBlock,
} from "./wizardTune";

// The proposal and the block, as the ratified record has them (#1384):
// rules that log nothing on a boundary nobody watches, each named by
// its boundary, and a `set` line per ticked rule that MikroView can
// decode afterwards. A rule proposed on a watched boundary, or a prefix
// MikroView could not read back, is the kind of claim this step must
// not make.

function rule(
  over: Partial<RouterFilterRule> & { ordinal: number },
): RouterFilterRule {
  return {
    id: '',
    dstPort: '',
    protocol: '',
    dstAddress: '',
    srcAddress: '',
    connectionState: [],
    inInterface: '',
    inInterfaceList: '',
    outInterface: '',
    disabled: false,
    packets: 0,
    bytes: 0,
    dynamic: false,
    comment: "",
    chain: "forward",
    action: "drop",
    srcAddressList: "",
    logPrefix: "",
    log: false,
    ...over,
  };
}

// The prototype's data story, in the shape the push sends: five rules
// dark, three already logging, one established/related accept.
const TABLE: RouterFilterRule[] = [
  rule({
    ordinal: 0,
    chain: "input",
    action: "accept",
    comment: "ssh from mgmt",
    inInterface: "bridge",
    log: true,
    logPrefix: "A|in-ssh|",
  }),
  rule({
    ordinal: 1,
    chain: "forward",
    action: "accept",
    comment: "established, related",
    connectionState: ["established", "related"],
    log: true,
    logPrefix: "A|est-rel|",
  }),
  rule({
    ordinal: 2,
    chain: "input",
    action: "accept",
    comment: "icmp",
    log: true,
    logPrefix: "A|icmp|",
  }),
  rule({
    ordinal: 3,
    chain: "forward",
    action: "drop",
    comment: "drop everything else",
    inInterface: "bridge",
    outInterface: "ether1",
  }),
  rule({
    ordinal: 4,
    chain: "input",
    action: "drop",
    comment: "drop from WAN",
    inInterface: "ether1",
  }),
  rule({
    ordinal: 5,
    chain: "forward",
    action: "accept",
    comment: "port-forward 443 → .40",
    inInterface: "ether1",
    outInterface: "bridge",
  }),
  rule({
    ordinal: 6,
    chain: "forward",
    action: "drop",
    comment: "guest → LAN",
    inInterface: "bridge-guest",
    outInterface: "bridge",
  }),
  rule({
    ordinal: 7,
    chain: "input",
    action: "drop",
    comment: "wg0 → input",
    inInterface: "wg0",
  }),
];

// What the server's rules endpoint hands back for the push above: the
// prefix each rule would be given, by ordinal. Chosen to differ from
// anything the browser would have slugged itself, so a proposal that
// carries them verbatim is told from one that makes its own.
const PREFIXES: Record<string, string> = {
  3: "D|dflt-deny|",
  4: "D|wan-input|",
  5: "A|fwd-443|",
  6: "D|guest-lan|",
  7: "D|wg0-input|",
};

describe("the proposal", () => {
  it("lists the rules that log nothing on a dark boundary, with the boundary as why", () => {
    // The server assigns the prefixes (#1529); the browser only carries them.
    const p = proposeRules(TABLE, PREFIXES);
    expect(p.total).toBe(8);
    expect(p.alreadyLog).toBe(3);
    expect(p.rules.map((r) => r.ordinal)).toEqual([3, 4, 5, 6, 7]);
    expect(p.rules.map((r) => r.why)).toEqual([
      "bridge → ether1",
      "ether1 · input",
      "ether1 → bridge",
      "bridge-guest → bridge",
      "wg0 · input",
    ]);
    expect(p.rules.map((r) => r.prefix)).toEqual([
      "D|dflt-deny|",
      "D|wan-input|",
      "A|fwd-443|",
      "D|guest-lan|",
      "D|wg0-input|",
    ]);
    for (const r of p.rules) expect(r.prefix.length).toBeLessThanOrEqual(15);
  });

  it("leaves a rule on a watched boundary alone -- an accept as much as a drop", () => {
    // An input rule on the bridge already logs (in-ssh), so the second
    // bridge input rule sits on a watched boundary and is not proposed.
    const p = proposeRules(
      [
        ...TABLE,
        rule({
          ordinal: 8,
          chain: "input",
          action: "drop",
          comment: "bridge drop",
          inInterface: "bridge",
        }),
      ],
      { ...PREFIXES, 8: "D|bridge-drop|" },
      [],
    );
    expect(p.rules.map((r) => r.ordinal)).toEqual([3, 4, 5, 6, 7]);
  });

  it("leaves disabled rules and every-packet rules out", () => {
    const p = proposeRules(
      [
        rule({
          ordinal: 0,
          comment: "off",
          disabled: true,
          inInterface: "ether1",
        }),
        rule({
          ordinal: 1,
          action: "accept",
          comment: "fast",
          connectionState: ["established"],
          inInterface: "ether2",
        }),
        rule({ ordinal: 2, comment: "dark", inInterface: "ether3" }),
      ],
      { 0: "D|off|", 1: "A|fast|", 2: "D|dark|" },
      [],
    );
    expect(p.rules.map((r) => r.ordinal)).toEqual([2]);
    expect(p.total).toBe(3);
  });

  it("is empty when nothing was pushed", () => {
    expect(proposeRules([], {}, [])).toEqual({
      total: 0,
      alreadyLog: 0,
      rules: [],
    });
  });
});

describe("the proposal: only prefixes MikroView reads back", () => {
  it("writes only prefixes MikroView reads back, and leaves out a rule no code names", () => {
    const table = [
      rule({
        ordinal: 0,
        chain: "forward",
        action: "jump",
        comment: "to wan-in",
        inInterface: "ether1",
        outInterface: "bridge",
      }),
      rule({
        ordinal: 1,
        chain: "input",
        action: "return",
        comment: "back",
        inInterface: "ether1",
      }),
      rule({
        ordinal: 2,
        chain: "input",
        action: "add-src-to-address-list",
        comment: "scanners",
        inInterface: "ether2",
      }),
      rule({
        ordinal: 3,
        chain: "forward",
        action: "tarpit",
        comment: "tarpit",
        inInterface: "ether3",
        outInterface: "bridge",
      }),
      rule({
        ordinal: 4,
        chain: "forward",
        action: "drop",
        comment: "guest",
        inInterface: "bridge-guest",
        outInterface: "bridge",
      }),
    ];
    const p = proposeRules(
      table,
      { 0: "L|to-wan-in|", 1: "L|back|", 2: "L|scanners|", 4: "D|guest|" },
      [],
    );
    expect(p.total).toBe(5);
    expect(p.rules.map((r) => r.ordinal)).toEqual([0, 1, 2, 4]);
    expect(p.rules.map((r) => r.prefix)).toEqual([
      "L|to-wan-in|",
      "L|back|",
      "L|scanners|",
      "D|guest|",
    ]);
    for (const r of p.rules)
      expect(logPrefixSlug(r.prefix)).toBe(r.prefix.slice(2, -1));
    const block = tagBlock(table, p.rules);
    expect(block).toContain(
      '/ip firewall filter set [find comment="back"] log=yes log-prefix="L|back|"',
    );
    expect(block).not.toContain("tarpit");
  });
});

describe("taggedInPush (A2-F7)", () => {
  it("is the enabled rules logging under the convention prefix, and nothing else", () => {
    const rules = [
      rule({ ordinal: 0, log: true, logPrefix: "A|in-ssh|" }),
      rule({ ordinal: 1, log: true, logPrefix: "fw-drop" }),
      rule({ ordinal: 2, log: false, logPrefix: "D|wan-in|" }),
      rule({ ordinal: 3, log: true, logPrefix: "D|wan-in|", disabled: true }),
      rule({ ordinal: 4, log: true, logPrefix: "" }),
      rule({ ordinal: 5, log: true, logPrefix: "D|drop|" }),
    ];
    expect(taggedInPush(rules).map((r) => r.ordinal)).toEqual([0, 5]);
  });
});

describe("the prefix", () => {
  it("does not propose a rule the server gave no prefix, or an empty one", () => {
    const table = [
      rule({ ordinal: 0, comment: "a", inInterface: "ether1" }),
      rule({ ordinal: 1, comment: "b", inInterface: "ether2" }),
      rule({ ordinal: 2, comment: "c", inInterface: "ether3" }),
    ];
    const p = proposeRules(table, { 0: "D|a|", 1: "" });
    expect(p.rules.map((r) => r.ordinal)).toEqual([0]);
    expect(p.rules.map((r) => r.prefix)).toEqual(["D|a|"]);
  });

  it("writes the given prefix into the block verbatim", () => {
    const table = [
      rule({ ordinal: 0, comment: "wan in", inInterface: "ether1" }),
    ];
    const p = proposeRules(table, { 0: "D|from-server|" });
    expect(tagBlock(table, p.rules)).toBe(
      '/ip firewall filter set [find comment="wan in"] log=yes log-prefix="D|from-server|"',
    );
  });

  it("also proposes a rule the server says to rename, which already wears the class prefix", () => {
    const table = [
      rule({
        ordinal: 0,
        comment: "wan in",
        inInterface: "ether1",
        log: true,
        logPrefix: "D|drop|",
      }),
      rule({
        ordinal: 1,
        comment: "ssh",
        action: "accept",
        inInterface: "ether2",
        log: true,
        logPrefix: "A|accept|",
      }),
      rule({
        ordinal: 2,
        comment: "mine",
        inInterface: "ether3",
        log: true,
        logPrefix: "D|mine|",
      }),
    ];
    const prefixes = { 0: "D|wan-in|", 1: "A|ssh|", 2: "D|mine|" };
    const p = proposeRules(table, prefixes, [0, 1]);
    expect(p.rules.map((r) => r.ordinal)).toEqual([0, 1]);
    expect(p.rules.map((r) => r.prefix)).toEqual(["D|wan-in|", "A|ssh|"]);
    expect(p.rules[0].why).toBe("shares its name with every drop rule");
    expect(p.rules[1].why).toBe("shares its name with every accept rule");
    expect(p.rules[0].action).toBe("drop");
  });

  it("does not propose a rule with a prefix of its own that is not in renames", () => {
    const table = [
      rule({
        ordinal: 0,
        comment: "wan in",
        inInterface: "ether1",
        log: true,
        logPrefix: "D|drop|",
      }),
      rule({
        ordinal: 1,
        comment: "mine",
        inInterface: "ether3",
        log: true,
        logPrefix: "D|mine|",
      }),
    ];
    const p = proposeRules(table, { 0: "D|wan-in|", 1: "D|mine|" }, [0]);
    expect(p.rules.map((r) => r.ordinal)).toEqual([0]);
  });
});

describe("the block", () => {
  it("addresses a rule by its comment when unique, by its id otherwise, quoted as RouterOS needs (#1627)", () => {
    const table = [
      { id: "*3", chain: "forward", action: "drop", comment: "same" },
      { id: "*1A", chain: "input", action: "accept", comment: "same" },
      { id: "*9", chain: "forward", action: "drop", comment: "" },
      {
        id: "*B",
        chain: "forward",
        action: "drop",
        comment: 'say "hi" $x \\ done',
      },
    ];
    expect(matcherFor(table, table[0])).toBe(
      '[find where .id=*3 chain="forward" action="drop"]',
    );
    expect(matcherFor(table, table[1])).toBe(
      '[find where .id=*1A chain="input" action="accept"]',
    );
    expect(matcherFor(table, table[2])).toBe(
      '[find where .id=*9 chain="forward" action="drop"]',
    );
    expect(matcherFor(table, table[3])).toBe(
      '[find comment="say \\"hi\\" \\$x \\\\ done"]',
    );
    expect(quoteScript("plain")).toBe('"plain"');
  });

  it("leaves out the action or chain the push did not send, and never fills in accept (#1627)", () => {
    const table = [
      { id: "*3", chain: "forward", action: "", comment: "" },
      { id: "*4", chain: "", action: "drop", comment: "" },
    ];
    expect(matcherFor(table, table[0])).toBe(
      '[find where .id=*3 chain="forward"]',
    );
    expect(matcherFor(table, table[1])).toBe(
      '[find where .id=*4 action="drop"]',
    );
  });

  it("escapes a chain or action as a comment is (#1627)", () => {
    const r = { id: "*3", chain: 'a"b\\c', action: "$x", comment: "" };
    expect(matcherFor([r], r)).toBe(
      '[find where .id=*3 chain="a\\"b\\\\c" action="\\$x"]',
    );
  });

  it("returns nothing for a rule with neither a unique comment nor an id (#1627)", () => {
    const table = [
      { chain: "forward", action: "drop", comment: "same" },
      { chain: "forward", action: "drop", comment: "same" },
      { chain: "forward", action: "drop", comment: "" },
      { id: "", chain: "forward", action: "drop", comment: "" },
    ];
    for (const r of table) expect(matcherFor(table, r)).toBe("");
    expect(
      matcherFor(table, {
        chain: "forward",
        action: "drop",
        comment: "unique",
        id: undefined,
      }),
    ).toBe('[find comment="unique"]');
  });

  it("leaves an unaddressable rule out of the block (#1627)", () => {
    const table = [
      { id: "*3", chain: "forward", action: "drop", comment: "" },
      { chain: "forward", action: "drop", comment: "" },
    ];
    const chosen = [
      {
        ordinal: 0,
        id: "*3",
        chain: "forward",
        action: "drop",
        comment: "",
        why: "w",
        prefix: "D|a|",
        boundaryKey: "k",
        renames: false,
      },
      {
        ordinal: 1,
        chain: "forward",
        action: "drop",
        comment: "",
        why: "w",
        prefix: "D|b|",
        boundaryKey: "k",
        renames: false,
      },
    ];
    expect(tagBlock(table, chosen)).toBe(
      '/ip firewall filter set [find where .id=*3 chain="forward" action="drop"] log=yes log-prefix="D|a|"',
    );
  });

  it("sets, never adds, one line per ticked rule in table order", () => {
    const p = proposeRules(
      TABLE,
      {
        3: "D|drop-everyth|",
        4: "D|drop-from-wa|",
        5: "A|port-forward|",
        6: "D|guest-lan|",
        7: "D|wg0-input|",
      },
      [],
    );
    const chosen = [p.rules[3], p.rules[0]];
    expect(tagBlock(TABLE, chosen)).toBe(
      [
        '/ip firewall filter set [find comment="drop everything else"] log=yes log-prefix="D|drop-everyth|"',
        '/ip firewall filter set [find comment="guest \\E2\\86\\92 LAN"] log=yes log-prefix="D|guest-lan|"',
      ].join("\n"),
    );
    expect(tagBlock(TABLE, [])).toBe("");
  });

  it("writes quotes, $, a backslash and a non-ASCII letter the way RouterOS does, in the tag and the undo (#1628)", () => {
    const comment = 'say "hi" $x \\ café';
    const prefix = "D|café|";
    const table = [rule({ ordinal: 0, comment })];
    const chosen = [
      {
        ordinal: 0,
        chain: "forward",
        action: "drop",
        comment,
        why: "w",
        prefix,
        boundaryKey: "k",
        renames: false,
      },
    ];
    expect(tagBlock(table, chosen)).toBe(
      '/ip firewall filter set [find comment="say \\"hi\\" \\$x \\\\ caf\\C3\\A9"] log=yes log-prefix="D|caf\\C3\\A9|"',
    );
    expect(undoBlock([prefix])).toBe(
      '/ip firewall filter set [find where !dynamic log-prefix="D|caf\\C3\\A9|"] log=no log-prefix=""',
    );
  });

  it("undoes the same rules by switching logging back off", () => {
    const p = proposeRules(
      TABLE,
      {
        3: "D|drop-everyth|",
        4: "D|drop-from-wa|",
        5: "A|port-forward|",
        6: "D|guest-lan|",
        7: "D|wg0-input|",
      },
      [],
    );
    expect(undoBlock([p.rules[1].prefix])).toBe(
      '/ip firewall filter set [find where !dynamic log-prefix="D|drop-from-wa|"] log=no log-prefix=""',
    );
  });

  it("finds each rule by its tag: one line per distinct tag, in first-seen order", () => {
    const line = (t: string) =>
      `/ip firewall filter set [find where !dynamic log-prefix="${t}"] log=no log-prefix=""`;
    expect(undoBlock(["D|b|", "A|a|", "D|b|", "A|a|"])).toBe(
      [line("D|b|"), line("A|a|")].join("\n"),
    );
  });

  it("is empty for no tags, and never writes a line for an empty tag", () => {
    expect(undoBlock([])).toBe("");
    expect(undoBlock([""])).toBe("");
    expect(undoBlock(["", "D|a|", ""])).toBe(
      '/ip firewall filter set [find where !dynamic log-prefix="D|a|"] log=no log-prefix=""',
    );
  });

  it("quotes a tag the way the rest of the block does, and never addresses a rule by number or comment", () => {
    const tag = 'D|a"b$c|';
    const text = undoBlock([tag, "D|plain|"]);
    expect(text).toContain(`log-prefix=${quoteScript(tag)}]`);
    expect(text).not.toContain("numbers=");
    expect(text).not.toContain("find comment=");
  });
});

// #1426 (A2-F12) break attempt, reshaped by #1529: the action arrives from
// the router's own text, so it can be anything, but the browser no longer
// decides anything about it. The server's `prefixes` map is the only source
// of a prefix: a rule it names is carried byte for byte, a rule it does not
// is skipped, and a rule that already logs is never re-tagged.
describe("the proposal carries the server's prefix and never builds one (#1426 A2-F12, #1529)", () => {
  const odd = [
    "constructor",
    "toString",
    "hasOwnProperty",
    "__proto__",
    "valueOf",
    "DROP",
    "Accept",
    "RETURN",
    "fasttrack",
    "tarpit",
    "unknown-action",
    "",
    " drop",
    "drop ",
    "accept\n",
  ];
  function oddTable(): RouterFilterRule[] {
    const table = odd.map((action, i) =>
      rule({
        ordinal: i,
        chain: "forward",
        action,
        comment: `r${i}`,
        inInterface: `if${i}`,
        outInterface: "bridge",
      }),
    );
    // a rule that already logs under its own convention prefix on a
    // boundary of its own, and one logging under a foreign prefix
    table.push(
      rule({
        ordinal: odd.length,
        chain: "input",
        action: "return",
        comment: "mine",
        inInterface: "ether9",
        log: true,
        logPrefix: "D|mine|",
      }),
    );
    table.push(
      rule({
        ordinal: odd.length + 1,
        chain: "input",
        action: "passthrough",
        comment: "theirs",
        inInterface: "ether8",
        log: true,
        logPrefix: "vendor-x",
      }),
    );
    return table;
  }
  const logging = { [odd.length]: "D|mine|", [odd.length + 1]: "vendor-x" };

  it("proposes nothing for a rule the server gave no prefix, whatever the action says", () => {
    const p = proposeRules(oddTable(), logging, []);
    expect(p.rules).toEqual([]);
  });

  it("proposes nothing when the server gives every odd rule an empty prefix", () => {
    const prefixes: Record<string, string> = { ...logging };
    odd.forEach((_, i) => (prefixes[i] = ""));
    expect(proposeRules(oddTable(), prefixes, []).rules).toEqual([]);
  });

  it("carries the server's prefix byte for byte, and builds none of its own", () => {
    const table = oddTable();
    const prefixes: Record<string, string> = { ...logging };
    odd.forEach((_, i) => (prefixes[i] = `L|r${i}|`));
    const p = proposeRules(table, prefixes, []);
    expect(p.rules.map((r) => r.ordinal)).toEqual(odd.map((_, i) => i));
    for (const r of p.rules) expect(r.prefix).toBe(prefixes[r.ordinal]);
    expect(tagBlock(table, p.rules)).toContain('log-prefix="L|r0|"');
  });
});

// #1577: with fasttrack on, RouterOS keeps a dynamic "special dummy rule to
// show fasttrack counters" first in the filter table. The push carries it
// (dynamic: true, read off a real 7.23.3 router), and `numbers=N` counts
// it. Since #1627 a rule is addressed by its own id, so the dummy's place
// in the table no longer matters.
describe("a dynamic rule in the pushed table (#1577)", () => {
  const dummy = rule({
    ordinal: 0,
    id: "*9",
    chain: "forward",
    action: "passthrough",
    comment: "special dummy rule to show fasttrack counters",
    dynamic: true,
  });
  const fasttrack = rule({
    ordinal: 1,
    id: "*B",
    chain: "forward",
    action: "fasttrack-connection",
    comment: "ft",
    connectionState: ["established", "related"],
  });
  const accept = rule({
    ordinal: 2,
    id: "*C",
    chain: "forward",
    action: "accept",
    comment: "after-ft",
    connectionState: ["established", "related"],
  });
  const drop = rule({
    ordinal: 3,
    id: "*D",
    chain: "input",
    action: "drop",
    comment: "last",
    inInterface: "ether1",
  });
  const TABLE_DYN: RouterFilterRule[] = [dummy, fasttrack, accept, drop];
  // The same table with no comments, so every matcher falls back to the id.
  const bare = TABLE_DYN.map((r) => ({ ...r, comment: "" }));

  it("never proposes the dynamic rule, even when the server hands it a prefix and a rename", () => {
    const p = proposeRules(
      TABLE_DYN,
      { 0: "A|special-dumm|", 3: "D|last|" },
      [0],
    );
    expect(p.rules.map((r) => r.ordinal)).not.toContain(0);
    expect(p.rules.map((r) => r.ordinal)).toEqual([3]);
  });

  it("still proposes the real rules after it, by their own ids", () => {
    const p = proposeRules(bare, { 3: "D|last|" }, []);
    expect(p.rules.map((r) => r.ordinal)).toEqual([3]);
    expect(tagBlock(bare, p.rules)).toBe(
      '/ip firewall filter set [find where .id=*D chain="input" action="drop"] log=yes log-prefix="D|last|"',
    );
  });

  it("addresses each real rule by its own id, never the dummy's", () => {
    expect(matcherFor(bare, bare[1])).toBe(
      '[find where .id=*B chain="forward" action="fasttrack-connection"]',
    );
    expect(matcherFor(bare, bare[2])).toBe(
      '[find where .id=*C chain="forward" action="accept"]',
    );
    expect(matcherFor(bare, bare[3])).toBe(
      '[find where .id=*D chain="input" action="drop"]',
    );
  });

  it("addresses a comment-carrying real rule by its comment, and never by the dummy's position", () => {
    expect(matcherFor(TABLE_DYN, accept)).toBe('[find comment="after-ft"]');
  });

  it("does not let the dummy's comment make a real rule's comment look unique", () => {
    // A real rule sharing the dummy's comment is not addressable by it:
    // `find comment=` would also hit the builtin row.
    const twin = rule({
      ordinal: 4,
      id: "*E",
      chain: "input",
      action: "drop",
      comment: "special dummy rule to show fasttrack counters",
    });
    expect(matcherFor([...TABLE_DYN, twin], twin)).toBe(
      '[find where .id=*E chain="input" action="drop"]',
    );
  });
});

describe("the proposal carries each rule's id (#1627)", () => {
  it("sets TuneRule.id from the push, and leaves it unset for a rule the push sent none for", () => {
    const table = [
      rule({
        ordinal: 0,
        id: "*3",
        chain: "input",
        action: "drop",
        comment: "",
        inInterface: "ether1",
      }),
      rule({
        ordinal: 1,
        chain: "input",
        action: "drop",
        comment: "",
        inInterface: "ether2",
      }),
    ];
    const p = proposeRules(table, { 0: "D|a|", 1: "D|b|" }, []);
    expect(p.rules.map((r) => r.id)).toEqual(["*3", undefined]);
  });
});
