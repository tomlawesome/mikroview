// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest'
import { composeCommand, reachComposeInput, refusingCommentFor } from './compose'
import type { PolicyEdge } from './policy.svelte'
import type { ReachStrand } from './reach'

const base = {
  hostIp: '10.0.20.31',
  direction: 'out' as const,
  target: '10.0.40.10',
  port: 445,
  proto: 'tcp',
  mode: 'allow' as const,
  hostName: 'cam-porch',
  targetName: 'nas',
}

describe('composeCommand', () => {
  it('drafts the allow with the host as source, logged and named', () => {
    const cmd = composeCommand({ ...base, placeBefore: 'iot-to-lan-drop' })
    expect(cmd).toContain('src-address=10.0.20.31 dst-address=10.0.40.10')
    expect(cmd).toContain('protocol=tcp dst-port=445 action=accept log=yes')
    expect(cmd).toContain('log-prefix="A|cam-porc-445|"')
    expect(cmd).toContain('place-before=[find comment="iot-to-lan-drop"]')
  })

  // 0 is a valid RouterOS port number but never one an operator can name
  // here, and a pasteable `dst-port=0` rule is not what they meant (#1509).
  it('port 0 is refused rather than drafted as dst-port=0', () => {
    expect(composeCommand({ ...base, port: 0 })).toBeNull()
  })

  it('an inbound strand swaps the ends', () => {
    const cmd = composeCommand({ ...base, direction: 'in' })
    expect(cmd).toContain('src-address=10.0.40.10 dst-address=10.0.20.31')
  })

  it('the named block drops, still logged, and takes no place-before', () => {
    const cmd = composeCommand({ ...base, mode: 'block', placeBefore: 'iot-to-lan-drop' })
    expect(cmd).toContain('action=drop log=yes log-prefix="D|cam-porc-445|"')
    expect(cmd).toContain('comment="named block: cam-porch → nas :445"')
    expect(cmd).not.toContain('place-before')
  })

  it('a subnet scope rides as-is', () => {
    const cmd = composeCommand({ ...base, target: '10.0.40.0/24' })
    expect(cmd).toContain('dst-address=10.0.40.0/24')
  })

  it('names stay a safe slug in the prefix', () => {
    const cmd = composeCommand({ ...base, hostName: 'Weird "Host"!', targetName: 'the internet' })
    expect(cmd).toMatch(/log-prefix="A\|weird-ho-445\|"/)
  })

  // #1529 part 2: a host that slugs to nothing keeps the label the port
  // alone would leave, and a long host with the longest port still fits.
  it('a host that slugs to nothing is named strand in the prefix', () => {
    const cmd = composeCommand({ ...base, hostName: '!!!' })!
    expect(cmd).toContain('log-prefix="A|strand-445|"')
  })

  it('a 40-character host with port 65535 still gives a prefix of at most 15 characters', () => {
    const hostName = 'camera-'.repeat(6).slice(0, 40)
    expect(hostName).toHaveLength(40)
    const cmd = composeCommand({ ...base, hostName, port: 65535 })!
    const prefix = /log-prefix="([^"]*)"/.exec(cmd)![1]
    expect(prefix).toMatch(/^A\|[a-z0-9-]+-65535\|$/)
    expect(prefix.length).toBeLessThanOrEqual(15)
  })

  // The convention the parser reads (internal/routeros/prefix.go) and
  // the length cap docs/routeros-setup.md sets: any other shape lands
  // every hit as "unknown".
  it('the prefix is <A|D>|label| and at most 15 characters, whatever the names and port', () => {
    for (const [hostName, port] of [['cam-porch', 445], ['a-very-long-camera-name-indeed', 65535], ['x', 1]] as const) {
      const cmd = composeCommand({ ...base, hostName, port })!
      const prefix = /log-prefix="([^"]*)"/.exec(cmd)![1]
      expect(prefix).toMatch(/^[AD]\|[a-z0-9-]+\|$/)
      expect(prefix.length).toBeLessThanOrEqual(15)
    }
  })

  it('escapes a hostname carrying a RouterOS command substitution into the comment', () => {
    const cmd = composeCommand({ ...base, hostName: 'x$[/system reset-configuration]"\\', placeBefore: 'iot-to-lan-drop' })
    expect(cmd).not.toBeNull()
    // The dangerous run must be escaped in the printed comment: every
    // `$[` in the line is preceded by the escaping backslash, so none
    // of them are left for RouterOS to expand when the line is pasted.
    expect(cmd).not.toMatch(/(?<!\\)\$\[/)
    expect(cmd).toContain('x\\$[/system reset-configuration]\\"\\\\')
  })

  it('escapes a quote in placeBefore\'s own comment match', () => {
    const cmd = composeCommand({ ...base, placeBefore: 'drop "iot"' })
    expect(cmd).not.toBeNull()
    expect(cmd).toContain('place-before=[find comment="drop \\"iot\\""]')
  })

  // #1276: pasting the printed line twice must not leave two identical
  // rules on the router -- the same paste-twice guard #1266/#1208 already
  // give every other generated command (internal/droplist/setup.go).
  it('is safe to paste twice: the add sits behind a find-guard, not bare', () => {
    const cmd = composeCommand({ ...base, placeBefore: 'iot-to-lan-drop' })!
    expect(cmd).not.toBeNull()
    expect(cmd).toContain(':if ([:len [/ip firewall filter find comment="cam-porch → nas :445"]] = 0)')
    const doIndex = cmd.indexOf('do={')
    const addIndex = cmd.indexOf('/ip firewall filter add')
    const elseIndex = cmd.indexOf('} else={')
    const setIndex = cmd.indexOf('/ip firewall filter set [find comment=')
    expect(doIndex).toBeGreaterThan(-1)
    expect(addIndex).toBeGreaterThan(doIndex)
    expect(addIndex).toBeLessThan(elseIndex)
    expect(setIndex).toBeGreaterThan(elseIndex)
    // Composing the same strand again -- the second paste -- prints the
    // exact same guarded text, which is what makes the second paste a
    // no-op set rather than a second identical rule.
    expect(composeCommand({ ...base, placeBefore: 'iot-to-lan-drop' })).toBe(cmd)
  })

  it('place-before belongs to the add branch only -- a rule already on the router keeps its position', () => {
    const cmd = composeCommand({ ...base, placeBefore: 'iot-to-lan-drop' })!
    const elseIndex = cmd.indexOf('} else={')
    const firstPlaceBefore = cmd.indexOf('place-before=')
    expect(firstPlaceBefore).toBeGreaterThan(-1)
    expect(firstPlaceBefore).toBeLessThan(elseIndex)
    expect(cmd.indexOf('place-before=', elseIndex)).toBe(-1)
  })

  it('the set branch re-enables a rule the operator had disabled, as SchedulerAdd does', () => {
    const cmd = composeCommand(base)!
    const elseIndex = cmd.indexOf('} else={')
    expect(cmd.indexOf('disabled=no', elseIndex)).toBeGreaterThan(elseIndex)
    expect(cmd.indexOf('disabled=no')).toBeGreaterThan(elseIndex)
  })

  it('refuses to compose when hostIp is not an address or CIDR', () => {
    const cmd = composeCommand({ ...base, hostIp: '192.0.2.4 dst-address=0.0.0.0/0' })
    expect(cmd).toBeNull()
  })

  it('refuses to compose when target is not an address or CIDR', () => {
    const cmd = composeCommand({ ...base, target: '10.0.40.10; /system reset-configuration' })
    expect(cmd).toBeNull()
  })

  it('refuses to compose when the protocol is not a plain RouterOS protocol name or number', () => {
    expect(composeCommand({ ...base, proto: 'tcp action=drop dst-port=0 place-before=[find]' })).toBeNull()
    expect(composeCommand({ ...base, proto: 'tcp;' })).toBeNull()
    expect(composeCommand({ ...base, proto: '' })).toBeNull()
    expect(composeCommand({ ...base, proto: 'ipv6-icmp' })).toContain('protocol=ipv6-icmp ')
    expect(composeCommand({ ...base, proto: '47' })).toContain('protocol=47 ')
  })

  it('refuses to compose when the port is not a whole number in range', () => {
    expect(composeCommand({ ...base, port: 1.5 })).toBeNull()
    expect(composeCommand({ ...base, port: 70000 })).toBeNull()
    expect(composeCommand({ ...base, port: '22 action=drop' as unknown as number })).toBeNull()
  })

  it('refuses to compose when a name carries a line break or control character', () => {
    expect(composeCommand({ ...base, hostName: 'nas\n/system reset-configuration' })).toBeNull()
    expect(composeCommand({ ...base, targetName: 'x\u2028y' })).toBeNull()
    expect(composeCommand({ ...base, placeBefore: 'drop\r' })).toBeNull()
  })

  it('still composes for a valid IPv4 address', () => {
    const cmd = composeCommand({ ...base, hostIp: '10.0.20.31', target: '10.0.40.10' })
    expect(cmd).toContain('src-address=10.0.20.31 dst-address=10.0.40.10')
  })

  it('still composes for a valid IPv4 CIDR target', () => {
    const cmd = composeCommand({ ...base, target: '10.0.40.0/24' })
    expect(cmd).toContain('dst-address=10.0.40.0/24')
  })

  it('still composes for a valid IPv6 address', () => {
    const cmd = composeCommand({ ...base, hostIp: 'fe80::1', target: '2001:db8::1' })
    expect(cmd).toContain('src-address=fe80::1 dst-address=2001:db8::1')
  })

  // #1518 review: an IPv6 address with an embedded IPv4 tail is a valid
  // address to the shared grammar but is never printed into a router
  // command. Removing the dottedTail guard in isRouterOsAddress fails these.
  it('refuses to compose for an IPv6 address written with a dotted IPv4 tail', () => {
    expect(composeCommand({ ...base, target: '::ffff:192.0.2.1' })).toBeNull()
    expect(composeCommand({ ...base, target: '64:ff9b::192.0.2.1' })).toBeNull()
    expect(composeCommand({ ...base, hostIp: '::ffff:192.0.2.1' })).toBeNull()
    expect(composeCommand({ ...base, hostIp: '64:ff9b::192.0.2.1' })).toBeNull()
    expect(composeCommand({ ...base, target: '64:ff9b::192.0.2.1/96' })).toBeNull()
    expect(composeCommand({ ...base, target: '2001:db8::1' })).toContain('dst-address=2001:db8::1')
  })
})

describe('refusingCommentFor', () => {
  const edge = (over: Partial<PolicyEdge>): PolicyEdge => ({
    key: 'a|b',
    from: 'a',
    to: 'b',
    accepted: false,
    refused: true,
    acceptPorts: [],
    refusePorts: [],
    comment: 'the drop',
    ruleCount: 1,
    logged: false,
    ...over,
  })

  it('returns the refusing rule comment for the pair', () => {
    expect(refusingCommentFor([edge({})], 'a', 'b')).toBe('the drop')
  })

  it('nothing without a refusal or a comment', () => {
    expect(refusingCommentFor([edge({ refused: false })], 'a', 'b')).toBeUndefined()
    expect(refusingCommentFor([edge({ comment: '' })], 'a', 'b')).toBeUndefined()
    expect(refusingCommentFor([], 'a', 'b')).toBeUndefined()
  })
})

describe('reachComposeInput (#868: one strand-to-command translation for both views)', () => {
  const strand = (over: Partial<ReachStrand> = {}): ReachStrand => ({
    key: 'vlan-srv|out|blocked',
    counterpart: 'vlan-srv',
    outcome: 'blocked',
    direction: 'out',
    peers: ['nas'],
    peerAddrs: ['10.0.40.10'],
    ports: [445],
    portHits: [{ port: 445, n: 14, proto: 'tcp' }],
    count: 14,
    weight: 14,
    refusedBy: 'iot-to-lan-drop',
    ...over,
  })

  const ctx = {
    hostIp: '10.0.20.31',
    hostName: 'cam-porch',
    zoneId: 'vlan-iot',
    wanInterface: 'ether1',
    zones: [{ id: 'vlan-srv', cidr: '10.0.40.0/24', name: 'Servers' }],
    edges: [] as PolicyEdge[],
  }

  it('drafts the busiest port, host-scoped, allow, with no overrides', () => {
    const input = reachComposeInput(strand(), ctx)
    expect(input).toEqual({
      hostIp: '10.0.20.31',
      direction: 'out',
      target: '10.0.40.10',
      port: 445,
      proto: 'tcp',
      mode: 'allow',
      hostName: 'cam-porch',
      targetName: 'nas',
      placeBefore: undefined,
    })
  })

  it('nothing to draft from: no port hit and no free-typed one, or no far-side address', () => {
    expect(reachComposeInput(strand({ portHits: [] }), ctx)).toBeNull()
    expect(reachComposeInput(strand({ peerAddrs: [] }), ctx)).toBeNull()
  })

  it('a chosen port overrides the default busiest one', () => {
    const s = strand({ portHits: [{ port: 445, n: 14, proto: 'tcp' }, { port: 22, n: 2, proto: 'tcp' }] })
    expect(reachComposeInput(s, ctx, { port: 22 })?.port).toBe(22)
  })

  it('a free-typed port wins over both the default and a chosen one', () => {
    expect(reachComposeInput(strand(), ctx, { port: 22, free: '8080' })?.port).toBe(8080)
  })

  it('block mode carries through', () => {
    expect(reachComposeInput(strand(), ctx, { mode: 'block' })?.mode).toBe('block')
  })

  it('subnet scope targets the zone\'s cidr and names the zone', () => {
    const input = reachComposeInput(strand(), ctx, { scope: 'subnet' })
    expect(input?.target).toBe('10.0.40.0/24')
    expect(input?.targetName).toBe('Servers')
  })

  it('the internet counterpart falls back to the WAN interface and "the internet"', () => {
    // The refusing edge sits on the iot->WAN pair, so placeBefore only
    // resolves if the counterpart really became ctx.wanInterface.
    const edges: PolicyEdge[] = [
      { key: 'vlan-iot|ether1', from: 'vlan-iot', to: 'ether1', accepted: false, refused: true, acceptPorts: [], refusePorts: [], comment: 'iot-to-wan-drop', ruleCount: 1, logged: false },
    ]
    const input = reachComposeInput(strand({ counterpart: 'internet', peers: [] }), { ...ctx, edges })
    expect(input?.targetName).toBe('the internet')
    expect(input?.placeBefore).toBe('iot-to-wan-drop')
  })

  it('places the allow before the pushed table\'s own refusing rule on this pair', () => {
    const edges: PolicyEdge[] = [
      { key: 'vlan-iot|vlan-srv', from: 'vlan-iot', to: 'vlan-srv', accepted: false, refused: true, acceptPorts: [], refusePorts: [], comment: 'iot-to-lan-drop', ruleCount: 1, logged: false },
    ]
    expect(reachComposeInput(strand(), { ...ctx, edges })?.placeBefore).toBe('iot-to-lan-drop')
  })

  it('a strand and its default draft print the exact same line composeCommand builds directly', () => {
    const input = reachComposeInput(strand(), ctx)!
    const direct = composeCommand({ hostIp: '10.0.20.31', direction: 'out', target: '10.0.40.10', port: 445, proto: 'tcp', mode: 'allow', hostName: 'cam-porch', targetName: 'nas' })
    expect(composeCommand(input)).toBe(direct)
  })
})
