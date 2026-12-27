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

## How it works

Vite keeps listening on localhost. The plugin listens on this machine's Tailscale addresses, at the same port, and hands those connections to Vite. Your local network gets nothing, unlike with `--host`.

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

This uses the machine's own Tailscale certificate, so there is nothing to trust or install. Localhost stays on HTTP. The certificate covers only the full name, so `http://laptop:5173` redirects there. It needs two things set up once:

- HTTPS certificates [enabled for your tailnet](https://tailscale.com/docs/how-to/set-up-https-certificates). This publishes the machine's name in public certificate logs.
- On Linux, permission to request certificates: `sudo tailscale set --operator=$USER`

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

If you also set `server.host` to every interface, give the plugin its own `port` to use HTTPS.

## Limitations

- In middleware mode Vite has no server of its own, so only the hostnames are handled. The framework has to listen on the Tailscale addresses itself.

## License

MIT
