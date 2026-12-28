# vite-plugin-tailnet

Open your Vite dev server from any device on your [Tailscale](https://tailscale.com) network. No `allowedHosts` to keep up, and nothing opened to your local network.

```bash
bun add -d vite-plugin-tailnet # or npm install -D, pnpm add -D
```

```ts
import { defineConfig } from "vite";
import tailnet from "vite-plugin-tailnet";

export default defineConfig({
	plugins: [tailnet()],
});
```

```
➜  Local:   http://localhost:5173/
➜  Network: http://laptop.yak-bebop.ts.net:5173/
➜  Network: http://laptop:5173/
```

The Tailscale IPs work too, and so does hot reload.

Needs Vite 5.4.12 or later, Node 22.12 or later, and Tailscale running on the machine. So far it has only been tested on Linux.

## How it works

Vite keeps listening on localhost. The plugin listens on this machine's Tailscale addresses, at the same port, and hands those connections to Vite.

Drop `--host` if you were using it: it opens the server to your local network, and it takes the port HTTPS needs.

It also adds this machine's MagicDNS names to `server.allowedHosts`. If the `tailscale` command is missing or logged out, the exact name is unknown, so any `.ts.net` name is allowed instead.

Tailscale can come up after Vite does: the plugin notices within a few seconds. `vite preview` is covered as well.

Anyone your tailnet's access rules let reach this machine can open the server and read the source it serves. That applies to everyone who shares this Vite config and has Tailscale running.

## Options

Everything is optional.

| Option | Default | |
| --- | --- | --- |
| `enabled` | `true` | `false` leaves Vite as it was. Off by default under Vitest. |
| `port` | Vite's port | A different port on the Tailscale addresses. |
| `allowedHosts` | `"machine"` | `"tailnet"` allows every name in your tailnet. |
| `https` | `false` | Serve the tailnet over HTTPS. |

## HTTPS

Browsers turn off WebGPU, service workers, clipboard access and more on plain `http://` pages, except on localhost. The tailnet is already encrypted, but the browser cannot know that. If your page needs those features on another device:

```ts
tailnet({ https: true })
```

```
➜  Local:   http://localhost:5173/
➜  Network: https://laptop.yak-bebop.ts.net:5173/  tailscale0
➜  Network: http://laptop:5173/                    redirects to HTTPS
```

This uses the machine's own Tailscale certificate, so other devices trust it already. Localhost stays on HTTP. The certificate covers only the full name, which is why the short one redirects and `https://laptop:5173` gives a warning.

Two things need setting up once:

- HTTPS certificates [enabled for your tailnet](https://tailscale.com/docs/how-to/set-up-https-certificates). This publishes the machine's name in public certificate logs.
- On Linux, permission to request certificates: `sudo tailscale set --operator=$USER`. Without it you get "Access denied", even as a tailnet admin. It lets your user control Tailscale on this machine without `sudo`.

### Changing the defaults

```ts
tailnet({
	https: {
		// Without a certificate: "http" (default, with a warning), "local" to stay on
		// this machine, "fail" to stop Vite from starting, or a function that returns
		// one of those or a { cert, key } of its own.
		onError: "http",
		// Plain HTTP on the same port: "redirect" (default), "serve" or "refuse".
		http: "redirect",
	},
})
```

## Compared with `tailscale serve`

`tailscale serve` can give you a URL with no port, but you set it up for each port and still add the name to `allowedHosts`. This plugin follows whatever port Vite picks and stops when Vite does.

## Limitations

- In middleware mode Vite has no server of its own, so only the hostnames are handled. The framework has to listen on the Tailscale addresses itself.
- With `logLevel: "warn"` or lower Vite prints no URLs. They are still in `server.resolvedUrls`.

## License

MIT
