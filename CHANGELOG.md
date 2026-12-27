# Changelog

## 0.1.0 - 2026-12-27

First release.

- Dev and preview servers answer on this machine's Tailscale addresses and MagicDNS names, with no `--host` and no `allowedHosts`.
- `https` serves the tailnet with the machine's Tailscale certificate.
- Tailscale coming up after Vite is picked up without a restart.
