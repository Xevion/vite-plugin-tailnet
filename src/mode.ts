import { isIPv6 } from "node:net";
import { createSecureContext } from "node:tls";
import type { Logger } from "vite";
import type { Credentials, HttpsOptions } from "./options.ts";
import type { Source, Tailnet } from "./tailscale.ts";

export const NAME = "vite-plugin-tailnet";

/** How long a certificate may take before the wait is explained. */
const PATIENCE_MS = 1000;

/** How the tailnet is served. */
export type Mode =
	| { kind: "http" }
	| {
			kind: "https";
			host: string;
			credentials: Credentials;
			/** Whether Tailscale issued it, and so can renew it. */
			renewable: boolean;
	  }
	| { kind: "local" };

export function urlHost(address: string): string {
	return isIPv6(address) ? `[${address}]` : address;
}

export function displayHost({ dnsName, magicDns, addresses }: Tailnet): string {
	if (magicDns && dnsName) return dnsName;
	return urlHost(addresses[0] ?? "");
}

export function toError(cause: unknown): Error {
	return cause instanceof Error ? cause : new Error(String(cause));
}

async function requestCertificate(
	{ dnsName }: Tailnet,
	source: Source,
	logger: Logger,
): Promise<Mode> {
	if (!dnsName) throw new Error("this machine's MagicDNS name is unknown");
	const notice = setTimeout(() => {
		logger.info(
			`[${NAME}] Requesting a certificate for ${dnsName}, which can take a minute the first time.`,
		);
	}, PATIENCE_MS);
	try {
		const credentials = await source.certificate(dnsName);
		createSecureContext(credentials);
		return { kind: "https", host: dnsName, credentials, renewable: true };
	} finally {
		clearTimeout(notice);
	}
}

export async function chooseMode(
	{ onError = "http" }: HttpsOptions,
	tailnet: Tailnet,
	source: Source,
	logger: Logger,
): Promise<Mode> {
	try {
		return await requestCertificate(tailnet, source, logger);
	} catch (cause) {
		const error = toError(cause);
		const decision =
			typeof onError === "function" ? await onError(error) : onError;
		if (typeof decision === "object") {
			try {
				createSecureContext(decision);
			} catch (cause) {
				const { message } = toError(cause);
				throw new Error(
					`[${NAME}] The certificate from https.onError does not load: ${message}`,
					{ cause },
				);
			}
			const host = tailnet.dnsName ?? displayHost(tailnet);
			return { kind: "https", host, credentials: decision, renewable: false };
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
