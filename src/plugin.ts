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

/** Lists the tailnet URL, in place of the bare address when Vite lists that already. */
function addUrl(server: AnyServer, reach: Reach): string {
	const url = tailnetUrl(server, reach, reach.host);
	const urls = server.resolvedUrls;
	if (!urls || urls.network.includes(url)) return url;

	const bare = reach.addresses.map((address) =>
		tailnetUrl(server, reach, urlHost(address)),
	);
	const listed = urls.network.findIndex((entry) => bare.includes(entry));
	if (listed === -1) {
		urls.network.push(url);
		urls.networkInterfaceNames?.push(reach.interfaceName);
	} else {
		urls.network[listed] = url;
	}
	return url;
}

function announce(server: AnyServer, logger: Logger): (reach: Reach) => void {
	return (reach) => {
		logger.info(`[${NAME}] Tailscale is up: ${addUrl(server, reach)}`);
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
				if (reach) addUrl(server, reach);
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
					if (reach) addUrl(server, reach);
					printUrls();
				});
			};
		},
	};
}
