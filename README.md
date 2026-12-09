> [!IMPORTANT]
> **Development disclosure:** MikroView was coded by Claude under human
> direction.

> [!WARNING]
> **Under heavy development:** MikroView is pre-1.0 and still changing
> shape. Not every feature described in the docs is finished, and some do
> not yet work as intended.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="brand/logo-lockup-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="brand/logo-lockup-light.svg">
    <img src="brand/logo-lockup-dark.svg" alt="MikroView" width="280">
  </picture>
</p>

**See what your firewall just did.** MikroView turns your MikroTik
router's firewall log into a live picture of your network: what got in,
what was stopped, and which rule decided.

<p align="center">
  <img src="docs/screenshots/fall-dark.png" alt="The fall, MikroView's opening view: one column for each boundary the router guards, with a mark for every connection that crosses it, a port scan picked out in red, and one column hatched dark because nothing there is logged" width="820" />
</p>

- **Watch it live.** Each boundary your router guards gets its own
  column. Connections show up as they happen: accepted, dropped or
  rejected, with the rule that made the call.
- **See what you are not seeing.** A boundary with no log rule is marked
  dark, so a blank column never passes for a quiet one.
- **Hear about trouble.** Port scans, sudden bursts of traffic and
  repeated tries at SSH, Winbox or remote desktop raise a flag for you to
  look at. You decide what happens next.
- **Your router stays shut.** The router sends its log out. MikroView
  never logs in to it, holds no router password and uses no API.
- **Locked from the first minute.** Nothing is served until you create
  the admin account. Sign-in takes a second step, with an authenticator
  app or a passkey, and the history kept on disk is encrypted.
- **Free.** Open source, self-hosted, one container.

## A map of your network

<p align="center">
  <img src="docs/screenshots/topography-map-dark.png" alt="The map: the internet at the top, the router in the middle and five zones below with their devices, each link labelled with the ports it carried" width="820" />
</p>

The internet on top, your router in the middle, your zones and their
devices below. Each link shows the ports it carried.

## Every line, as it arrives

<p align="center">
  <img src="docs/screenshots/stream-dark.png" alt="The stream: a live table of firewall events, each row with its verdict, chain, source, destination, port and the rule that decided" width="820" />
</p>

The full log as a live table. Click any value to filter by it, or save
what you see as a CSV file.

## Set up with one paste

<p align="center">
  <img src="docs/screenshots/setup-wizard-ledger.png" alt="The setup wizard on its first step: the steps down the left, and the router's name and address with two yes or no questions on the right" width="620" />
</p>

Answer a few questions and the wizard writes the router commands with
your values filled in. Nothing touches the router until you paste them.

## Try it

You need Docker, and a MikroTik router on RouterOS 7.23+.

```sh
curl -fsSL https://raw.githubusercontent.com/tomlawesome/mikroview/main/install.sh | sh
```

Open the address it prints and follow the wizard.
[docs/install.md](docs/install.md) walks through each step, and has the
by-hand way if you would rather not run a script.

## Docs

- [Install](docs/install.md) and [upgrade](docs/upgrades.md)
- [Set up the router](docs/routeros-setup.md)
- [Read the opening view](docs/reading-the-fall.md)
- [Everything it does](docs/features.md)
- [Settings reference](docs/configuration.md)
- [Second step at sign-in](docs/authenticator-app.md)
- Security: [how it is built](docs/security-by-design.md) and
  [how to report a problem](SECURITY.md)
- [Work on the code](docs/development.md). Pull requests are not
  accepted; you are free to fork.

## Licence

Free and open source under the [GNU AGPL v3.0](LICENSE). Use it, change
it and host it yourself at no cost. If you change it and offer it to
others over a network, the AGPL asks you to publish your changes under
the same licence.

MikroView is an independent, community project, not affiliated with or
endorsed by MikroTik. RouterOS is a trademark of MikroTikls SIA.
