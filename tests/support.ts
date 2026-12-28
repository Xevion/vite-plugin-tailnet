import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { type AddressInfo, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect as tlsConnect } from "node:tls";
import type { Credentials } from "../src/options.ts";
import type { Source, Tailnet } from "../src/tailscale.ts";

/** Loopback addresses Vite does not bind, standing in for the tailnet's. */
export const TAILNET_IP = "127.0.0.2";
export const DNS_NAME = "box.yak-bebop.ts.net";

export const up: Tailnet = {
	addresses: [TAILNET_IP],
	dnsName: DNS_NAME,
	machine: "box",
	magicDns: true,
};
export const down: Tailnet = { ...up, addresses: [] };

/** A Tailscale whose state a test sets. */
export function fakeSource(
	tailnet: Tailnet,
	certificate: Source["certificate"] = async () => {
		throw new Error("cert access denied");
	},
): Source & { tailnet: Tailnet } {
	return {
		tailnet,
		async find() {
			return this.tailnet;
		},
		present() {
			return this.tailnet.addresses;
		},
		interfaceName: () => "tailscale0",
		certificate,
		pollMs: 20,
		renewMs: 60_000,
	};
}

export function makeRoot(): string {
	const root = mkdtempSync(join(tmpdir(), "vite-plugin-tailnet-"));
	const page = "<!doctype html><title>page</title>";
	writeFileSync(join(root, "index.html"), page);
	return root;
}

export function selfSigned(name = DNS_NAME): Credentials {
	const dir = mkdtempSync(join(tmpdir(), "vite-plugin-tailnet-cert-"));
	const key = join(dir, "key.pem");
	const cert = join(dir, "cert.pem");
	execFileSync(
		"openssl",
		// biome-ignore format: one flag and its value per pair
		["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes",
			"-subj", `/CN=${name}`, "-days", "2", "-keyout", key, "-out", cert],
		{ stdio: "ignore" },
	);
	const credentials = {
		key: readFileSync(key, "utf8"),
		cert: readFileSync(cert, "utf8"),
	};
	rmSync(dir, { recursive: true });
	return credentials;
}

export async function freePort(): Promise<number> {
	const server = createServer();
	await new Promise<void>((resolve) => server.listen(0, resolve));
	const { port } = server.address() as AddressInfo;
	await new Promise((resolve) => server.close(resolve));
	return port;
}

export interface Answer {
	status: number;
	body: string;
	location?: string;
}

export function get(
	port: number,
	{
		address = TAILNET_IP,
		host = DNS_NAME,
		tls = false,
		path = "/",
		headers = {},
	}: {
		address?: string;
		host?: string;
		tls?: boolean;
		path?: string;
		headers?: Record<string, string>;
	} = {},
): Promise<Answer> {
	return new Promise((resolve, reject) => {
		const send = tls ? httpsRequest : httpRequest;
		const request = send(
			{
				host: address,
				port,
				path,
				agent: false,
				rejectUnauthorized: false,
				headers: { accept: "text/html", ...headers, host: `${host}:${port}` },
			},
			(response) => {
				let body = "";
				response.setEncoding("utf8");
				response.on("data", (chunk) => {
					body += chunk;
				});
				response.on("end", () =>
					resolve({
						status: response.statusCode ?? 0,
						body,
						location: response.headers.location,
					}),
				);
			},
		);
		request.on("upgrade", (response, socket) => {
			socket.destroy();
			resolve({ status: response.statusCode ?? 0, body: "" });
		});
		request.on("error", reject);
		request.end();
	});
}

/** Opens Vite's hot reload socket the way its client does. */
export function upgrade(port: number, tls = false): Promise<Answer> {
	return get(port, {
		tls,
		headers: {
			connection: "Upgrade",
			upgrade: "websocket",
			"sec-websocket-version": "13",
			"sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
			"sec-websocket-protocol": "vite-hmr",
		},
	});
}

/** The name on the certificate a TLS client is shown. */
export async function servedName(port: number): Promise<string> {
	const socket = tlsConnect({
		port,
		host: TAILNET_IP,
		rejectUnauthorized: false,
	});
	await once(socket, "secureConnect");
	const { CN } = socket.getPeerCertificate().subject;
	socket.destroy();
	return String(CN);
}
