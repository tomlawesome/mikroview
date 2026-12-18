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

**A live view of your MikroTik firewall.**

RouterOS can log every connection its firewall accepts, drops or
rejects, but reading that log means scrolling through raw text.
MikroView reads it as it arrives and turns it into a picture of your
network: what is crossing each boundary, what is being stopped, and
which rule made the call.

<p align="center">
  <img src="docs/screenshots/fall-dark.png" alt="The fall, MikroView's opening view: one column for each boundary the router guards, with a mark for every connection that crosses it, a port scan picked out in red, and one column hatched dark because nothing there is logged" width="820" />
</p>

The opening view gives each boundary your router guards its own column,
from the internet into your LAN to your LAN into the IoT network, and
adds a mark for every connection as it happens. A port scan stands out
in red. A hatched column is one your firewall rules don't log at all,
so you know the difference between a quiet link and one nobody is
watching.

MikroView also looks out for the usual trouble: port scans, sudden
bursts of traffic, and repeated attempts at SSH, Winbox or remote
desktop. It flags them and leaves the response to you. It can't change
anything on the router. The router sends its log out over TLS and
MikroView never logs in, so there's no router password or API access
to hand over.

## Map

<p align="center">
  <img src="docs/screenshots/topography-map-dark.png" alt="The map: the internet at the top, the router in the middle and five zones below with their devices, each link labelled with the ports it carried" width="820" />
</p>

Your network as the firewall sees it: the internet, the router, and the
zones and devices behind it, with each link labelled by the ports that
actually crossed it.

## Stream

<p align="center">
  <img src="docs/screenshots/stream-dark.png" alt="The stream: a live table of firewall events, each row with its verdict, chain, source, destination, port and the rule that decided" width="820" />
</p>

When you want the detail, the stream is the full log as a live table,
with the deciding rule on every row. Click any value to filter on it,
and export what you're looking at to CSV.

## Getting started

<p align="center">
  <img src="docs/screenshots/setup-wizard-ledger.png" alt="The setup wizard on its first step: the steps down the left, and the router's name and address with two yes or no questions on the right" width="620" />
</p>

You need a machine running Docker and a MikroTik router on
RouterOS 7.23+.

```sh
curl -fsSL https://raw.githubusercontent.com/tomlawesome/mikroview/main/install.sh | sh
```

The installer prints an address to open. Creating the admin account
takes a one-time code from the container log, so only someone with
access to the host can claim it, and a second sign-in step with an
authenticator app or a passkey. A short wizard then asks about your
router and writes the RouterOS commands with your details filled in.
Nothing changes on the router until you paste them.

If your rules don't log everything yet, MikroView can take your
firewall export and give it back with logging added where it's missing.

Rather not pipe a script into a shell? [docs/install.md](docs/install.md)
covers the manual install.

## Documentation

- [Install](docs/install.md) and [upgrade](docs/upgrades.md)
- [Set up the router](docs/routeros-setup.md)
- [Read the opening view](docs/reading-the-fall.md)
- [Everything it does](docs/features.md)
- [Settings reference](docs/configuration.md)
- [Second step at sign-in](docs/authenticator-app.md)
- [The Glass theme](docs/glass-theme.md)
- Security: [how it is built](docs/security-by-design.md) and
  [how to report a problem](SECURITY.md)
- [Work on the code](docs/development.md). Pull requests aren't
  accepted, but forks are welcome.

## Licence

MikroView is free and open source under the [GNU AGPL v3.0](LICENSE).
Run it, change it and host it yourself. If you offer a modified version
to others over a network, the AGPL asks you to publish your changes
under the same licence.

MikroView is an independent, community project, not affiliated with or
endorsed by MikroTik. RouterOS is a trademark of MikroTikls SIA.
