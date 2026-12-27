// SPDX-License-Identifier: AGPL-3.0-only
//
// The way in, and the way out (#1386): the decisions and the helpers a
// jsdom can prove. The six beats themselves are canvas frames, checked
// by eye against round-15's shots and by the live check.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { journey, mix, patterns, reducedMotion, rgb, strike } from "./wizardJourney";
import { CROSSFADE_MS, wizardJourney } from "./wizardJourney.svelte";
import { wizardState } from "./wizard.svelte";
import { appState } from "./state.svelte";
import { authState } from "./auth.svelte";
import type { SetupStatus } from "./types";

function status(): SetupStatus {
  return {
    instance: {
      tlsEnabled: true,
      hosts: ["localhost"],
      syslogPort: ":6514",
      syslogEnabled: true,
      address: "",
      addressCandidates: [],
      backupTransport: "sftp",
    },
    sources: [],
    devices: [],
    pushKinds: [],
    marks: [],
    witnesses: [],
  } as unknown as SetupStatus;
}

describe("the tube: how a letter fails", () => {
  it("every pattern ends by handing the letter back plain", () => {
    for (const kind of Object.keys(patterns)) {
      const seq = patterns[kind]();
      expect(seq.length).toBeGreaterThan(0);
      expect(seq[seq.length - 1]).toEqual([0, "plain"]);
      for (const [ms, st] of seq) {
        expect(ms).toBeGreaterThanOrEqual(0);
        expect(["lit", "dark", "plain"]).toContain(st);
      }
    }
  });

  it("a stutter is lit, dark, lit, dark, lit, then plain", () => {
    expect(patterns.stutter().map(([, st]) => st)).toEqual([
      "lit",
      "dark",
      "lit",
      "dark",
      "lit",
      "plain",
    ]);
  });
});

describe("the inks", () => {
  it("reads three- and six-digit hex tokens", () => {
    expect(rgb("#ffcc00")).toEqual([255, 204, 0]);
    expect(rgb("#fc0")).toEqual([255, 204, 0]);
    expect(rgb("")).toEqual([0, 0, 0]);
  });

  it("glides between two inks rather than snapping", () => {
    expect(mix([0, 0, 0], [100, 200, 50], 0)).toBe("rgb(0,0,0)");
    expect(mix([0, 0, 0], [100, 200, 50], 0.5)).toBe("rgb(50,100,25)");
    expect(mix([0, 0, 0], [100, 200, 50], 1)).toBe("rgb(100,200,50)");
  });
});

describe("the groups strike on like a tube", () => {
  it("staggers each element by the gap through the CSSOM, never a style attribute", () => {
    vi.useFakeTimers();
    const els = [0, 1, 2].map(() => document.createElement("li"));
    strike(els, 90);
    expect(els.map((el) => el.style.animationDelay)).toEqual([
      "0ms",
      "90ms",
      "180ms",
    ]);
    expect(els.every((el) => el.classList.contains("strike"))).toBe(true);
    vi.advanceTimersByTime(1500);
    expect(els.map((el) => el.style.animationDelay)).toEqual(["", "", ""]);
    vi.useRealTimers();
  });

  it("reads the reduced-motion preference without throwing where matchMedia is absent", () => {
    const had = window.matchMedia;
    // @ts-expect-error -- jsdom may not define it; the helper must cope
    delete window.matchMedia;
    expect(reducedMotion()).toBe(false);
    window.matchMedia = had;
  });
});

describe("the way in decides once the shell has loaded", () => {
  beforeEach(() => {
    wizardJourney.end();
    wizardState.close();
    wizardState.reset();
    appState.devices = [];
    // The wizard is an admin's: decide() launches it for no one else
    // (#1573 moved that gate here from signedIn()).
    authState.role = "admin";
    window.matchMedia = vi
      .fn()
      .mockReturnValue({
        matches: false,
      }) as unknown as typeof window.matchMedia;
  });

  it("does nothing without an Enter at the door", () => {
    expect(wizardJourney.decide()).toBe("release");
    expect(wizardJourney.active).toBe(false);
    expect(wizardState.open).toBe(false);
  });

  // #1573: the way in plays on every sign-in. Where the wizard is not
  // due it plays onto the app, so the door stays held until its swap.
  it("plays onto the app when the wizard would not launch (a router already sends)", () => {
    wizardJourney.enter();
    expect(wizardJourney.holdDoor).toBe(true);
    appState.devices = [{ id: "rb", name: "rb" } as never];
    wizardState.status = status();
    expect(wizardJourney.decide()).toBe("app");
    expect(wizardJourney.holdDoor).toBe(true);
    expect(wizardJourney.phase).toBe("in");
    expect(wizardState.open).toBe(false);
  });

  it("launches the wizard and plays when a first admin has no router sending", () => {
    wizardJourney.enter();
    wizardState.status = status();
    expect(wizardJourney.decide()).toBe("play");
    expect(wizardJourney.phase).toBe("in");
    expect(wizardState.open).toBe(true);
    // the slot is spent: the ordinary rule will not reopen it
    wizardState.close();
    wizardState.maybeAutoLaunch(false);
    expect(wizardState.open).toBe(false);
  });

  it("never launches the wizard for a non-admin, though no router is sending", () => {
    // Same state as the first-admin launch above, but a viewer: the
    // ledger is readable by every account, so only the role keeps it shut.
    authState.role = "viewer";
    wizardJourney.enter();
    wizardState.status = status();
    expect(wizardJourney.decide()).toBe("app");
    expect(wizardState.open).toBe(false);
    // and the slot was not spent on the way past
    authState.role = "admin";
    wizardState.maybeAutoLaunch(false);
    expect(wizardState.open).toBe(true);
  });

  it("under reduced motion launches without the journey and crossfades the door down", () => {
    // DESIGN.md: "both journeys are a short crossfade". The wizard
    // mounts under the held door, the door fades over it for
    // CROSSFADE_MS (journey.css reads `journey-fade` off <body>), then
    // comes down. It used to come down outright -- a cut, not a fade.
    vi.useFakeTimers();
    window.matchMedia = vi
      .fn()
      .mockReturnValue({
        matches: true,
      }) as unknown as typeof window.matchMedia;
    wizardJourney.enter();
    wizardState.status = status();
    expect(wizardJourney.decide()).toBe("release");
    expect(wizardJourney.active).toBe(false);
    expect(wizardState.open).toBe(true);
    expect(wizardJourney.holdDoor).toBe(true);
    expect(document.body.classList.contains("journey-fade")).toBe(true);
    vi.advanceTimersByTime(CROSSFADE_MS - 1);
    expect(wizardJourney.holdDoor).toBe(true);
    vi.advanceTimersByTime(1);
    expect(wizardJourney.holdDoor).toBe(false);
    expect(document.body.classList.contains("journey-fade")).toBe(false);
    vi.useRealTimers();
  });

  it("a second Enter while a journey runs is ignored", () => {
    wizardJourney.begin("out");
    wizardJourney.enter();
    expect(wizardJourney.pending).toBe(false);
    expect(wizardJourney.holdDoor).toBe(false);
  });
});

describe("the way out", () => {
  it("reports it cannot play without a mounted canvas, so Finish hands over outright", () => {
    wizardJourney.end();
    wizardJourney.wayOutHandler = null;
    const swap = vi.fn();
    const after = vi.fn();
    expect(wizardJourney.wayOut(swap, after)).toBe(false);
    expect(swap).not.toHaveBeenCalled();
    expect(after).not.toHaveBeenCalled();
  });

  it("defers to the mounted handler when there is one", () => {
    wizardJourney.end();
    window.matchMedia = vi
      .fn()
      .mockReturnValue({
        matches: false,
      }) as unknown as typeof window.matchMedia;
    const handler = vi.fn().mockReturnValue(true);
    wizardJourney.wayOutHandler = handler;
    const swap = vi.fn();
    const after = vi.fn();
    expect(wizardJourney.wayOut(swap, after)).toBe(true);
    expect(handler).toHaveBeenCalledWith(swap, after);
    wizardJourney.wayOutHandler = null;
  });

  it("under reduced motion crossfades the wizard over the fall, then hands over", () => {
    // The same short crossfade as the way in: the wizard page fades
    // (journey.css, `journey-fade`) for CROSSFADE_MS, then the swap and
    // the tour's offer. It used to return false, and Finish cut
    // straight to the fall.
    vi.useFakeTimers();
    wizardJourney.end();
    window.matchMedia = vi
      .fn()
      .mockReturnValue({
        matches: true,
      }) as unknown as typeof window.matchMedia;
    const handler = vi.fn().mockReturnValue(true);
    wizardJourney.wayOutHandler = handler;
    const swap = vi.fn();
    const after = vi.fn();
    expect(wizardJourney.wayOut(swap, after)).toBe(true);
    expect(handler).not.toHaveBeenCalled();
    expect(document.body.classList.contains("journey-fade")).toBe(true);
    expect(swap).not.toHaveBeenCalled();
    vi.advanceTimersByTime(CROSSFADE_MS);
    expect(document.body.classList.contains("journey-fade")).toBe(false);
    expect(swap).toHaveBeenCalledTimes(1);
    expect(after).toHaveBeenCalledTimes(1);
    wizardJourney.wayOutHandler = null;
    vi.useRealTimers();
  });
});

// A 2D context that accepts every call and every property, so the six
// beats can run their real frame loop under jsdom. What is asserted is
// the clock the design fixes, not the pixels: the page swaps once under
// the cover, the box lands after it, the letters strike during the
// swell, the groups arrive on time, and the way out is 3/4 speed.
function fakeContext(): CanvasRenderingContext2D {
  const store: Record<string | symbol, unknown> = {};
  const gradient = { addColorStop: () => {} };
  return new Proxy(store, {
    get: (t, p) => (p in t ? t[p] : p === "createLinearGradient" || p === "createRadialGradient" ? () => gradient : () => {}),
    set: (t, p, v) => {
      t[p] = v;
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
}

function rideEl(): HTMLElement {
  const letter = (c: string) => {
    const l = document.createElement("span");
    l.className = "l";
    l.textContent = c;
    return l;
  };
  const el = document.createElement("div");
  const wm = document.createElement("span");
  wm.className = "wm";
  const em = document.createElement("em");
  em.append(letter("V"));
  wm.append(letter("M"), letter("I"), em);
  el.append(wm);
  document.body.appendChild(el);
  return el;
}

// Thousands of real frames on a fake clock: slow under coverage
// instrumentation, so these carry their own time limit.
describe("the six beats run on one clock", { timeout: 30000 }, () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "requestAnimationFrame", "performance"] });
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => fakeContext() as never);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  function play(scale?: number) {
    const log: [string, number][] = [];
    const at = (name: string) => () => log.push([name, performance.now()]);
    const ride = rideEl();
    const rect = (x: number, y: number) => ({ left: x, top: y, width: 120, height: 30, right: x + 120, bottom: y + 30, x, y, toJSON() {} }) as DOMRect;
    const started = journey({
      canvas: document.createElement("canvas"),
      ride,
      from: rect(400, 300),
      to: rect(20, 10),
      D: 600,
      scale,
      slide: () => {},
      swap: at("swap"),
      groups: [
        [4350, at("bar")],
        [5350, at("rows")],
      ],
      landed: at("landed"),
      done: at("done"),
    });
    return { started, log, ride };
  }

  it("swaps the page under the cover, lands the box, then finishes", () => {
    const { started, log, ride } = play();
    expect(started).toBe(true);

    // The sign strikes during the swell (1.1-2.6s): stepped frame by
    // frame, since a struck letter flickers back to plain at random.
    let struck = false;
    for (let t = 0; t < 2600; t += 16) {
      vi.advanceTimersByTime(16);
      if (t > 1100 && ride.querySelector(".l.lit")) struck = true;
    }
    expect(struck).toBe(true);

    vi.advanceTimersByTime(9000);
    const names = log.map(([n]) => n);
    expect(names.filter((n) => n === "swap")).toHaveLength(1);
    expect(names.filter((n) => n === "landed")).toHaveLength(1);
    expect(names.filter((n) => n === "done")).toHaveLength(1);
    expect(names.indexOf("swap")).toBeLessThan(names.indexOf("landed"));
    expect(ride.classList.contains("landed")).toBe(true);
    expect(ride.style.transform).toMatch(/^translate\(/);

    const when = Object.fromEntries(log);
    expect(when.swap).toBeGreaterThanOrEqual(2200);
    expect(when.landed).toBeGreaterThanOrEqual(4800);
    expect(when.bar).toBe(4350);
    expect(when.rows).toBe(5350);
  });

  it("plays the way out at three-quarters speed", () => {
    const { log } = play(0.75);
    vi.advanceTimersByTime(12000);
    const when = Object.fromEntries(log);
    expect(when.bar).toBeCloseTo(4350 * 0.75, -1);
    expect(when.landed).toBeGreaterThanOrEqual(4800 * 0.75);
    expect(when.landed).toBeLessThan(4800);
    expect(when.done).toBeDefined();
  });

  // #1631: a browser may draw no frame for seconds (a busy machine, a
  // hidden tab). requestAnimationFrame is driven by hand here, because
  // the fake timers cannot skip a gap: between two frames the callback
  // is simply not called, and then it is called with the later clock.
  describe("a stalled browser still swaps exactly once, under the cover (#1631)", () => {
    let queue: FrameRequestCallback[] = [];
    let now = 0;

    beforeEach(() => {
      queue = [];
      now = performance.now();
      const raf = (cb: FrameRequestCallback) => {
        queue.push(cb);
        return queue.length;
      };
      vi.stubGlobal("requestAnimationFrame", raf);
      window.requestAnimationFrame = raf;
    });

    afterEach(() => {
      vi.unstubAllGlobals();
    });

    // One drawn frame at `to` ms after the start: the clock moves, then
    // every callback waiting for a frame is called with that clock.
    function frame(origin: number, to: number) {
      vi.advanceTimersByTime(origin + to - performance.now());
      const due = queue;
      queue = [];
      for (const cb of due) cb(performance.now());
    }

    // Frames every 16 ms up to `stopAt`, none until `resumeAt`, then
    // every 16 ms again until well after the animation is over.
    function runWithStall(scale: number, stopAt: number, resumeAt: number) {
      const origin = now;
      const run = play(scale);
      expect(run.started).toBe(true);
      const t = (ms: number) => ms * scale;
      let at = 16;
      for (; t(at) <= t(stopAt); at += 16) frame(origin, t(at));
      frame(origin, t(resumeAt));
      for (let k = 1; k <= 1500; k++) frame(origin, t(resumeAt) + k * 16);
      return { ...run, origin };
    }

    const order = (log: [string, number][]) => log.map(([n]) => n);

    for (const scale of [1, 0.75]) {
      for (const resumeAt of [4000, 5000, 20000]) {
        it(`at scale ${scale}, frames stopping at 1500 ms and resuming at ${resumeAt} ms: one swap, before landed and done`, () => {
          const { log } = runWithStall(scale, 1500, resumeAt);
          const names = order(log);
          expect(names.filter((n) => n === "swap")).toHaveLength(1);
          expect(names.filter((n) => n === "landed")).toHaveLength(1);
          expect(names.filter((n) => n === "done")).toHaveLength(1);
          expect(names.indexOf("swap")).toBeLessThan(names.indexOf("landed"));
          expect(names.indexOf("swap")).toBeLessThan(names.indexOf("done"));
        });
      }

      it(`at scale ${scale}, a stall that ended before the swap moment does not bring the swap forward`, () => {
        const { log, origin } = runWithStall(scale, 1000, 2000);
        const swaps = log.filter(([n]) => n === "swap");
        expect(swaps).toHaveLength(1);
        expect(swaps[0][1] - origin).toBeGreaterThanOrEqual(2200 * scale);
        expect(order(log).indexOf("swap")).toBeLessThan(order(log).indexOf("landed"));
      });

      it(`at scale ${scale}, frames at the normal rate swap between 2200 and 2600 ms (scaled)`, () => {
        const origin = now;
        const { log } = play(scale);
        for (let ms = 16; ms <= 12000; ms += 16) frame(origin, ms);
        const swaps = log.filter(([n]) => n === "swap");
        expect(swaps).toHaveLength(1);
        const at = swaps[0][1] - origin;
        expect(at).toBeGreaterThanOrEqual(2200 * scale);
        expect(at).toBeLessThanOrEqual(2600 * scale);
      });
    }
  });

  it("reports it cannot play where there is no 2D context", () => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => null);
    expect(play().started).toBe(false);
  });
});
