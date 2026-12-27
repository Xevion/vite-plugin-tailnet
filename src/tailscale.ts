import { execFile } from "node:child_process";
import { BlockList, isIPv6 } from "node:net";
import { hostname, networkInterfaces } from "node:os";
import { promisify } from "node:util";
import type { Credentials } from "./options.ts";

/** This machine as its tailnet sees it. */
export interface Tailnet {
	/** The machine's own Tailscale addresses, empty while Tailscale is down. */
	addresses: string[];
	/** The full MagicDNS name, absent when it cannot be known. */
	dnsName?: string;
	/** The single-label name. */
	machine: string;
	/** Whether the tailnet resolves names at all. */
	magicDns: boolean;
}

/** The fields read from `tailscale status --json`. */
export interface Status {
	BackendState?: string;
	CurrentTailnet?: { MagicDNSEnabled?: boolean } | null;
	Self?: { DNSName?: string; TailscaleIPs?: string[] | null } | null;
}

/** Where the plugin learns about Tailscale. */
export interface Source {
	find(): Promise<Tailnet>;
	/** Tailscale addresses on this machine's interfaces, cheap enough to poll. */
	present(): string[];
	/** The interface an address is on, as Vite labels its URLs. */
	interfaceName(address: string): string | undefined;
	certificate(dnsName: string): Promise<Credentials>;
	pollMs: number;
}

const run = promisify(execFile);

const STATUS_TIMEOUT_MS = 2000;
/** A first certificate waits on Let's Encrypt; later ones come from tailscaled's cache. */
const CERTIFICATE_TIMEOUT_MS = 90_000;
const POLL_MS = 5000;

/** The macOS app keeps its CLI in the bundle and does not always link it into PATH. */
const CLI_PATHS =
	process.platform === "darwin"
		? ["tailscale", "/Applications/Tailscale.app/Contents/MacOS/Tailscale"]
		: ["tailscale"];

const tailscaleRanges = new BlockList();
tailscaleRanges.addSubnet("100.64.0.0", 10, "ipv4");
tailscaleRanges.addSubnet("fd7a:115c:a1e0::", 48, "ipv6");

export function isTailscaleAddress(address: string): boolean {
	return tailscaleRanges.check(address, isIPv6(address) ? "ipv6" : "ipv4");
}

async function cli(args: string[], timeout: number): Promise<string> {
	let missing: unknown;
	for (const path of CLI_PATHS) {
		try {
			const { stdout } = await run(path, args, { timeout, windowsHide: true });
			return stdout;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
			missing = error;
		}
	}
	throw new Error("the tailscale command was not found", { cause: missing });
}

export function fromStatus(status: Status, fallbackName: string): Tailnet {
	const dnsName = status.Self?.DNSName?.replace(/\.$/, "").toLowerCase();
	const running = status.BackendState === "Running";
	return {
		addresses: running ? (status.Self?.TailscaleIPs ?? []) : [],
		dnsName: dnsName || undefined,
		machine: dnsName?.split(".")[0] || fallbackName.toLowerCase(),
		magicDns: status.CurrentTailnet?.MagicDNSEnabled ?? false,
	};
}

/** Entries for Vite's `allowedHosts`. An unknown name lets every MagicDNS name in. */
export function allowedHosts(
	{ dnsName, machine }: Tailnet,
	scope: "machine" | "tailnet",
): string[] {
	if (!dnsName) return [".ts.net", machine];
	if (scope === "machine") return [dnsName, machine];
	return [dnsName.slice(dnsName.indexOf(".")), machine];
}

function present(): string[] {
	return Object.values(networkInterfaces())
		.flatMap((entries) => entries ?? [])
		.map((entry) => entry.address)
		.filter(isTailscaleAddress);
}

function interfaceName(address: string): string | undefined {
	return Object.entries(networkInterfaces()).find(([, entries]) =>
		entries?.some((entry) => entry.address === address),
	)?.[0];
}

async function find(): Promise<Tailnet> {
	try {
		const status = await cli(
			["status", "--json", "--peers=false"],
			STATUS_TIMEOUT_MS,
		);
		return fromStatus(JSON.parse(status) as Status, hostname());
	} catch {
		return {
			addresses: present(),
			machine: hostname().toLowerCase(),
			magicDns: false,
		};
	}
}

async function certificate(dnsName: string): Promise<Credentials> {
	try {
		const pem = await cli(
			["cert", "--cert-file", "-", "--key-file", "-", dnsName],
			CERTIFICATE_TIMEOUT_MS,
		);
		const key =
			/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]+?-----END [A-Z ]*PRIVATE KEY-----/;
		const found = key.exec(pem)?.[0];
		if (!found) throw new Error("tailscale cert returned no private key");
		return { cert: pem.replace(found, ""), key: found };
	} catch (error) {
		const { stderr, message } = error as Error & { stderr?: string };
		throw new Error(stderr?.trim() || message, { cause: error });
	}
}

export const tailscale: Source = {
	find,
	present,
	interfaceName,
	certificate,
	pollMs: POLL_MS,
};
