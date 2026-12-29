// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/svelte";
import { tick } from "svelte";

// jsdom has no matchMedia, which lib/viewport.svelte.ts reads at module
// load somewhere down the import chain.
vi.hoisted(() => {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
});

// Only the network boundary is faked: the pushed rule table the proposal
// is read from, and the status the count of decoded lines comes from.
vi.mock("../../lib/api", async (orig) => ({
  ...(await orig<typeof import("../../lib/api")>()),
  fetchSetupStatus: vi.fn(),
  fetchDevices: vi.fn(),
  fetchRefusedSenders: vi.fn(),
  fetchRouterBackups: vi.fn(),
  fetchSetupCommands: vi.fn(),
  fetchRouterRules: vi.fn(),
  fetchRouterNat: vi.fn(),
  fetchWatchlistEntries: vi.fn(),
  mintEnrolment: vi.fn(),
}));

import {
  fetchDevices,
  fetchRefusedSenders,
  fetchRouterBackups,
  fetchRouterRules,
  fetchSetupStatus,
  type RouterFilterRule,
} from "../../lib/api";
import { wizardState } from "../../lib/wizard.svelte";
import { wizardRun } from "../../lib/wizardRun.svelte";
import type { Device, SetupStatus } from "../../lib/types";
import StepTune from "./StepTune.svelte";
import Wizard from "./Wizard.svelte";

function status(decoded: number): SetupStatus {
  return {
    instance: {
      tlsEnabled: true,
      hosts: [],
      syslogPort: "6514",
      syslogEnabled: true,
      address: "192.0.2.15:8080",
      addressCandidates: [],
      effectiveHosts: [],
      certificateCoversAddress: true,
      addressHost: '',
      backupTransport: "sftp",
    },
    sources: [
      {
        source: "192.0.2.1",
        caFetchedAt: "2026-09-27T14:02:58Z",
        syslogFirstSeenAt: "2026-09-27T14:03:04Z",
      },
    ],
    devices: [
      {
        device: "rb5009",
        configured: true,
        sourceIp: "192.0.2.1",
        events: 1204,
        decodedActions: decoded,
        acceptedIp: '',
        pushedKinds: { "filter-rule": "2026-09-27T14:03:31Z" },
      },
    ],
    pushKinds: ["filter-rule"],
    marks: [],
    witnesses: [],
  };
}

function device(): Device {
  return {
    id: "rb5009",
    name: "rb5009",
    sourceIp: "192.0.2.1",
    configured: true,
    firstSeen: "2026-09-27T14:03:04Z",
    lastSeen: "2026-09-27T14:05:00Z",
    eventCount: 1204,
    nameSource: 'none',
    enrolment: { pending: false },
    status: "live",
    acceptedIp: "192.0.2.1",
    enrolledAt: "2026-09-27T14:03:04Z",
  };
}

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

// #1627: a rule with neither a unique comment nor an id (the router is still
// running an older setup block) cannot be addressed. It stays in the list and
// the counts, starts unticked with its checkbox disabled, gets no line in
// the block, and one extra hint explains why.
const HINT =
  "Rules that cannot be ticked have no comment of their own, or have a comment shared with another rule. This router is still running an older setup block, so its push does not send each rule's id. Paste the setup block again on the router (Re-enrol… on its card in Entities gives it), wait for its next push (about 20 minutes), then open this step again. Or give the rule a comment no other rule has.";

// 0: a unique comment; 1: no comment, has an id; 2: no comment, no id;
// 3: the same comment as 4, id on 3 only, none on 4.
const MIXED: RouterFilterRule[] = [
  rule({ ordinal: 0, comment: "wan in", inInterface: "ether1" }),
  rule({
    ordinal: 1,
    id: "*5",
    chain: "input",
    action: "drop",
    inInterface: "ether2",
  }),
  rule({ ordinal: 2, chain: "input", action: "drop", inInterface: "ether3" }),
  rule({
    ordinal: 3,
    id: "*9",
    comment: "twin",
    chain: "forward",
    action: "drop",
    inInterface: "ether4",
  }),
  rule({
    ordinal: 4,
    comment: "twin",
    chain: "forward",
    action: "drop",
    inInterface: "ether5",
  }),
];
const MIXED_PREFIXES: Record<string, string> = {
  0: "D|wan-in|",
  1: "D|input|",
  2: "D|input-2|",
  3: "D|twin|",
  4: "D|twin-2|",
};

function rows(): HTMLLabelElement[] {
  return Array.from(
    document.querySelectorAll<HTMLLabelElement>(".rules label:not(.h)"),
  );
}
function boxes(): HTMLInputElement[] {
  return Array.from(
    document.querySelectorAll<HTMLInputElement>(".rules input[type=checkbox]"),
  );
}
function copyButton(): HTMLButtonElement {
  return screen.getByRole("button", {
    name: /^Copy|^Copied$/,
  }) as HTMLButtonElement;
}
function hints(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>("p.hint"));
}
function landOnTune() {
  wizardState.ledgerDevice = "rb5009";
  wizardState.devices = [device()];
  wizardState.status = status(12);
  wizardRun.name = "rb5009";
  wizardRun.addr = "192.0.2.1";
  wizardRun.push = true;
  wizardRun.backup = false;
  wizardRun.copied = true;
  wizardRun.stage = "tune";
}

describe("StepTune: a rule that cannot be addressed (#1627)", () => {
  beforeEach(() => {
    vi.mocked(fetchSetupStatus).mockResolvedValue(status(12));
    vi.mocked(fetchDevices).mockResolvedValue([device()]);
    vi.mocked(fetchRefusedSenders).mockResolvedValue([]);
    vi.mocked(fetchRouterBackups).mockResolvedValue({
      enabled: true,
      keyUnreadable: false,
      routers: [],
      totalGenerations: 0,
      totalRouters: 0,
      totalBytes: 0,
      lock: "open",
    } as never);
    wizardState.reset();
    wizardRun.reset();
    landOnTune();
    wizardState.open = true;
  });

  afterEach(() => {
    wizardState.reset();
    wizardRun.reset();
    vi.clearAllMocks();
  });

  function serve(table: RouterFilterRule[], prefixes: Record<string, string>) {
    vi.mocked(fetchRouterRules).mockResolvedValue({
      available: true,
      updatedAt: "2026-09-27T14:03:31Z",
      rules: table,
      prefixes,
      renames: [],
    });
  }

  it("keeps the rule listed and counted, unticked and disabled, with one extra hint above the list", async () => {
    serve(MIXED, MIXED_PREFIXES);
    render(StepTune);
    await waitFor(() => expect(rows()).toHaveLength(5));
    expect(screen.getByRole("heading", { level: 3 }).textContent).toBe(
      "5 rules log nothing.",
    );
    expect(
      screen.getByText(
        /^The push read 5 rules; 0 already log\. These 5 sit on boundaries/,
      ),
    ).toBeTruthy();
    // Rules 2 and 4 have no comment of their own and no id.
    expect(boxes().map((b) => b.checked)).toEqual([
      true,
      true,
      false,
      true,
      false,
    ]);
    expect(boxes().map((b) => b.disabled)).toEqual([
      false,
      false,
      true,
      false,
      true,
    ]);
    expect(hints()).toHaveLength(2);
    const above = document.querySelector(".rules")?.previousElementSibling;
    expect(above?.tagName).toBe("P");
    expect(above?.classList.contains("hint")).toBe(true);
    expect(above?.textContent?.replace(/\s+/g, " ").trim()).toBe(HINT);
  });

  it("prints only the addressable rules, by comment or by id, and counts them in Copy", async () => {
    serve(MIXED, MIXED_PREFIXES);
    render(StepTune);
    await waitFor(() => expect(rows()).toHaveLength(5));
    const block = screen.getByLabelText("Tagging block").textContent ?? "";
    expect(block.split("\n")).toEqual([
      '/ip firewall filter set [find comment="wan in"] log=yes log-prefix="D|wan-in|"',
      '/ip firewall filter set [find where .id=*5 chain="input" action="drop"] log=yes log-prefix="D|input|"',
      '/ip firewall filter set [find where .id=*9 chain="forward" action="drop"] log=yes log-prefix="D|twin|"',
    ]);
    expect(block).not.toContain("numbers=");
    expect(copyButton().textContent?.trim()).toBe("Copy — 3 rules");
  });

  it("does not tick an unaddressable rule when clicked, and Copy leaves it out", async () => {
    const written: string[] = [];
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: (t: string) => (written.push(t), Promise.resolve()) },
    });
    serve(MIXED, MIXED_PREFIXES);
    render(StepTune);
    await waitFor(() => expect(rows()).toHaveLength(5));
    await fireEvent.click(boxes()[2]);
    await tick();
    expect(boxes()[2].checked).toBe(false);
    await fireEvent.click(copyButton());
    await tick();
    expect(written).toHaveLength(1);
    expect(written[0].split("\n")).toHaveLength(3);
    expect(wizardRun.tuneChosen.map((r) => r.ordinal)).toEqual([0, 1, 3]);
  });

  it("shows no extra hint when every rule can be addressed", async () => {
    serve(
      [
        rule({ ordinal: 0, comment: "wan in", inInterface: "ether1" }),
        rule({ ordinal: 1, id: "*5", chain: "input", inInterface: "ether2" }),
      ],
      { 0: "D|wan-in|", 1: "D|input|" },
    );
    render(StepTune);
    await waitFor(() => expect(rows()).toHaveLength(2));
    expect(hints()).toHaveLength(1);
    expect(document.body.textContent).not.toContain("cannot be ticked");
    expect(boxes().every((b) => b.checked && !b.disabled)).toBe(true);
  });

  it("with nothing tickable, the block reads nothing ticked and Copy is disabled", async () => {
    serve(
      [
        rule({ ordinal: 0, inInterface: "ether1" }),
        rule({ ordinal: 1, chain: "input", inInterface: "ether2" }),
      ],
      { 0: "D|drop|", 1: "D|input|" },
    );
    render(StepTune);
    await waitFor(() => expect(rows()).toHaveLength(2));
    expect(boxes().every((b) => !b.checked && b.disabled)).toBe(true);
    expect(screen.getByLabelText("Tagging block").textContent).toBe(
      "# nothing ticked",
    );
    expect(copyButton().disabled).toBe(true);
    expect(hints()).toHaveLength(2);
    expect(
      document
        .querySelector(".rules")
        ?.previousElementSibling?.textContent?.replace(/\s+/g, " ")
        .trim(),
    ).toBe(HINT);
  });

  it("still lets the operator skip the step when nothing is tickable", async () => {
    serve([rule({ ordinal: 0, inInterface: "ether1" })], { 0: "D|drop|" });
    render(Wizard);
    await tick();
    landOnTune();
    await waitFor(() => expect(rows()).toHaveLength(1));
    const skip = screen.getByRole("button", {
      name: "Skip this step",
    }) as HTMLButtonElement;
    expect(skip.disabled).toBe(false);
    await fireEvent.click(skip);
    await tick();
    expect(wizardRun.stage).toBe("done");
  });
});
