import type { AddressInfo } from "node:net";
import type { Logger } from "vite";
import { chooseMode, displayHost, type Mode, NAME, toError } from "./mode.ts";
import type { TailnetOptions } from "./options.ts";
import {
	covers,
	type Handler,
	relay,
	type Target,
	terminateTls,
} from "./relay.ts";
import type { Source, Tailnet } from "./tailscale.ts";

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
	/** Keeps looking for addresses to open, and reports each new way in. */
	watch(onReach: (reach: Reach) => void): void;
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
	const https = options.https === true ? {} : options.https || undefined;
	/** What plain HTTP gets. Vite's own HTTPS skips the host check, so it is never served there. */
	const plain =
		targetIsTls && https?.http === "serve"
			? "redirect"
			: (https?.http ?? "redirect");
	/** Addresses with nothing left to do. */
	const settled = new Set<string>();
	/** Addresses already warned about, which are still tried again. */
	const refused = new Set<string>();
	let { tailnet } = context;
	let mode: Mode | undefined;
	let handler: Handler | undefined;

	async function prepare(): Promise<void> {
		if (mode || tailnet.addresses.length === 0) return;
		mode = https
			? await chooseMode(https, tailnet, source, logger)
			: { kind: "http" };
	}

	function shortName(): Reach["short"] {
		const host = tailnet.machine;
		if (!tailnet.magicDns) return undefined;
		if (mode?.kind !== "https") {
			return targetIsTls ? undefined : { host, redirects: false };
		}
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

	function createHandler(port: number): Handler {
		if (mode?.kind !== "https") {
			return (socket) => target.emit("connection", socket);
		}
		const { host, credentials, renewable } = mode;
		const front = terminateTls(target, {
			credentials,
			authority: `${host}:${port}`,
			http: plain,
			targetIsTls,
		});
		if (renewable) {
			const timer = setInterval(async () => {
				try {
					front.renew(await source.certificate(host));
				} catch (error) {
					logger.warn(
						`[${NAME}] Could not renew the certificate: ${toError(error).message}`,
					);
				}
			}, source.renewMs);
			timer.unref();
			target.once("close", () => clearInterval(timer));
		}
		return front.handle;
	}

	function refuse(address: string, port: number, error: Error): void {
		if (refused.has(address)) return;
		refused.add(address);
		const taken = (error as NodeJS.ErrnoException).code === "EADDRINUSE";
		logger.warn(
			taken
				? `[${NAME}] Port ${port} is taken on ${address}, so the tailnet cannot reach this server there. Free it, or set the plugin's \`port\`.`
				: `[${NAME}] ${error.message}`,
		);
	}

	/** Listens on each address, and says whether any took. */
	async function listenOn(addresses: string[], port: number): Promise<boolean> {
		if (addresses.length === 0) return false;
		handler ??= createHandler(port);
		const handle = handler;
		const results = await Promise.all(
			addresses.map(async (address) => {
				try {
					await relay(target, address, port, handle);
					settled.add(address);
					return true;
				} catch (error) {
					refuse(address, port, toError(error));
					return false;
				}
			}),
		);
		return results.includes(true);
	}

	function settle(addresses: string[]): void {
		for (const address of addresses) settled.add(address);
	}

	/** Says which of the addresses Vite's own listener answers, where HTTPS cannot go. */
	function takeCovered(
		addresses: string[],
		bound: AddressInfo,
		port: number,
	): string[] {
		const covered = addresses.filter(
			(address) => port === bound.port && covers(bound.address, address),
		);
		settle(covered);
		if (covered.length > 0 && mode?.kind === "https") {
			if (!targetIsTls) {
				logger.warn(
					`[${NAME}] Vite already listens on ${bound.address}, so HTTPS needs its own port. Set the plugin's \`port\`, or drop \`server.host\`.`,
				);
			}
			mode = { kind: "http" };
		}
		return covered;
	}

	async function open(): Promise<Reach | undefined> {
		const present = source.present();
		const fresh = tailnet.addresses.filter(
			(address) => present.includes(address) && !settled.has(address),
		);
		try {
			await prepare();
		} catch (error) {
			settle(fresh);
			throw error;
		}
		if (mode?.kind === "local") settle(fresh);
		const bound = target.address();
		if (!mode || mode.kind === "local") return undefined;
		if (!bound || typeof bound === "string") return undefined;

		const port = options.port ?? bound.port;
		const covered = takeCovered(fresh, bound, port);
		const missing = fresh.filter((address) => !covered.includes(address));
		const opened = await listenOn(missing, port);
		return opened || covered.length > 0 ? reach(port) : undefined;
	}

	/** Whether the certificate in use is for a name this machine no longer has. */
	function isRenamed({ dnsName, addresses }: Tailnet): boolean {
		if (mode?.kind !== "https" || dnsName === tailnet.dnsName) return false;
		settle(addresses);
		logger.warn(
			`[${NAME}] This machine is now ${dnsName}. Restart Vite to serve it there.`,
		);
		return true;
	}

	async function look(onReach: (reach: Reach) => void): Promise<void> {
		const present = source.present();
		if (present.every((address) => settled.has(address))) return;
		const found = await source.find();
		if (found.addresses.length === 0 || !target.listening) return;
		// Anything else in the range belongs to another network.
		settle(present.filter((address) => !found.addresses.includes(address)));
		if (isRenamed(found)) return;
		tailnet = found;
		const reached = await open();
		if (reached) onReach(reached);
	}

	function watch(onReach: (reach: Reach) => void): void {
		if (!target.listening) return;
		let looking = false;
		const timer = setInterval(async () => {
			if (looking) return;
			looking = true;
			try {
				await look(onReach);
			} catch (error) {
				logger.error(toError(error).message);
			} finally {
				looking = false;
			}
		}, source.pollMs);
		timer.unref();
		target.once("close", () => clearInterval(timer));
	}

	return { prepare, open, watch };
}
