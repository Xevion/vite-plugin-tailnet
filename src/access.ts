import { isIPv6 } from "node:net";
import type { Logger } from "vite";
import type { Credentials, HttpsOptions, TailnetOptions } from "./options.ts";
import {
	covers,
	type Handler,
	relay,
	type Target,
	terminateTls,
} from "./relay.ts";
import type { Source, Tailnet } from "./tailscale.ts";

export const NAME = "vite-plugin-tailnet";

/** How the tailnet is served. */
type Mode =
	| { kind: "http" }
	| { kind: "https"; host: string; credentials: Credentials }
	| { kind: "local" };

/** Where the server can be reached over the tailnet. */
export interface Reach {
	protocol: "http:" | "https:";
	host: string;
	port: number;
	addresses: string[];
	interfaceName?: string;
	/** The plain HTTP way in by the machine's short name, where there is one. */
	short?: { host: string; redirects: boolean };
}

export interface Access {
	/** Settles HTTPS before the server listens, so a refusal can stop it starting. */
	prepare(): Promise<void>;
	/** Listens on the tailnet's addresses. Call once the server itself listens. */
	open(): Promise<Reach | undefined>;
	/** Waits for Tailscale to come up later, and reports each new way in. */
	watch(onReach: (reach: Reach) => void): void;
}

function httpsOptions({ https }: TailnetOptions): HttpsOptions | undefined {
	if (!https) return undefined;
	return https === true ? {} : https;
}

export function urlHost(address: string): string {
	return isIPv6(address) ? `[${address}]` : address;
}

function displayHost({ dnsName, magicDns, addresses }: Tailnet): string {
	if (magicDns && dnsName) return dnsName;
	return urlHost(addresses[0] ?? "");
}

async function chooseMode(
	options: HttpsOptions | undefined,
	tailnet: Tailnet,
	source: Source,
	logger: Logger,
): Promise<Mode> {
	if (!options) return { kind: "http" };
	const { onError = "http" } = options;
	const { dnsName } = tailnet;
	try {
		if (!dnsName) throw new Error("this machine's MagicDNS name is unknown");
		const credentials = await source.certificate(dnsName);
		return { kind: "https", host: dnsName, credentials };
	} catch (cause) {
		const error = cause instanceof Error ? cause : new Error(String(cause));
		const decision =
			typeof onError === "function" ? await onError(error) : onError;
		if (typeof decision === "object") {
			const host = dnsName ?? displayHost(tailnet);
			return { kind: "https", host, credentials: decision };
		}
		const message = `[${NAME}] No HTTPS certificate: ${error.message}`;
		if (decision === "fail") throw new Error(message, { cause: error });
		const outcome =
			decision === "http"
				? "Serving the tailnet over HTTP instead."
				: "Staying on this machine only.";
		logger.warn(`${message}\n${outcome}`);
		return { kind: decision };
	}
}

export function createAccess(context: {
	target: Target;
	targetIsTls: boolean;
	tailnet: Tailnet;
	options: TailnetOptions;
	source: Source;
	logger: Logger;
}): Access {
	const { target, targetIsTls, options, source, logger } = context;
	const https = httpsOptions(options);
	/** Addresses already served, already covered, or refused once. */
	const settled = new Set<string>();
	let { tailnet } = context;
	let mode: Mode | undefined;

	async function prepare(): Promise<void> {
		if (mode || tailnet.addresses.length === 0) return;
		mode = await chooseMode(https, tailnet, source, logger);
	}

	function shortName(): Reach["short"] {
		const host = tailnet.machine;
		if (!tailnet.magicDns) return undefined;
		if (mode?.kind !== "https") {
			return targetIsTls ? undefined : { host, redirects: false };
		}
		const plain = https?.http ?? "redirect";
		if (plain === "refuse") return undefined;
		return { host, redirects: plain === "redirect" };
	}

	function reach(port: number): Reach {
		const { addresses } = tailnet;
		const interfaceName = addresses
			.map((address) => source.interfaceName(address))
			.find(Boolean);
		const secure = targetIsTls || mode?.kind === "https";
		return {
			protocol: secure ? "https:" : "http:",
			host: mode?.kind === "https" ? mode.host : displayHost(tailnet),
			port,
			addresses,
			interfaceName,
			short: shortName(),
		};
	}

	function handler(port: number): Handler {
		if (mode?.kind !== "https") {
			return (socket) => target.emit("connection", socket);
		}
		return terminateTls(target, {
			credentials: mode.credentials,
			authority: `${mode.host}:${port}`,
			http: https?.http ?? "redirect",
			targetIsTls,
		});
	}

	/** Listens on each address, and says whether any took. */
	async function listenOn(addresses: string[], port: number): Promise<boolean> {
		const handle = handler(port);
		const results = await Promise.allSettled(
			addresses.map((address) => relay(target, address, port, handle)),
		);
		for (const result of results) {
			if (result.status === "rejected") {
				logger.warn(`[${NAME}] ${(result.reason as Error).message}`);
			}
		}
		return results.some((result) => result.status === "fulfilled");
	}

	async function open(): Promise<Reach | undefined> {
		await prepare();
		const bound = target.address();
		if (!mode || mode.kind === "local") return undefined;
		if (!bound || typeof bound === "string") return undefined;

		const port = options.port ?? bound.port;
		const isCovered = (address: string) =>
			port === bound.port && covers(bound.address, address);
		const fresh = tailnet.addresses.filter((address) => !settled.has(address));
		for (const address of fresh) settled.add(address);

		const covered = fresh.some(isCovered);
		if (covered && mode.kind === "https") {
			logger.warn(
				`[${NAME}] Vite already listens on ${bound.address}, so HTTPS needs its own port. Set the plugin's \`port\`, or drop \`server.host\`.`,
			);
			mode = { kind: "http" };
		}

		const missing = fresh.filter((address) => !isCovered(address));
		const opened = await listenOn(missing, port);
		return opened || covered ? reach(port) : undefined;
	}

	async function look(onReach: (reach: Reach) => void): Promise<void> {
		if (source.present().every((address) => settled.has(address))) return;
		tailnet = await source.find();
		if (tailnet.addresses.length === 0) return;
		// Anything else in the range belongs to another network.
		for (const address of source.present()) {
			if (!tailnet.addresses.includes(address)) settled.add(address);
		}
		if (!target.listening) return;
		const found = await open();
		if (found) onReach(found);
	}

	function watch(onReach: (reach: Reach) => void): void {
		let looking = false;
		const timer = setInterval(async () => {
			if (looking) return;
			looking = true;
			try {
				await look(onReach);
			} catch (error) {
				logger.error((error as Error).message);
			} finally {
				looking = false;
			}
		}, source.pollMs);
		timer.unref();
		target.once("close", () => clearInterval(timer));
	}

	return { prepare, open, watch };
}
