# Changelog

## 0.1.1 - 2026-12-28

### Security

- Without the `tailscale` command, an address on another VPN or a carrier's network could be taken for Tailscale's and opened. The interface now has to carry Tailscale's own IPv6 prefix.
- `https: { http: "serve" }` together with Vite's `server.https` answered any hostname. It now redirects.

### Fixed

- Idle connections on the HTTPS port are closed when the client leaves or the server stops.
- `onError: "local"` and `"fail"` no longer ask Tailscale again every few seconds.
- An address whose port was busy is opened once the port is free.
- A certificate is renewed while the server runs.
- `vite preview` lists its URLs before the shortcut help.

## 0.1.0 - 2026-12-27

First release.

- Dev and preview servers answer on this machine's Tailscale addresses and MagicDNS names, with no `--host` and no `allowedHosts`.
- `https` serves the tailnet with the machine's Tailscale certificate.
- Tailscale coming up after Vite is picked up without a restart.
