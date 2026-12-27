import type { Logger, Plugin, PreviewServer, ViteDevServer } from "vite";
import { createAccess, NAME, type Reach, urlHost } from "./access.ts";
import type { TailnetOptions } from "./options.ts";
import type { Target } from "./relay.ts";
import { allowedHosts, type Source, type Tailnet } from "./tailscale.ts";

type AnyServer = ViteDevServer | PreviewServer;

/** The server's own URL moved to the tailnet, so the base path carries over. */
function tailnetUrl(
	server: AnyServer,
	{ protocol, port }: Reach,
	host: string,
): string {
	const own = server.resolvedUrls?.local[0] ?? server.resolvedUrls?.network[0];
	const url = new URL(own ?? "http://localhost/");
	url.protocol = protocol;
	url.hostname = host;
	url.port = String(port);
	return url.href;
}

/** Lists the tailnet's URLs, in place of the bare address when Vite lists that already. */
function addUrls(server: AnyServer, reach: Reach): string[] {
	const { short, interfaceName } = reach;
	const entries = [
		{ url: tailnetUrl(server, reach, reach.host), label: interfaceName },
	];
	if (short) {
		entries.push({
			url: tailnetUrl(server, { ...reach, protocol: "http:" }, short.host),
			label: short.redirects ? "redirects to HTTPS" : interfaceName,
		});
	}

	const urls = server.resolvedUrls;
	if (urls) {
		const bare = reach.addresses.map((address) =>
			tailnetUrl(server, reach, urlHost(address)),
		);
		const fresh = entries.filter(({ url }) => !urls.network.includes(url));
		const listed = urls.network.findIndex((entry) => bare.includes(entry));
		const [at, replaced] =
			listed === -1 ? [urls.network.length, 0] : [listed, 1];
		// Vite prints the labels by position, so both lists change together.
		if (fresh.length > 0) {
			urls.network.splice(at, replaced, ...fresh.map(({ url }) => url));
			urls.networkInterfaceNames?.splice(
				at,
				replaced,
				...fresh.map(({ label }) => label),
			);
		}
	}
	return entries.map(({ url }) => url);
}

function announce(server: AnyServer, logger: Logger): (reach: Reach) => void {
	return (reach) => {
		const urls = addUrls(server, reach).join(" or ");
		logger.info(`[${NAME}] Tailscale is up: ${urls}`);
	};
}

export function createPlugin(options: TailnetOptions, source: Source): Plugin {
	const enabled = options.enabled ?? true;
	let tailnet: Tailnet;

	const accessTo = (target: Target, targetIsTls: boolean, logger: Logger) =>
		createAccess({ target, targetIsTls, tailnet, options, source, logger });

	return {
		name: NAME,
		apply: (_config, env) => enabled && env.command === "serve",

		async config(config) {
			tailnet = await source.find();
			const hosts = allowedHosts(tailnet, options.allowedHosts ?? "machine");
			// `true` already lets every host in, and a list would narrow it.
			const open = config.server?.allowedHosts === true;
			// Preview takes the dev server's list unless it was given its own.
			const ownPreview = Array.isArray(config.preview?.allowedHosts);
			return {
				...(open ? {} : { server: { allowedHosts: hosts } }),
				...(ownPreview ? { preview: { allowedHosts: hosts } } : {}),
			};
		},

		async configureServer(server) {
			const { httpServer, config } = server;
			if (!httpServer) return;
			const access = accessTo(
				httpServer,
				Boolean(config.server.https),
				config.logger,
			);
			await access.prepare();

			// Wrapped so the tailnet URL is in place before Vite prints its URLs.
			const listen = server.listen;
			server.listen = async (...args) => {
				const listening = await listen(...args);
				const reach = await access.open();
				if (reach) addUrls(server, reach);
				access.watch(announce(server, config.logger));
				return listening;
			};
		},

		async configurePreviewServer(server) {
			const { httpServer, config } = server;
			const access = accessTo(
				httpServer,
				Boolean(config.preview.https),
				config.logger,
			);
			await access.prepare();

			// Preview has no listen to wrap, so its URLs wait for the tailnet's.
			let opened: Promise<Reach | undefined> = Promise.resolve(undefined);
			httpServer.once("listening", () => {
				opened = access.open();
				access.watch(announce(server, config.logger));
			});
			const printUrls = server.printUrls;
			server.printUrls = () => {
				void opened.then((reach) => {
					if (reach) addUrls(server, reach);
					printUrls();
				});
			};
		},
	};
}
