import type { Logger, Plugin, PreviewServer, ViteDevServer } from "vite";
import { createAccess, type Reach } from "./access.ts";
import { NAME, toError, urlHost } from "./mode.ts";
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
function addUrls(
	server: AnyServer,
	reach: Reach,
	allowed: string[] | true | undefined,
): string[] {
	const { short, interfaceName } = reach;
	const entries = [
		{ url: tailnetUrl(server, reach, reach.host), label: interfaceName },
	];
	// The name can differ from the one known when Vite fixed its list.
	if (short && (allowed === true || allowed?.includes(short.host))) {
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

function announcement(urls: string[]): string {
	return `[${NAME}] Now on your tailnet: ${urls.join(" or ")}`;
}

export function createPlugin(options: TailnetOptions, source: Source): Plugin {
	let tailnet: Tailnet;

	const accessTo = (target: Target, targetIsTls: boolean, logger: Logger) =>
		createAccess({ target, targetIsTls, tailnet, options, source, logger });

	return {
		name: NAME,
		apply: (_config, env) =>
			options.enabled !== false && env.command === "serve",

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
			const { logger, server: settings } = config;
			const access = accessTo(httpServer, Boolean(settings.https), logger);
			await access.prepare();

			// Wrapped so the tailnet URL is in place before Vite prints its URLs.
			const listen = server.listen;
			server.listen = async (...args) => {
				const listening = await listen(...args);
				const reach = await access.open();
				if (reach) addUrls(server, reach, settings.allowedHosts);
				access.watch((late) => {
					const urls = addUrls(server, late, settings.allowedHosts);
					logger.info(announcement(urls));
				});
				return listening;
			};
		},

		async configurePreviewServer(server) {
			const { httpServer, config } = server;
			const { logger, preview: settings } = config;
			const access = accessTo(httpServer, Boolean(settings.https), logger);
			await access.prepare();

			// Preview has no listen to wrap, so URLs asked for too early wait their turn.
			let opening: Promise<void> | undefined;
			httpServer.once("listening", () => {
				opening = access
					.open()
					.then((reach) => {
						if (reach) addUrls(server, reach, settings.allowedHosts);
					})
					.catch((error) => logger.error(toError(error).message))
					.finally(() => {
						opening = undefined;
						access.watch((late) => {
							const urls = addUrls(server, late, settings.allowedHosts);
							logger.info(announcement(urls));
						});
					});
			});
			const printUrls = server.printUrls;
			server.printUrls = () => {
				if (opening) void opening.then(printUrls);
				else printUrls();
			};
		},
	};
}
