# vite-plugin-tailnet

Open your Vite dev server from any device on your [Tailscale](https://tailscale.com) network. No `--host`, no `allowedHosts`.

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
➜  Network: http://laptop.yak-bebop.ts.net:5173/  tailscale0
➜  Network: http://laptop:5173/                   tailscale0
```

The Tailscale IPs work too, and so does hot reload.

Needs Vite 5.4.12 or later, Node 22.12 or later, and Tailscale running on the machine. So far it has only been tested on Linux.

## How it works

Vite keeps listening on localhost. The plugin listens on this machine's Tailscale addresses, at the same port, and hands those connections to Vite. Your local network gets nothing.

Drop `--host` if you were using it. The plugin works beside it, but `--host` opens the server to your local network again.

It also adds this machine's MagicDNS names to `server.allowedHosts`. If the `tailscale` command is missing or logged out, the exact name is unknown, so any `.ts.net` name is allowed instead.

Tailscale can come up after Vite does: the plugin notices within a few seconds. `vite preview` is covered as well.

Anyone your tailnet's access rules let reach this machine can open the server and read the source it serves.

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
- On Linux, permission to request certificates: `sudo tailscale set --operator=$USER`. This lets your user control Tailscale on the machine without `sudo`, not only request certificates.

"Access denied" means the second is missing. Being an admin of the tailnet does not grant it, because the Tailscale service on the machine checks your local user.

```ts
tailnet({
	https: {
		// Without a certificate: "http" (default, with a warning), "local" to stay on
		// this machine, "fail" to stop, or a function that returns one of those or
		// a { cert, key } of its own.
		onError: "http",
		// Plain HTTP on the same port: "redirect" (default), "serve" or "refuse".
		http: "redirect",
	},
})
```

With `--host 0.0.0.0` Vite already holds the port on every interface, so the plugin warns and serves HTTP. Drop `--host`, or give the plugin its own `port`.

## Compared with `tailscale serve`

`tailscale serve` can give you a URL with no port, but you set it up for each port and still add the name to `allowedHosts`. This plugin follows whatever port Vite picks and stops when Vite does.

## Limitations

- In middleware mode Vite has no server of its own, so only the hostnames are handled. The framework has to listen on the Tailscale addresses itself.
- With `logLevel: "warn"` or lower Vite prints no URLs. They are still in `server.resolvedUrls`.

## License

MIT
