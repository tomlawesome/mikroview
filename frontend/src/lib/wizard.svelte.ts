// SPDX-License-Identifier: AGPL-3.0-only

// The setup wizard's modal state (#487), built from
// docs/design/screens/wizard/DESIGN.md -- the ratified record; where it
// and a mockup disagree, the record wins.
//
// Its own module rather than a corner of appState, for the same reason
// the wizard stopped being a view: it is no longer a page the app
// navigates to, it is a modal over whatever page is already there. A
// flag on the view state would have made it look like navigation again.
//
// What lives here is only what outlives the modal being mounted: whether
// it is open, which step it is on, and the ledger it reads. Everything
// the modal fetches while open belongs to the component and stops with
// it.

import { untrack } from 'svelte'
import {
  createDevice,
  fetchDevices,
  fetchRefusedSenders,
  fetchRouterBackups,
  fetchSetupCommands,
  fetchSetupStatus,
  markSetupStep,
  mintEnrolment,
  rebindEnrolment,
  saveSetupAddress,
  saveSetupBackupTransport,
} from './api'
import { couldNot, plainWords } from './plainWords'
import {
  buildLedger,
  firstOpenStep,
  refusedSince,
  ROUTER_STEPS,
  SETUP_STEPS,
  silenceExplanation,
  type StepKey,
} from './setupsteps'
import type {
  BackupTransport,
  Device,
  EnrolmentToken,
  RefusedSender,
  RouterBackupsResponse,
  RouterBackupSwitchState,
  SetupCommandsResponse,
  SetupMark,
  SetupStatus,
} from './types'

// What became of a mint: 'minted' with a block to paste; 'refused', nothing
// was minted, or the walk was left meanwhile; 'failed', the enrolment token
// was minted but what follows it (the ingest token, the block) was not, so
// any earlier block is void.
export type MintOutcome = 'minted' | 'refused' | 'failed'

class WizardState {
  open = $state(false)
  // steps is which ledger is open (#1284): the full first-run set, or
  // the router-side five that Add a router and Re-enrol… walk. Held
  // here rather than passed to the component because the pane number
  // means nothing without it -- "step 2" is Name your router in one and
  // Send logs in the other.
  steps = $state<readonly StepKey[]>(SETUP_STEPS)
  // 1..steps.length for a step, finishPane for the finish.
  pane = $state(1)
  status = $state<SetupStatus | null>(null)
  devices = $state<Device[]>([])
  error = $state<string | null>(null)

  // ledgerDevice is the router this walk is about (#1284): the row the
  // name step created, or the one Re-enrol… named. Empty on a plain
  // first-run walk that has not named anything yet, and the ledger then
  // reads the fleet as a whole, exactly as it always did.
  ledgerDevice = $state('')

  // enrolment is the token the Send logs step minted for ledgerDevice
  // (#1281), and enrolmentMintedAt when it did. The value is shown once
  // -- the server keeps only its hash -- and lives here rather than in
  // the component for the same reason `token` below does: a step change
  // must not mint a second one.
  enrolment = $state<EnrolmentToken | null>(null)
  enrolmentMintedAt = $state('')
  // walkMintedAt is this walk's first mint, kept through any re-mint the
  // walk makes (the wrong-address recovery mints again, but the block
  // it pasted -- and the certificate it fetched -- came after the
  // first). The walk's evidence is read from here (#1400, #1401).
  walkMintedAt = $state('')
  enrolmentError = $state<string | null>(null)

  // enrolExpectedAddress is the router's own address, asked for before
  // a token is minted (#1291, ruling 23a). The enrolment window opens
  // for this address and nothing else, so the operator -- who is
  // standing at the router -- names it rather than the port being left
  // open to everyone for the token's life.
  enrolExpectedAddress = $state('')

  // enrolPassword is the admin's password, re-proved at the moment of
  // minting (#1291). Held only long enough to make the call and cleared
  // immediately after, whether it succeeded or not: a session alone must
  // not be able to mint, and a password left sitting in component state
  // for the rest of the walk would weaken that to "once per modal".
  enrolPassword = $state('')

  // enrolMinting guards the mint button while a call is in flight, so a
  // double click cannot mint twice and strand the first token.
  enrolMinting = $state(false)

  // enrolRebinding guards the refused-address buttons the same way.
  // Without it the window ends up pointed at whichever response landed
  // last rather than whichever address was clicked last: two candidates
  // are offered side by side, both rebinds succeed, and nothing on
  // screen shows which one won -- the bound address is not displayed
  // again after minting.
  enrolRebinding = $state(false)

  // rebindError surfaces a refused rebind of the enrolment window
  // (#1291, ruling 23a).
  rebindError = $state<string | null>(null)

  // refused is GET /api/devices/refused: addresses whose lines were
  // dropped for not being any router's enrolled address. Read on the
  // same 5s cadence as the status poll while the modal is open.
  refused = $state<RefusedSender[]>([])

  // finishTo is where the finish's primary leads out to -- the fall
  // when the walk was opened from setup, the fleet when it was opened
  // from there (the record's own rule).
  finishTo = $state<'fall' | 'fleet'>('fall')
  // The small-screen sheet's body <-> ledger flip. Held here rather than
  // in the component so it survives a step change, which is what makes
  // "Show setup steps" a place you can stay rather than a peek.
  showStepList = $state(false)

  // lostRouterDevice names the router step 6 (#394, round 45) should
  // treat as lost, once it can -- set only by openLostRouter below, the
  // Settings backups group's "is it gone?" link (owner decision, issue
  // note 10572: this is the only door into that shape; the wizard never
  // offers it on its own). Null in every ordinary launch.
  lostRouterDevice = $state<string | null>(null)

  // reEnrolling is Re-enrol…'s own signal (#1385, "Adding a router,
  // re-enrolling") to the full-screen wizard's run (wizardRun.begin()):
  // land on Mint the token for ledgerDevice even though that router's
  // logs already stand as evidence, rather than reopening the ledger
  // where an ordinary revisit would -- because a fresh token, not the
  // existing one, is the whole point of this door. A one-shot flag,
  // consumed and cleared by begin() the moment it reads it, so a later
  // Admin ▸ Run setup… on the same router does not keep forcing Mint.
  reEnrolling = $state(false)

  // addingRouter is true for a walk about one router, opened by a door
  // that names it or will (+ add a router, Re-enrol…, the ledger's
  // forget): the fleet's other traffic is not
  // its evidence (#1397). Only the first-run ledger (launch) reads the
  // fleet as a whole while no router is named.
  addingRouter = $state(false)

  // pickedVersion (#436) is the operator's choice from the "Your
  // RouterOS version" pick-list -- '' means the first option, "Not
  // sure", which omits `version` from the request entirely rather than
  // sending an empty string. Held here rather than in the component so
  // it survives a step change; a module-lifetime field, not persisted
  // anywhere, per the owner's "session only".
  pickedVersion = $state('')

  // token is the ingest token step 4 minted, and tokenDevice the router
  // it is scoped to (#1183). Here rather than in the component for a
  // stronger reason than pickedVersion's: minting is not free. Every
  // visit to the push step used to reach for a new key, so four walks
  // left four rows called "setup-172.23.0.1" in Settings, each with its
  // own revoke control and nothing to tell them apart. A key is shown
  // once and never again, so the one this session minted is the one
  // every later visit has to show -- and the only way to mint another
  // is to ask (step 6's "mint a new one").
  //
  // Module-lifetime and deliberately not persisted: this is a bearer
  // credential, and web storage is not where one goes. A later page
  // load therefore still mints afresh, because there is nothing left to
  // reuse -- the server keeps only the hash.
  token = $state('')
  tokenDevice = $state('')

  // heldToken is that token as a command request for this walk's router
  // may carry it: never one minted for another router (#1547).
  private get heldToken(): string | undefined {
    if (this.tokenDevice && this.tokenDevice !== this.ledgerDevice) return undefined
    return this.token || undefined
  }

  // commands is the last response from POST /api/setup/commands: the
  // rendered command blocks, the dialect table the pick-list lists, and
  // the router-standing warning data. null until the first fetch lands.
  commands = $state<SetupCommandsResponse | null>(null)
  commandsError = $state<string | null>(null)
  // commandsRequestSeq guards refreshCommands against an out-of-order
  // response: the effect that calls it re-fires on the operator's own
  // pick (commandsKey in SetupWizard.svelte), and nothing stops a
  // still-in-flight earlier request's response landing after a later
  // one's, which would overwrite the freshly-picked version's commands
  // with the previous pick's. Not hypothetical: this is what "picking a
  // version re-requests the commands, and today's single dialect
  // renders the same text back" saw fail intermittently on a loaded gate
  // host, where request latency varies enough for responses to arrive
  // out of the order they were sent.
  private commandsRequestSeq = 0

  // backups is step 6's own read (#394, round 45): what has arrived per
  // router, from the same admin-only GET /api/router-backups the
  // Settings group reads (fetchRouterBackups). Null until the first
  // fetch lands or on a non-admin session -- see refreshBackups, which
  // this deliberately does not fold into refresh() above: that call
  // runs for any signed-in user (so surfaces outside the wizard can
  // explain their own silence), and this endpoint 403s below admin.
  backups = $state<RouterBackupsResponse | null>(null)

  // autoLaunched guards the record's "auto-launch, once". Deliberately a
  // module-lifetime flag and not persisted anywhere: the record says the
  // wizard is stateless beyond the evidence and that "finished" is not
  // stored, so the only honest client-side memory is "this app instance
  // has already offered it". Reopening after that is the operator's own
  // choice, through Run setup….
  private autoLaunched = false

  // address is the operator's own answer (#1213) to "what address can
  // your router reach mikroview on?" -- a required field in the
  // wizard's header, above the numbered steps, not a numbered step
  // itself (a step number is persisted in internal/setup's marks, and
  // inserting one here would silently renumber every stored mark).
  // Bound directly to the header field, so typing there is what
  // SyslogCommands, CaTrustCommands, PushScript, BackupScript and the
  // certificate check (setupsteps.ts's caStep) all read live. Nothing
  // else reads window.location.host except the last line of the
  // default refresh() applies below.
  address = $state('')

  // addressInitialized guards that one-time default: refresh() polls
  // every 5s while the modal is open, and must not overwrite an edit
  // already in flight -- or a value already saved -- on every tick.
  private addressInitialized = false

  // addressSaveError surfaces a save the server refused (validSetupAddress's
  // charset check, #1095), read by the header field beside the input.
  addressSaveError = $state<string | null>(null)

  // syslogCopiedAddress is #1370's own memory: the address this instance
  // carried the last time the operator pressed Copy on the Send logs
  // block, so SetupWizard.svelte can tell a since-changed address apart
  // from a block nobody has copied yet (null). Set by that Copy button
  // alone, never by a poll -- this is what the operator's clipboard
  // holds, not what the server reports.
  syslogCopiedAddress = $state<string | null>(null)

  // backupTransport is step 6's one choice (#955): how the router hands
  // its backup over -- 'sftp' through the drop box, or 'https' in
  // slices over the ingest channel, for an install whose only open way
  // in is its reverse proxy. Mirrors what the server has stored rather
  // than being this browser's own setting: the server is what
  // /api/setup/commands renders from, so a value held only here could
  // draw one choice above the other one's script.
  backupTransport = $state<BackupTransport>('sftp')

  // backupTransportInitialized guards the read-back against the 5s
  // status poll, exactly as addressInitialized does above: a switch is
  // applied here only once the server has accepted it, and a tick
  // landing in between must not put the old answer back.
  private backupTransportInitialized = false

  // backupTransportError surfaces a switch the server refused, read by
  // step 6 beside the pair.
  backupTransportError = $state<string | null>(null)

  // setBackupTransport switches the deployment over. The local value
  // moves only after the server has taken it, so the pair and the
  // script block below it never disagree: the block is re-requested off
  // the back of this change (commandsKey in SetupWizard.svelte), and
  // the server renders whichever transport it has stored.
  async setBackupTransport(transport: BackupTransport): Promise<void> {
    if (transport === this.backupTransport) return
    // saveSetupBackupTransport resolves to an error string for a refusal,
    // and since api.ts's send() a dropped connection arrives the same
    // way. The catch covers whatever else the call can still throw (a
    // 200 whose body is not JSON): left as an unhandled rejection it
    // would leave backupTransportError exactly as it was (most likely
    // null), with nothing beside the pair saying the switch never took.
    let error: string | null
    try {
      error = await saveSetupBackupTransport(transport)
    } catch (err) {
      error = plainWords(err)
    }
    this.backupTransportError = error ? couldNot('switch', 'the backup transport', error) : null
    if (error) return
    this.backupTransport = transport
    this.backupTransportInitialized = true
  }

  // saveAddress persists the header field's current value. Called on
  // blur/Enter rather than every keystroke, so typing stays purely
  // local (and every command block re-renders from it immediately,
  // through commandsKey) until the operator is actually done. An empty
  // value is not sent -- there is nothing to store for "not answered
  // yet", and every command block already renders its own no-command
  // state from that on the server side (commandStep.blocked's
  // "no-address" key, the same mechanism #1217 gave the backup block).
  //
  // saveSetupAddress resolves to an error string for a refusal, and
  // since api.ts's send() a dropped connection arrives the same way.
  // The catch covers whatever else the call can still throw (a 200
  // whose body is not JSON): left as an unhandled rejection it would
  // leave addressSaveError exactly as it was (most likely null), with
  // the field looking saved when nothing was.
  async saveAddress(): Promise<void> {
    if (!this.address) {
      this.addressSaveError = null
      return
    }
    try {
      const refused = await saveSetupAddress(this.address)
      this.addressSaveError = refused ? couldNot('save', 'the address', refused) : null
    } catch (err) {
      this.addressSaveError = couldNot('save', 'the address', err)
    }
  }

  // finishPane is the pane after the last step -- the ledger read back.
  // One past the open ledger's own count rather than a separate flag,
  // so "which pane" stays a single number and Back from the finish
  // lands on the last step of whichever ledger is open.
  get finishPane(): number {
    return this.steps.length + 1
  }

  // ledger is the open ledger's steps as they currently stand. Empty
  // until the first status arrives, so callers can render a loading
  // state without a second flag.
  get ledger() {
    if (!this.status) return []
    return buildLedger(this.status, this.devices, this.address, this.backups, this.backupTransport, {
      steps: this.steps,
      device: this.ledgerDevice,
      enrolling: !!this.enrolment,
      reEnrolSince: this.enrolmentMintedAt,
    })
  }

  // refusedForThisWalk is what the Send logs step's warning box reads:
  // only addresses first seen after this walk's token was minted, so
  // the box speaks about the block the operator has just pasted rather
  // than about the fleet's history.
  get refusedForThisWalk(): RefusedSender[] {
    return refusedSince(this.refused, this.enrolmentMintedAt)
  }

  // refreshBackups reads step 6's own evidence (#394): admin-only, so
  // called only while the modal is open (SetupWizard's own effect,
  // mirroring the poll it already runs for refresh()) rather than
  // alongside every ordinary refresh() above.
  async refreshBackups(): Promise<void> {
    try {
      this.backups = await fetchRouterBackups()
    } catch {
      // A non-admin session, or the server not answering: step 6 reads
      // this the same way it reads "nothing has arrived yet" -- never a
      // page-wide error for a group this modal does not itself gate on.
      this.backups = null
    }
  }

  // dropBoxClosed is what The router's Back up nightly choice reads
  // (#1361): the drop box is known to be closed. Three things have to be
  // true, so that this never claims "closed" without having asked: the
  // drop box is the way in at all (an HTTPS-only install has no port to
  // open, #955), GET /api/router-backups has answered on this open, and
  // its live port read (RouterBackupsResponse.port) came back empty.
  get dropBoxClosed(): boolean {
    return this.backupTransport === 'sftp' && this.backups !== null && !this.backups.port
  }

  // dropBoxSwitched folds the drop box's own switch (#1361) straight into
  // this session's copy of the backups read -- the same "show the write's
  // own answer, don't wait for the next poll" rule EngineRoom's
  // routerBackupSwitchChanged keeps -- and, when the block has already
  // been rendered (the operator came Back from Paste once to open it),
  // asks for it again: internal/api/setupcommands.go leaves the backup
  // section blank while the drop box is closed, so the block that stands
  // is missing the part this switch just made possible. The same
  // device/token key mintEnrolmentToken uses, so the re-render carries the
  // ingest token the backup script embeds.
  async dropBoxSwitched(next: RouterBackupSwitchState): Promise<void> {
    if (this.backups) this.backups = { ...this.backups, port: next.open ? next.port : undefined }
    if (!this.commands) return
    await this.refreshCommands({ device: this.ledgerDevice || undefined, token: this.heldToken })
  }

  get marks(): SetupMark[] {
    return this.status?.marks ?? []
  }

  // silence is what a surface with nothing to show says about why -- the
  // reach of "the record is the feature" past the modal itself. Null
  // when the ledger explains nothing.
  get silence(): string | null {
    return silenceExplanation(this.marks)
  }

  // refresh reads the ledger back from the server. Called on a timer
  // while the modal is open, and once on sign-in so the surfaces that
  // explain their own silence have something to explain it with.
  async refresh(): Promise<void> {
    try {
      // The typed address rides the status fetch so Go judges the
      // certificate for it (#1507). Read untracked: Wizard.svelte calls
      // refresh() from an effect, and a tracked read would re-run it on
      // every keystroke; the poll picks the new address up.
      const typed = untrack(() => this.address)
      const enrolling = untrack(() => this.enrolment?.token)
      const [s, d] = await Promise.all([fetchSetupStatus(typed), fetchDevices()])
      this.status = s
      this.devices = d
      this.error = null
      // A list asked for before the token was minted cannot know of it.
      if (this.enrolment?.token === enrolling) this.reconcileEnrolment(d)
      // The field's default order (#1213): the operator's own stored
      // answer first -- it survived whatever restart brought this
      // session here -- then the browser's own host, which is the
      // owner's ruling on the issue ("with the browser's host offered
      // as the default to accept or replace"), then an address the
      // server finds itself bound to.
      //
      // The browser's host outranks the server's own list because
      // neither is more than a guess and this one is at least a guess
      // the operator can recognise: it is what they typed. A host with
      // several interfaces offers several candidates and picking one of
      // them is a different guess, not a better one -- so they are
      // offered beside the field (addressCandidates) rather than
      // silently chosen. The field exists because every guess here can
      // be wrong; the line under it says why.
      if (!this.addressInitialized) {
        this.address = s.instance.address || window.location.host || s.instance.addressCandidates[0] || ''
        this.addressInitialized = true
      }
      // The stored transport (#955), read back the same guarded way:
      // the deployment's answer, taken once so a poll tick cannot undo
      // a switch the operator has just made.
      if (!this.backupTransportInitialized) {
        this.backupTransport = s.instance.backupTransport === 'https' ? 'https' : 'sftp'
        this.backupTransportInitialized = true
      }
    } catch (e) {
      this.error = couldNot('read', 'the setup status', e)
    }
  }

  // refreshCommands re-renders the wizard's RouterOS command blocks from
  // the server (#436), keyed to whatever this session currently knows:
  // the instance address and syslog port, the push kinds, the operator's
  // picked version if any, and -- once step 4 has minted one -- the
  // token. Callers still pass the token explicitly, even though #1183
  // moved it onto this object: the component reads it in the same
  // derived key that decides when to re-request at all, and a call that
  // took its own copy from here could disagree with that key.
  //
  // Deliberately not debounced here (#1218 audit finding 11): the only
  // caller this actually spams is commandsKey's own effect in
  // SetupWizard.svelte, driven by wizardState.address on every
  // keystroke -- every other trigger (a token just minted, a version
  // picked, a transport switch) is a discrete event that this component
  // and its tests both expect to answer promptly. SetupWizard.svelte
  // debounces the address component of that key instead of delaying
  // every call here regardless of what triggered it.
  //
  // opts.address lets that caller pass its own debounced value rather
  // than this reading wizardState.address itself: this function reads
  // its address argument before its own first await, so a caller that
  // left it to read `this.address` here would pick up wizardState.address
  // as a dependency too, transitively -- Svelte's reactive tracking
  // follows any reactive read during an effect's synchronous execution,
  // including ones inside a function the effect calls, which is exactly
  // the "per keystroke" behaviour the debounce above exists to stop.
  // Every other caller omits it and gets the live value, same as before.
  //
  // Never throws: returns why the blocks could not be rendered (also kept
  // in commandsError), or null. An answer a newer request has overtaken is
  // dropped and is not a failure.
  async refreshCommands(opts: { token?: string; device?: string; address?: string } = {}): Promise<string | null> {
    if (!this.status) return null
    const seq = ++this.commandsRequestSeq
    let result: SetupCommandsResponse | string
    try {
      result = await fetchSetupCommands({
        address: opts.address ?? this.address,
        syslogPort: this.status.instance.syslogPort,
        kinds: this.status.pushKinds,
        token: opts.token || undefined,
        device: opts.device || undefined,
        version: this.pickedVersion || undefined,
        // The minted token travels with every command request, not only
        // the one that follows a mint: the block is re-rendered whenever
        // the address or the version changes, and a re-render that
        // dropped the enrol line would quietly hand the operator a block
        // that configures logging and enrols nothing.
        enrolToken: this.enrolment?.token || undefined,
      })
    } catch (err) {
      result = plainWords(err)
    }
    // A newer call started (and may already have answered) while this
    // one was in flight -- its result is the stale one now, whichever
    // order the two responses actually arrived in.
    if (seq !== this.commandsRequestSeq) return null
    if (typeof result === 'string') {
      this.commandsError = result
      return result
    }
    this.commandsError = null
    this.commands = result
    return null
  }

  // launch opens the ledger at the first step still waiting. Evidence
  // that arrived while it was closed turns green once Wizard.svelte's
  // open-time read lands: the ledger held here may be the sign-in one,
  // so the wizard reads it again and re-places the run on it (#1404).
  launch() {
    this.steps = SETUP_STEPS
    this.finishTo = 'fall'
    // The first-run ledger is about the instance, not about whichever
    // router a Re-enrol… walk was in the middle of. close() leaves that
    // walk's state behind -- deliberately, so reopening the same door
    // resumes it -- so this door clears it, or Run setup… would show
    // Name your router already done, and Send logs would offer that
    // other router's live token to reroll (#1284).
    this.ledgerDevice = ''
    this.addingRouter = false
    this.tokenDevice = ''
    this.token = ''
    this.clearEnrolment()
    this.walkMintedAt = ''
    this.pane = firstOpenStep(this.ledger)
    this.showStepList = false
    this.lostRouterDevice = null
    this.open = true
  }

  // clearEnrolment wipes every field #1291's enrolment step owns. One
  // helper rather than a copy per entry point: the fields must all go
  // together, and they were being cleared in one place out of five.
  // A typed password outliving its walk weakens "a session alone must
  // not mint" to "once per modal", and an expected address outliving
  // one is worse -- open Re-enrol on router A, type A's address, press
  // Escape, open Re-enrol on router B, and the form is pre-filled with
  // A's address with nothing marking it stale. Minting there returns a
  // valid token for B whose window is open to A, so B is refused at
  // accept and the token is spent on nothing. The server cannot catch
  // it: MintEnrolment only checks the address parses.
  clearEnrolment() {
    this.enrolment = null
    this.enrolmentMintedAt = ''
    this.enrolmentError = null
    this.enrolExpectedAddress = ''
    this.enrolPassword = ''
    this.enrolMinting = false
    this.rebindError = null
  }

  // reconcileEnrolment closes the gap the 2026-09-18 audit found
  // (stage 4, finding 14): `refresh()` already polls the device list,
  // which carries the server's own live answer to "is a token still
  // pending for this router" (Device.enrolment.pending), but nothing
  // ever compared it against the cached `enrolment` this object trusts
  // for the countdown. Pending tokens are memory-only server-side, so a
  // restart during the 15-minute window forgets it silently -- the
  // router presents the exact line it was told to paste and is refused
  // with no error -- while the wizard's own clock ran on regardless.
  // Once the poll says nothing is pending any more, the cached token is
  // either spent or gone; either way there is nothing left to count
  // down, so it is cleared the same way clearEnrolment does.
  private reconcileEnrolment(devices: Device[]): void {
    if (!this.enrolment || !this.ledgerDevice) return
    // Only acts once the poll actually names this router: an empty or
    // partial device list (a poll that has not caught up yet, or does
    // not carry this router for some other reason) says nothing either
    // way and must not be read as "the token is gone".
    const row = devices.find((d) => d.id === this.ledgerDevice)
    if (row && !row.enrolment?.pending) {
      this.enrolment = null
      this.enrolmentMintedAt = ''
    }
  }

  // openAddRouter is the fleet's Add a router action and the Entities
  // berth (#1284): the same ledger, opened at Name your router with no
  // router yet in hand. The certificate step is not in front of it --
  // that is an instance question, asked once.
  openAddRouter() {
    this.steps = ROUTER_STEPS
    this.finishTo = 'fleet'
    this.ledgerDevice = ''
    this.addingRouter = true
    this.tokenDevice = ''
    this.token = ''
    this.clearEnrolment()
    this.walkMintedAt = ''
    this.pane = 1
    this.showStepList = false
    this.lostRouterDevice = null
    this.reEnrolling = false
    this.open = true
  }

  // openReEnrol is a router row's Re-enrol… (#1284): the same ledger,
  // opened at Send logs for a router that already exists, with a fresh
  // token. The router is already named, so the step before it has
  // nothing left to ask. The ingest token is kept only if it is this
  // router's own.
  openReEnrol(device: string) {
    const held = this.tokenDevice === device ? this.token : ''
    this.openAddRouter()
    this.ledgerDevice = device
    this.tokenDevice = device
    this.token = held
    this.pane = this.steps.indexOf('syslog') + 1
    this.reEnrolling = true
  }

  // createRouter is the name step's own act: naming a router is what
  // creates it, so there is one call and not a field plus a save. The
  // new row becomes this walk's router, and the token the next step
  // mints belongs to it.
  //
  // The record is made before the password is checked, so a walk left at a
  // wrong password leaves one behind. A refused name whose record was never
  // finished is therefore taken up rather than refused (#1547): the caller
  // goes on to mint for it, which still asks for the password. Judged on a
  // fresh read only.
  async createRouter(name: string): Promise<string | null> {
    const result = await createDevice(name)
    if (typeof result === 'string') {
      const id = name.trim()
      await this.refresh()
      // A walk opened for another router meanwhile keeps its own.
      if (this.error !== null || this.ledgerDevice || !this.neverFinished(id)) return result
      this.walkIsFor(id)
      return null
    }
    this.walkIsFor(result.id)
    // The new row has to be in `devices` before the ledger is rebuilt,
    // or the name step reads "no router yet" until the next poll tick
    // and the operator watches their own act not happen.
    await this.refresh()
    return null
  }

  private walkIsFor(id: string) {
    this.ledgerDevice = id
    this.tokenDevice = id
    this.token = ''
  }

  // neverFinished: a router record nothing has come of -- not declared in
  // config.yaml, never enrolled, nothing sent and nothing pushed. A pending
  // enrolment does not count: minting again replaces it, as Reroll does.
  private neverFinished(id: string): boolean {
    const d = this.devices.find((x) => x.id === id)
    if (!d || d.configured || d.acceptedIp || d.enrolledAt || d.eventCount !== 0) return false
    const pushed = this.status?.devices.find((x) => x.device === id)?.pushedKinds
    return Object.keys(pushed ?? {}).length === 0
  }

  // mintEnrolmentToken is the Send logs step acting before it waits
  // (#1281), and the same call is Reroll -- re-minting is what the
  // control does, which is why there is no second endpoint for it. The
  // value comes back once and is written into the last line of the
  // block the server renders.
  //
  // ingest runs between the mint and the block: it makes the ingest token
  // if the walk needs one, and returns why it could not. The block is then
  // asked for once, with both tokens -- never first without the ingest
  // token, which the server answers with blank push and backup parts.
  async mintEnrolmentToken(ingest: () => Promise<string | null> = async () => null): Promise<MintOutcome> {
    if (!this.ledgerDevice) {
      this.enrolmentError = 'Name the router first — a token is minted for a named router.'
      return 'refused'
    }
    if (!this.enrolExpectedAddress.trim()) {
      this.enrolmentError =
        'Give the router’s own address first — the enrolment window opens for that address and nothing else.'
      return 'refused'
    }
    // The mint button disables itself while this runs, but the address
    // field's Enter key calls straight in here and never saw that
    // button. Two quick presses minted twice, and the second
    // invalidates the first -- which the operator may already have
    // pasted into the router. The guard belongs here, where both
    // entry points meet, the same way rebinding's does.
    if (this.enrolMinting) return 'refused'
    if (!this.enrolPassword) {
      this.enrolmentError = 'Enter your password to mint an ingest token.'
      return 'refused'
    }
    this.enrolmentError = null
    this.enrolMinting = true
    // Captured before the await: a slow mint can still be in flight once
    // the operator has clicked Back, Next, closed the modal, or opened a
    // different router's walk. Applying it then would flash a token or a
    // refusal that belongs to a pane nobody is looking at any more (v0.6.0
    // audit Lows, F4).
    const requestPane = this.pane
    const requestDevice = this.ledgerDevice
    let result: EnrolmentToken | string
    try {
      result = await mintEnrolment(
        this.ledgerDevice,
        this.enrolPassword,
        this.enrolExpectedAddress.trim(),
      )
    } catch (err) {
      result = err instanceof Error ? err.message : String(err)
    } finally {
      // Cleared whatever happened. A wrong password must be retyped,
      // and a right one must not linger for the rest of the walk --
      // holding a session is deliberately not enough to mint.
      this.enrolPassword = ''
      this.enrolMinting = false
    }
    if (!this.open || this.pane !== requestPane || this.ledgerDevice !== requestDevice) return 'refused'
    if (typeof result === 'string') {
      this.enrolmentError = result
      return 'refused'
    }
    const minted = result.token
    this.enrolment = result
    this.enrolmentMintedAt = new Date().toISOString()
    if (!this.walkMintedAt) this.walkMintedAt = this.enrolmentMintedAt
    let failed = await ingest()
    // Closed, or opened for another router, while that was in flight.
    if (this.enrolment?.token !== minted) return 'refused'
    if (failed === null) {
      // Re-render the block so its last line carries the token just
      // minted -- the server writes that line, and this is the only call
      // that tells it which token to write.
      const refused = await this.refreshCommands({ device: this.ledgerDevice, token: this.heldToken })
      if (this.enrolment?.token !== minted) return 'refused'
      if (refused === null) return 'minted'
      failed = couldNot('build', 'the block to paste', refused)
    }
    this.enrolmentError = failed
    return 'failed'
  }

  // rebindEnrolmentWindow points the pending enrolment window at an
  // address the listener turned away (#1291, ruling 23a) -- the
  // operator named the wrong one, their router was refused at accept,
  // and this is the one click that fixes it. The token is untouched, so
  // nothing is pasted into the router again and no password is asked
  // for: rebinding grants no acceptance on its own.
  async rebindEnrolmentWindow(address: string): Promise<void> {
    if (!this.ledgerDevice || this.enrolRebinding) return
    this.rebindError = null
    this.enrolRebinding = true
    let result: string | null
    try {
      result = await rebindEnrolment(this.ledgerDevice, address)
    } catch (err) {
      result = err instanceof Error ? err.message : String(err)
    } finally {
      this.enrolRebinding = false
    }
    if (result) {
      this.rebindError = result
      return
    }
    this.enrolExpectedAddress = address
    await this.refreshRefused()
  }

  // refreshRefused reads the dropped-line addresses (#1281), polled
  // beside the status while the modal is open. A failure reads as
  // "nothing refused" rather than as a page-wide error: this list
  // explains a silence, it is not the silence itself.
  async refreshRefused(): Promise<void> {
    try {
      this.refused = await fetchRefusedSenders()
    } catch {
      this.refused = []
    }
  }

  // openLostRouter is the Settings backups group's "is it gone?" link
  // (#394, round 44's amended receipt): it jumps straight to step 6,
  // marked for device, rather than the ordinary "first step still
  // waiting" the ledger would otherwise pick -- an admin who has just
  // asked "is it gone?" already knows steps 1-5 are done; showing them
  // the ledger again would bury the one thing they came for.
  //
  // The backup step's own position, looked up rather than written as a
  // number: it is the sixth of the first-run ledger and the fifth of
  // the router one (#1284), so a literal would be wrong in one of them.
  openLostRouter(device: string) {
    this.steps = SETUP_STEPS
    this.finishTo = 'fall'
    this.lostRouterDevice = device
    this.pane = this.steps.indexOf('backup') + 1
    this.showStepList = false
    this.open = true
  }

  close() {
    this.open = false
    this.lostRouterDevice = null
    // Escape and the X land here. Whatever was typed into the mint form
    // goes with the walk it was typed in, rather than waiting to
    // pre-fill the next router's.
    this.clearEnrolment()
    this.walkMintedAt = ''
    // A closed-without-minting Re-enrol… walk must not force Mint on
    // whatever this router's next, unrelated open turns out to be.
    this.reEnrolling = false
  }

  // maybeAutoLaunch is the record's first-run rule: first admin sign-in
  // with no router sending, after the shell has painted. The caller owns
  // "after the shell has painted" and the role check; what is decided
  // here is the once-ness and the "nothing has arrived and nothing has
  // been decided" test.
  //
  // A ledger carrying any mark suppresses it. Someone who has already
  // skipped or forced a step has been through this modal, and reopening
  // it unasked would be the interface disagreeing with a decision it
  // asked them to record.
  //
  // The once-ness is spent on the first *answerable* call, not on the
  // first launch. That distinction is the whole of it: gating on "is it
  // open" instead would re-arm the moment the operator closed the modal,
  // and reopen it under them -- an explicit close that undoes itself is
  // worse than no close at all.
  // wouldAutoLaunch is maybeAutoLaunch's test without its side effects:
  // the journey (#1386) asks it under the held door, and then spends the
  // slot and launches itself, or lets the door down.
  wouldAutoLaunch(hasDevices: boolean): boolean {
    if (this.autoLaunched) return false
    if (!this.status) return false
    return !hasDevices && this.marks.length === 0
  }

  maybeAutoLaunch(hasDevices: boolean) {
    if (this.autoLaunched) return
    // No ledger yet means no answer yet, not an answer of "no".
    if (!this.status) return
    this.autoLaunched = true
    if (hasDevices || this.marks.length > 0) return
    this.launch()
  }

  // markAutoLaunchSpent lets a caller that opens the wizard through its
  // own path (the journey, #646) spend this once-only slot itself,
  // without also launching from here. Without it, the ordinary
  // maybeAutoLaunch check would still be unspent the next time its
  // conditions are re-evaluated and would reopen a wizard something else
  // just opened and handed off.
  markAutoLaunchSpent() {
    this.autoLaunched = true
  }

  goTo(pane: number) {
    if (pane < 1 || pane > this.finishPane) return
    this.pane = pane
  }

  back() {
    this.goTo(this.pane - 1)
  }

  next() {
    this.goTo(this.pane + 1)
  }

  // record writes one step decision and refreshes the ledger from the
  // server rather than patching it locally: the mark that matters is the
  // one the server actually holds, and a client that drew its own would
  // be reporting its intention rather than the record.
  async record(step: number, outcome: 'skipped' | 'forced', note: string): Promise<string | null> {
    const result = await markSetupStep(step, outcome, note)
    if (typeof result === 'string') {
      this.error = result
      return result
    }
    await this.refresh()
    return null
  }

  // reset puts every field back to what its initialiser holds, for
  // #1083's rule: signing out must not leave one account's state for
  // whoever signs in next on this tab. wizardState was missed from that
  // batch (v0.6.0 pre-release audit, Security stage) and it carries
  // more than a view position -- `token` is a router ingest token, and
  // `backups` is an admin-only read that decided, among other things,
  // whether the minted history key was still needed.
  //
  // commandsRequestSeq is bumped rather than zeroed: a reply still in
  // flight from the previous session must be discarded when it lands,
  // and zeroing would let it pass the sequence check instead.
  reset() {
    this.open = false
    this.steps = SETUP_STEPS
    this.finishTo = 'fall'
    this.ledgerDevice = ''
    this.addingRouter = false
    this.clearEnrolment()
    this.walkMintedAt = ''
    this.refused = []
    this.pane = 1
    this.status = null
    this.devices = []
    this.error = null
    this.showStepList = false
    this.lostRouterDevice = null
    this.reEnrolling = false
    this.pickedVersion = ''
    this.token = ''
    this.tokenDevice = ''
    this.commands = null
    this.commandsError = null
    this.commandsRequestSeq++
    this.backups = null
    this.autoLaunched = false
    this.address = ''
    this.addressInitialized = false
    this.addressSaveError = null
    this.syslogCopiedAddress = null
    this.backupTransport = 'sftp'
    this.backupTransportInitialized = false
    this.backupTransportError = null
  }
}

export const wizardState = new WizardState()
