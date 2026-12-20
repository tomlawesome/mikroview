// SPDX-License-Identifier: AGPL-3.0-only
//
// #1697 (Glass step 13a, "Stream's small parts"): the neutral hooks Stream gains so a scene can show a selected row, a
// lane dot, filter tokens and a whisper end dot. Written from the step's specification alone. Nothing here is Glass:
// every theme gets the markup, Atlas II shows none of it.
//
// Names the builder provides:
//   EventRow    prop `selected?: boolean` (default false) -> class `selected` on the `.row`;
//               in the Device cell (`.cell.device`) one `span.lane-dot[data-lane][aria-hidden="true"]`, data-lane the
//               lane name `lan` | `srv` | `guest` | `iot` of the observed boundary the row's event matches
//               (boundaryMatcher(fallState.boundaries) on chain, in/out interface, ruleLabel; laneColors' `--lane-<name>`);
//               absent when no boundary matches or the matched one is not observed.
//   FilterBar   each `.chip` holds `span.chip-label` (the label) and `span.chip-colon` (":") before the `em`.
//   Whisper     `.wsvg` has class `flat` when every bucket's total is zero; `circle.wend` is the newest point of the
//               curve (the cx, cy of the polyline's last point) when the curve is not flat.
//   Stylesheets EventRow's `.lane-dot` and Whisper's `.wend` are `display: none` in the component's own base style.
// jsdom applies no component stylesheet, so the "hidden" claims are read from the source, and the live script
// (scripts/live-glass-stream-parts.mjs) proves them in a browser.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  if (!window.matchMedia) {
    window.matchMedia = (query: string) =>
      ({
        matches: false,
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      }) as unknown as MediaQueryList;
  }
});
vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
);

import { cleanup, render, screen } from "@testing-library/svelte";
import { fireEvent } from "@testing-library/dom";
import { flushSync } from "svelte";
import { appState } from "../lib/state.svelte";
import { fallState, boundariesFromRules } from "../lib/fall.svelte";
import { whisperState } from "../lib/whisper.svelte";
import { groupModeState } from "../lib/groupMode.svelte";
import { flagsState } from "../lib/flags.svelte";
import { COLUMNS, columnState } from "../lib/columns.svelte";
import { emptyFilters, type ClientEvent, type Stats, type TimeBucket } from "../lib/types";
import { clientEvent, statsExtras } from "../lib/testing/fixtures";
import eventRowSource from "./EventRow.svelte?raw";
import whisperSource from "./Whisper.svelte?raw";

const { default: EventRow } = await import("./EventRow.svelte");
const { default: FilterBar } = await import("./FilterBar.svelte");
const { default: Whisper } = await import("./Whisper.svelte");
const { default: LiveTable } = await import("./LiveTable.svelte");

// four observed boundaries, one per lane, and one that is dark (no rule of it logs)
const RULES = [
  { chain: "forward", inInterface: "br-lan", outInterface: "ether1", srcAddressList: "lan", log: true },
  { chain: "forward", inInterface: "br-srv", outInterface: "ether1", srcAddressList: "srv", log: true },
  { chain: "forward", inInterface: "br-guest", outInterface: "ether1", srcAddressList: "guest", log: true },
  { chain: "forward", inInterface: "br-iot", outInterface: "ether1", srcAddressList: "iot", log: true },
  { chain: "forward", inInterface: "br-dark", outInterface: "ether1", srcAddressList: "", log: false },
];
const ev = (over: Partial<ClientEvent> = {}): ClientEvent =>
  clientEvent({
    id: Math.floor(Math.random() * 1e9),
    deviceId: "router1",
    chain: "forward",
    inInterface: "br-lan",
    outInterface: "ether1",
    ruleLabel: "",
    sourceIp: "198.51.100.7",
    action: "accept",
    ...over,
  });
const dotOf = (row: Element) => row.querySelector(".cell.device .lane-dot");

beforeEach(() => {
  fallState.boundaries = boundariesFromRules(RULES, true);
  appState.autoscroll = true;
  appState.paused = false;
  appState.events = [];
  appState.filters = emptyFilters();
  appState.frozenPool = null;
  appState.fetchFailed = false;
  appState.initialLoadDone = true;
  appState.devices = [];
  appState.wipedAt = null;
  appState.stats = null;
  whisperState.fenceRange = null;
  whisperState.seekMs = null;
  groupModeState.enabled = false;
  flagsState.list = [];
  columnState.visible = Object.fromEntries(COLUMNS.map((c) => [c.key, true]));
});
afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  fallState.boundaries = [];
});

describe("EventRow: the selected row", () => {
  it("has the class `selected` when it is the chosen one, and not otherwise", () => {
    const a = render(EventRow, { event: ev(), deviceName: "r1", selected: true });
    expect(a.container.querySelector(".row")?.classList.contains("selected")).toBe(true);
    cleanup();
    const b = render(EventRow, { event: ev(), deviceName: "r1", selected: false });
    expect(b.container.querySelector(".row")?.classList.contains("selected")).toBe(false);
    cleanup();
    const c = render(EventRow, { event: ev(), deviceName: "r1" });
    expect(c.container.querySelector(".row")?.classList.contains("selected")).toBe(false);
  });

  it("keeps every other class of the row when it is selected", () => {
    const plain = render(EventRow, { event: ev({ id: 1 }), deviceName: "r1", banded: true });
    const was = [...plain.container.querySelector(".row")!.classList].sort();
    cleanup();
    const sel = render(EventRow, { event: ev({ id: 1 }), deviceName: "r1", banded: true, selected: true });
    const now = [...sel.container.querySelector(".row")!.classList].sort();
    expect(now).toEqual([...was, "selected"].sort());
  });
});

describe("EventRow: the lane dot", () => {
  it.each([
    ["br-lan", "lan"],
    ["br-srv", "srv"],
    ["br-guest", "guest"],
    ["br-iot", "iot"],
  ])("a row crossing %s has one dot in the Device cell, data-lane %s, aria-hidden", (inIf, lane) => {
    const { container } = render(EventRow, { event: ev({ inInterface: inIf }), deviceName: "r1" });
    const dots = container.querySelectorAll(".row .cell.device .lane-dot");
    expect(dots).toHaveLength(1);
    expect(dots[0].getAttribute("data-lane")).toBe(lane);
    expect(dots[0].getAttribute("aria-hidden")).toBe("true");
    expect(container.querySelectorAll(".lane-dot")).toHaveLength(1);
  });

  it("is an empty element: no text for a reader, and the device name is still the filter button", () => {
    const { container } = render(EventRow, { event: ev(), deviceName: "r1" });
    expect(dotOf(container)?.textContent).toBe("");
    expect(container.querySelector(".cell.device .device-btn")?.textContent?.trim()).toBe("r1");
  });

  it("is absent when no boundary matches the row", () => {
    const { container } = render(EventRow, {
      event: ev({ chain: "input", inInterface: "ether9", outInterface: "" }),
      deviceName: "r1",
    });
    expect(container.querySelector(".row")).not.toBeNull();
    expect(container.querySelector(".lane-dot")).toBeNull();
  });

  it("is absent when the matched boundary is not observed (dark)", () => {
    const { container } = render(EventRow, { event: ev({ inInterface: "br-dark" }), deviceName: "r1" });
    expect(container.querySelector(".row")).not.toBeNull();
    expect(container.querySelector(".lane-dot")).toBeNull();
  });

  it("is absent when no boundary is known at all", () => {
    fallState.boundaries = [];
    const { container } = render(EventRow, { event: ev(), deviceName: "r1" });
    expect(container.querySelector(".row")).not.toBeNull();
    expect(container.querySelector(".lane-dot")).toBeNull();
  });

  it("a log-prefix slug that names a boundary outright decides the lane, as the fall's own matcher does", () => {
    fallState.boundaries = boundariesFromRules(
      [
        { chain: "forward", inInterface: "br-lan", outInterface: "ether1", srcAddressList: "lan", log: true },
        {
          chain: "forward",
          inInterface: "br-srv",
          outInterface: "ether1",
          srcAddressList: "srv",
          log: true,
          logPrefix: "A|srv-out|",
        },
      ],
      true,
    );
    const { container } = render(EventRow, {
      event: ev({ inInterface: "br-lan", ruleLabel: "srv-out" }),
      deviceName: "r1",
    });
    expect(dotOf(container)?.getAttribute("data-lane")).toBe("srv");
  });

  it("has no inline style (the lane colour is the stylesheet's, from data-lane)", () => {
    const { container } = render(EventRow, { event: ev(), deviceName: "r1" });
    expect(dotOf(container)?.getAttribute("style")).toBeNull();
  });

  it("in a LiveTable, each row gets the dot of its own lane, and an unmatched row none", () => {
    appState.events = [
      ev({ id: 1, inInterface: "br-lan" }),
      ev({ id: 2, inInterface: "br-srv" }),
      ev({ id: 3, inInterface: "br-guest" }),
      ev({ id: 4, inInterface: "br-iot" }),
      ev({ id: 5, chain: "input", inInterface: "ether9", outInterface: "" }),
    ];
    const { container } = render(LiveTable);
    flushSync();
    const lanes = [...container.querySelectorAll(".row")].map(
      (r) => dotOf(r)?.getAttribute("data-lane") ?? "none",
    );
    expect(lanes.sort()).toEqual(["guest", "iot", "lan", "none", "srv"]);
  });

  it("is hidden in the component's base stylesheet, outside any theme selector (so Atlas II's column keeps its width)", () => {
    const style = eventRowSource.slice(eventRowSource.lastIndexOf("<style"));
    const m = /(^|[}\s])\.lane-dot\s*\{([^}]*)\}/.exec(style);
    expect(m, "a base rule for .lane-dot").not.toBeNull();
    expect(m![2]).toMatch(/display\s*:\s*none/);
    expect(style).not.toMatch(/data-theme[^{]*\.lane-dot/);
  });
});

describe("FilterBar: the chip's label and colon each in a span", () => {
  it("one term: `.chip-label` holds the label, `.chip-colon` the colon, then the em, same text as before", () => {
    appState.filters = { ...emptyFilters(), action: "drop" };
    render(FilterBar);
    flushSync();
    const chip = document.querySelector(".chip:not(.pending)")!;
    expect(chip.querySelector(":scope > span.chip-key > span.chip-label")?.textContent).toBe("action");
    expect(chip.querySelector(":scope > span.chip-key > span.chip-colon")?.textContent).toBe(":");
    expect(chip.querySelector(":scope > em")?.textContent).toBe("drop");
    // Svelte's scoping hash (svelte-*) is not part of the spec: compare by class membership
    const [first, second, third] = [...chip.children];
    expect(first.classList.contains("chip-key")).toBe(true);
    expect(second.tagName).toBe("EM");
    expect(third.classList.contains("chip-x")).toBe(true);
    // the chip is inline-flex with a gap: label and colon share one flex item, so it has the flex items it had
    // before the split (the text "action:", the em, the remover) and Atlas II reads "action: drop", not "action : drop"
    expect(chip.children.length).toBe(3);
    expect(first.textContent).toBe("action:");
    // the text a reader gets is what it was: label:value, then the remover's glyph
    expect(chip.textContent?.replace(/\s+/g, "")).toBe("action:drop⌫");
  });

  it("each chip of several has the spans", () => {
    appState.filters = { ...emptyFilters(), action: "drop", port: "445", chain: "forward" };
    render(FilterBar);
    flushSync();
    const chips = [...document.querySelectorAll(".chip:not(.pending)")];
    expect(chips.length).toBe(3);
    for (const c of chips) {
      expect(c.querySelectorAll(":scope > .chip-key > .chip-label")).toHaveLength(1);
      expect(c.querySelectorAll(":scope > .chip-key > .chip-colon")).toHaveLength(1);
    }
    expect(chips.map((c) => c.querySelector(".chip-label")?.textContent).sort()).toEqual(["action", "chain", "port"]);
  });

  it("the remover keeps its label and still clears just that term", async () => {
    appState.filters = { ...emptyFilters(), action: "drop", port: "445" };
    render(FilterBar);
    flushSync();
    const x = screen.getByRole("button", { name: "Remove the port filter" });
    expect(x.getAttribute("title")).toBe("drop this term");
    await fireEvent.click(x);
    flushSync();
    expect(appState.filters.port).toBe("");
    expect(appState.filters.action).toBe("drop");
  });
});

describe("Whisper: the flat line and the end dot", () => {
  const MIN = 60_000;
  const BASE = new Date("2026-01-01T00:00:00.000Z").getTime();
  const bucket = (i: number, n: number): TimeBucket => ({
    time: new Date(BASE + i * MIN).toISOString(),
    byAction: n ? { accept: n } : {},
  });
  function setSeries(counts: number[]) {
    const timeSeries = counts.map((n, i) => bucket(i, n));
    appState.stats = {
      ...statsExtras(),
      total: counts.reduce((a, b) => a + b, 0),
      byAction: {},
      topRules: [],
      timeSeries,
      eventsPerSecond: 0,
      capacity: 1000,
      count: 0,
      windowSeconds: 900,
      oldestHeld: null,
      connectedClients: 0,
    } as Stats;
  }
  const svg = () => document.querySelector(".wsvg")!;
  const pts = () =>
    (svg().querySelector("polyline.wline")!.getAttribute("points") ?? "")
      .trim()
      .split(/\s+/)
      .map((p) => p.split(",").map(Number));

  it("every bucket zero: `.wsvg` has class `flat`", () => {
    setSeries([0, 0, 0, 0, 0]);
    render(Whisper);
    flushSync();
    expect(svg().classList.contains("flat")).toBe(true);
    expect(svg().querySelector("polyline.wline")).not.toBeNull();
  });

  it("any traffic in any bucket: no `flat`", () => {
    setSeries([0, 0, 3, 0, 0]);
    render(Whisper);
    flushSync();
    expect(svg().classList.contains("flat")).toBe(false);
  });

  it("a bucket of zero in only the newest slot is not flat", () => {
    setSeries([4, 1, 0]);
    render(Whisper);
    flushSync();
    expect(svg().classList.contains("flat")).toBe(false);
  });

  it("with traffic: one `circle.wend` at the newest point of the curve", () => {
    setSeries([1, 2, 5, 3, 4]);
    render(Whisper);
    flushSync();
    const ends = svg().querySelectorAll("circle.wend");
    expect(ends).toHaveLength(1);
    const [x, y] = pts()[pts().length - 1];
    expect(Number(ends[0].getAttribute("cx"))).toBeCloseTo(x, 3);
    expect(Number(ends[0].getAttribute("cy"))).toBeCloseTo(y, 3);
    expect(ends[0].getAttribute("r")).not.toBeNull();
  });

  it("the end dot moves with the newest bucket", () => {
    setSeries([1, 2, 5, 3, 1]);
    render(Whisper);
    flushSync();
    const first = Number(svg().querySelector("circle.wend")!.getAttribute("cy"));
    setSeries([1, 2, 5, 3, 5]);
    flushSync();
    expect(Number(svg().querySelector("circle.wend")!.getAttribute("cy"))).toBeLessThan(first);
  });

  it("flat: the end dot is still in the markup (at the newest point) and the base stylesheet hides it", () => {
    setSeries([0, 0, 0, 0, 0]);
    render(Whisper);
    flushSync();
    expect(svg().querySelectorAll("circle.wend")).toHaveLength(1);
    const style = whisperSource.slice(whisperSource.lastIndexOf("<style"));
    expect(style, "a base rule hiding .wend when .wsvg is flat").toMatch(
      /\.wsvg\.flat\s+\.wend\s*\{[^}]*display\s*:\s*none/,
    );
  });

  it("the end dot is hidden in the component's base stylesheet, outside any theme selector", () => {
    const style = whisperSource.slice(whisperSource.lastIndexOf("<style"));
    // a rule whose selector list holds the bare `.wend` (not `.wsvg.flat .wend`, which hides it only when flat)
    const rules = [...style.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)];
    const base = rules.filter((r) => r[1].split(",").some((sel) => sel.trim() === ".wend"));
    expect(base.length, "a base rule for .wend").toBeGreaterThan(0);
    expect(base.some((r) => /display\s*:\s*none/.test(r[2]))).toBe(true);
    expect(style).not.toMatch(/data-theme[^{]*\.wend/);
  });

  it("the slider's role, label, range and keys are unchanged, flat or not", async () => {
    const label =
      "Event rate curve — click to seek, drag to fence a range; arrow keys move the cursor, Enter marks a fence edge, Escape clears the fence";
    for (const counts of [[0, 0, 0, 0, 0], [1, 2, 3, 4, 5]]) {
      setSeries(counts);
      render(Whisper);
      flushSync();
      const el = svg();
      expect(el.getAttribute("role")).toBe("slider");
      expect(el.getAttribute("aria-label")).toBe(label);
      expect(el.getAttribute("tabindex")).toBe("0");
      expect(el.getAttribute("aria-valuemin")).toBe("0");
      expect(el.getAttribute("aria-valuemax")).toBe("4");
      expect(el.getAttribute("aria-valuenow")).toBe("4");
      await fireEvent.keyDown(el, { key: "ArrowLeft" });
      flushSync();
      expect(el.getAttribute("aria-valuenow")).toBe("3");
      expect(el.querySelector("circle.wend")?.getAttribute("aria-label") ?? null).toBeNull();
      cleanup();
    }
  });

  it("the end dot is decoration: not a tab stop, no role, no name", () => {
    setSeries([1, 2, 3, 4, 5]);
    render(Whisper);
    flushSync();
    const dot = svg().querySelector("circle.wend")!;
    for (const a of ["tabindex", "role", "aria-label", "title"]) expect(dot.getAttribute(a), a).toBeNull();
  });
});
