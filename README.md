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

MikroView shows you what your MikroTik firewall is doing, while it does
it.

RouterOS already logs every connection the firewall accepts, drops or
rejects. It just hands them to you as a scrolling wall of text.
MikroView takes that same log and draws it.

<p align="center">
  <img src="docs/screenshots/fall-dark.png" alt="The fall, MikroView's opening view: one column for each boundary the router guards, with a mark for every connection that crosses it, a port scan picked out in red, and one column hatched dark because nothing there is logged" width="820" />
</p>

This is the screen you land on. I call it the fall. Each column is one
boundary the router guards, such as traffic arriving from the internet
or your LAN talking to the IoT network, and the marks are connections
crossing it, newest at the top.

The hatched column is the one I would look at first. That boundary has
no log rule, so MikroView says so, where an empty column could be taken
for a quiet one. That is also the catch with the whole thing: it can
only show what your firewall rules log. There is a page that takes your
router's export and hands it back with logging switched on for the rules
that lack it.

It watches for a few things too: port scans, a sudden jump in traffic,
someone trying SSH, Winbox or remote desktop over and over. When it
spots one it raises a flag and leaves the rest to you. It never changes
anything on the router, and it could not if it tried. The router sends
its log out over TLS and MikroView never logs in to it, so there is no
router password to keep and no API access to grant.

## The map

<p align="center">
  <img src="docs/screenshots/topography-map-dark.png" alt="The map: the internet at the top, the router in the middle and five zones below with their devices, each link labelled with the ports it carried" width="820" />
</p>

Internet at the top, router in the middle, your networks and the
devices on them underneath. The labels on the lines are the ports that
were really used.

## The log

<p align="center">
  <img src="docs/screenshots/stream-dark.png" alt="The stream: a live table of firewall events, each row with its verdict, chain, source, destination, port and the rule that decided" width="820" />
</p>

Sometimes you just want the log. It is here as a table that fills in
live, with the rule that decided on every row. Click a value to filter
on it. There is a CSV button.

## Trying it

<p align="center">
  <img src="docs/screenshots/setup-wizard-ledger.png" alt="The setup wizard on its first step: the steps down the left, and the router's name and address with two yes or no questions on the right" width="620" />
</p>

It is one command on a machine with Docker, then one paste into the
router. You need RouterOS 7.23+.

```sh
curl -fsSL https://raw.githubusercontent.com/tomlawesome/mikroview/main/install.sh | sh
```

The script prints an address. Open it and create the admin account. It
asks for a setup code from the container's log, so that only someone
with access to the host can claim it, and it makes you set up a second
step for signing in, with an authenticator app or a passkey. After that
a wizard asks for the router's name and address and writes the RouterOS
commands for you. Nothing happens on the router until you paste them.

If you would rather not pipe a script into a shell,
[docs/install.md](docs/install.md) has the same steps by hand.

## More to read

- [Install](docs/install.md) and [upgrade](docs/upgrades.md)
- [Set up the router](docs/routeros-setup.md)
- [Read the opening view](docs/reading-the-fall.md)
- [Everything it does](docs/features.md)
- [Settings reference](docs/configuration.md)
- [Second step at sign-in](docs/authenticator-app.md)
- Security: [how it is built](docs/security-by-design.md) and
  [how to report a problem](SECURITY.md)
- [Work on the code](docs/development.md). I do not take pull requests,
  but you are free to fork.

## Licence

MikroView is free and open source under the [GNU AGPL v3.0](LICENSE).
Run it, change it, host it yourself; it costs nothing. If you change it
and offer it to other people over a network, the AGPL asks you to
publish your changes under the same licence.

MikroView is an independent, community project, not affiliated with or
endorsed by MikroTik. RouterOS is a trademark of MikroTikls SIA.
