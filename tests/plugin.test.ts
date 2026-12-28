import { once } from "node:events";
import { rmSync } from "node:fs";
import { type AddressInfo, connect, createServer } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { stripVTControlCharacters } from "node:util";
import * as vite8 from "vite";
import {
	afterAll,
	afterEach,
	beforeAll,
	describe,
	expect,
	test,
	vi,
} from "vitest";
import type { Credentials, TailnetOptions } from "../src/options.ts";
import { createPlugin } from "../src/plugin.ts";
import type { Source } from "../src/tailscale.ts";
import {
	DNS_NAME,
	down,
	fakeSource,
	freePort,
	get,
	makeRoot,
	selfSigned,
	servedName,
	TAILNET_IP,
	up,
	upgrade,
} from "./support.ts";

type Vite = typeof vite8;

const versions: [string, Vite][] = [
	["5", (await import("vite5")) as unknown as Vite],
	["6", (await import("vite6")) as unknown as Vite],
	["7", (await import("vite7")) as unknown as Vite],
	["8", vite8],
];

let root: string;
let credentials: Credentials;
const closers: (() => Promise<unknown>)[] = [];

beforeAll(() => {
	root = makeRoot();
	credentials = selfSigned();
});
afterEach(async () => {
	for (const close of closers.splice(0)) await close();
});
afterAll(() => rmSync(root, { recursive: true }));

async function dev(
	setup: {
		vite?: Vite;
		source?: Source;
		options?: TailnetOptions;
		plugin?: boolean;
		server?: vite8.ServerOptions;
	} = {},
) {
	const { vite = vite8, source = fakeSource(up), options = {} } = setup;
	const lines: string[] = [];
	const log = (message: string) => void lines.push(message);
	const logger = vite.createLogger("info");
	Object.assign(logger, { info: log, warn: log, error: log });
	const server = await vite.createServer({
		root,
		configFile: false,
		customLogger: logger,
		plugins: setup.plugin === false ? [] : [createPlugin(options, source)],
		server: {
			host: "127.0.0.1",
			port: await freePort(),
			watch: null,
			...setup.server,
		},
	});
	closers.push(() => server.close());
	await server.listen();
	const port = (server.httpServer?.address() as AddressInfo | null)?.port ?? 0;
	return { server, port, output: () => lines.join("\n") };
}

test("without the plugin the tailnet address refuses connections", async () => {
	const { port } = await dev({ plugin: false });
	await expect(get(port)).rejects.toThrow("ECONNREFUSED");
});

test("without the plugin the MagicDNS name is blocked", async () => {
	const { port } = await dev({ plugin: false });
	const answer = await get(port, { address: "127.0.0.1" });
	expect(answer.status).toBe(403);
});

describe.each(versions)("vite %s", (_version, vite) => {
	test.each([DNS_NAME, "box", TAILNET_IP])("serves %s", async (host) => {
		const { port } = await dev({ vite });
		expect(await get(port, { host })).toMatchObject({
			status: 200,
			body: expect.stringContaining("<title>page</title>"),
		});
	});

	test("still blocks other hosts", async () => {
		const { port } = await dev({ vite });
		expect((await get(port, { host: "evil.example" })).status).toBe(403);
	});

	test("carries the hot reload socket", async () => {
		const { port } = await dev({ vite });
		expect((await upgrade(port)).status).toBe(101);
	});

	test("lists the tailnet URL", async () => {
		const { server, port } = await dev({ vite });
		expect(server.resolvedUrls?.network).toEqual([
			`http://${DNS_NAME}:${port}/`,
			`http://box:${port}/`,
		]);
	});

	test("survives a restart", async () => {
		const { server, port } = await dev({ vite });
		await server.restart();
		expect(server.config.server.port).toBe(port);
		expect((await get(port)).status).toBe(200);
	});

	test("lets go of the address on close", async () => {
		const { server, port } = await dev({ vite });
		await server.close();
		await expect(get(port)).rejects.toThrow("ECONNREFUSED");
	});

	test("serves a preview build", async () => {
		const preview = await vite.preview({
			root,
			configFile: false,
			logLevel: "silent",
			build: { outDir: "." },
			plugins: [createPlugin({}, fakeSource(up))],
			preview: { host: "127.0.0.1", port: await freePort() },
		});
		closers.push(() => preview.close());
		const { port } = preview.httpServer.address() as AddressInfo;
		await vi.waitFor(async () => expect((await get(port)).status).toBe(200));
		preview.printUrls();
		await vi.waitFor(() =>
			expect(preview.resolvedUrls?.network).toEqual([
				`http://${DNS_NAME}:${port}/`,
				`http://box:${port}/`,
			]),
		);
	});

	test("serves HTTPS and its hot reload socket", async () => {
		const source = fakeSource(up, async () => credentials);
		const { server, port } = await dev({
			vite,
			source,
			options: { https: true },
		});
		expect((await get(port, { tls: true })).status).toBe(200);
		expect((await upgrade(port, true)).status).toBe(101);
		expect(server.resolvedUrls?.network).toEqual([
			`https://${DNS_NAME}:${port}/`,
			`http://box:${port}/`,
		]);
	});
});

describe("when Tailscale is down", () => {
	test("starts normally, then opens up once it is running", async () => {
		const source = fakeSource(down);
		const { port, output } = await dev({ source });
		expect((await get(port, { address: "127.0.0.1" })).status).toBe(200);
		await expect(get(port)).rejects.toThrow("ECONNREFUSED");

		source.tailnet = up;
		await vi.waitFor(async () => expect((await get(port)).status).toBe(200));
		expect(output()).toContain(`http://${DNS_NAME}:${port}/`);
	});

	test("asks for a certificate only once it is running", async () => {
		const certificate = vi.fn(async () => credentials);
		const source = fakeSource(down, certificate);
		const { port } = await dev({ source, options: { https: true } });
		expect(certificate).not.toHaveBeenCalled();

		source.tailnet = up;
		await vi.waitFor(async () =>
			expect((await get(port, { tls: true })).status).toBe(200),
		);
		expect(certificate).toHaveBeenCalledOnce();
	});
});

describe("options", () => {
	test("enabled: false leaves Vite as it was", async () => {
		const { port } = await dev({ options: { enabled: false } });
		await expect(get(port)).rejects.toThrow("ECONNREFUSED");
	});

	test("port moves only the tailnet address", async () => {
		const other = await freePort();
		const { port } = await dev({ options: { port: other } });
		expect((await get(other)).status).toBe(200);
		expect((await get(port, { address: "127.0.0.1" })).status).toBe(200);
		await expect(get(port)).rejects.toThrow("ECONNREFUSED");
	});

	test("allowedHosts: tailnet lets the tailnet's other names in", async () => {
		const { port } = await dev({ options: { allowedHosts: "tailnet" } });
		const answer = await get(port, { host: "other.yak-bebop.ts.net" });
		expect(answer.status).toBe(200);
	});

	test("Vite's own allowedHosts entries are kept", async () => {
		const { port } = await dev({ server: { allowedHosts: ["mine.example"] } });
		expect((await get(port, { host: "mine.example" })).status).toBe(200);
		expect((await get(port)).status).toBe(200);
	});

	test("Vite's allowedHosts: true stays open", async () => {
		const { port } = await dev({ server: { allowedHosts: true } });
		expect((await get(port, { host: "any.example" })).status).toBe(200);
	});

	test("a server on every interface is announced, not bound twice", async () => {
		const { server, port, output } = await dev({ server: { host: true } });
		expect((await get(port)).status).toBe(200);
		expect(server.resolvedUrls?.network).toContain(
			`http://${DNS_NAME}:${port}/`,
		);
		expect(output()).not.toContain("EADDRINUSE");
	});
});

describe("Vite's printed URLs", () => {
	/** The Network lines, without colour or padding. */
	const network = (output: string) =>
		stripVTControlCharacters(output)
			.split("\n")
			.filter((line) => line.includes("Network:"))
			.map((line) => line.replace(/^.*Network:\s*/, "").replace(/\s+/g, " "));

	test("show the tailnet instead of the --host hint", async () => {
		const { server, port, output } = await dev({ server: { host: undefined } });
		server.printUrls();
		expect(network(output())).toEqual([
			`http://${DNS_NAME}:${port}/ tailscale0`,
			`http://box:${port}/ tailscale0`,
		]);
	});

	test.each([
		["redirect", ["redirects to HTTPS"]],
		["serve", ["tailscale0"]],
		["refuse", []],
	] as const)("with http: %s label the short name %j", async (http, labels) => {
		const { server, port, output } = await dev({
			source: fakeSource(up, async () => credentials),
			options: { https: { http } },
		});
		server.printUrls();
		expect(network(output())).toEqual([
			`https://${DNS_NAME}:${port}/ tailscale0`,
			...labels.map((label) => `http://box:${port}/ ${label}`),
		]);
	});

	test("show the name in place of the address Vite listed", async () => {
		const { server, port, output } = await dev({
			server: { host: TAILNET_IP },
		});
		server.printUrls();
		expect(network(output())).toEqual([
			expect.stringContaining(`http://${DNS_NAME}:${port}/`),
			expect.stringContaining(`http://box:${port}/`),
		]);
	});
});

describe("plain HTTP on the HTTPS port", () => {
	const secure = (http?: "redirect" | "serve" | "refuse") =>
		dev({
			source: fakeSource(up, async () => credentials),
			options: { https: { http } },
		});

	test("is redirected to the certificate's name", async () => {
		const { port } = await secure();
		expect(await get(port, { host: "box", path: "/a?b=1" })).toMatchObject({
			status: 307,
			location: `https://${DNS_NAME}:${port}/a?b=1`,
		});
	});

	test("can be served", async () => {
		const { port } = await secure("serve");
		expect((await get(port)).status).toBe(200);
	});

	test("can be refused", async () => {
		const { port } = await secure("refuse");
		await expect(get(port)).rejects.toThrow();
		expect((await get(port, { tls: true })).status).toBe(200);
	});
});

describe("without a certificate", () => {
	test("warns and serves HTTP", async () => {
		const { port, output } = await dev({ options: { https: true } });
		expect((await get(port)).status).toBe(200);
		expect(output()).toContain("cert access denied");
	});

	test("can stay on this machine", async () => {
		const { port } = await dev({ options: { https: { onError: "local" } } });
		await expect(get(port)).rejects.toThrow("ECONNREFUSED");
	});

	test("can stop the server from starting", async () => {
		await expect(
			dev({ options: { https: { onError: "fail" } } }),
		).rejects.toThrow("cert access denied");
	});

	test("can take a certificate from a handler", async () => {
		const { port } = await dev({
			options: { https: { onError: async () => credentials } },
		});
		expect((await get(port, { tls: true })).status).toBe(200);
	});

	test("HTTPS beside a server on every interface needs its own port", async () => {
		const source = fakeSource(up, async () => credentials);
		const { output } = await dev({
			source,
			options: { https: true },
			server: { host: true },
		});
		expect(output()).toContain("needs its own port");
	});
});

describe("when Vite speaks TLS itself", () => {
	const source = () => fakeSource(up, async () => credentials);
	let own: Credentials;
	beforeAll(() => {
		own = selfSigned("vite.example");
	});

	test("its own HTTPS reaches the tailnet", async () => {
		const { port } = await dev({ source: source(), server: { https: own } });
		expect(await servedName(port)).toBe("vite.example");
		expect((await get(port, { tls: true })).status).toBe(200);
	});

	test("the tailnet's certificate goes in front of it", async () => {
		const options = { https: true };
		const server = { https: own };
		const { port } = await dev({ source: source(), options, server });
		expect(await servedName(port)).toBe(DNS_NAME);
		expect((await get(port, { tls: true })).status).toBe(200);
		expect((await upgrade(port, true)).status).toBe(101);
	});

	test("plain HTTP is redirected even when it was to be served", async () => {
		const options = { https: { http: "serve" } } as const;
		const server = { https: own };
		const { port } = await dev({ source: source(), options, server });
		expect((await get(port, { host: "evil.example" })).status).toBe(307);
	});
});

describe("connections on the HTTPS port", () => {
	const secure = () =>
		dev({
			source: fakeSource(up, async () => credentials),
			options: { https: true },
		});

	test("other hosts are blocked", async () => {
		const { port } = await secure();
		const answer = await get(port, { tls: true, host: "evil.example" });
		expect(answer.status).toBe(403);
	});

	test("one that leaves without a word is closed", async () => {
		const { port } = await secure();
		const socket = connect({ port, host: TAILNET_IP, allowHalfOpen: true });
		await once(socket, "connect");
		socket.end();
		socket.resume();
		await once(socket, "close");
	});

	test("an idle one is closed with the server", async () => {
		const { server, port } = await secure();
		const socket = connect(port, TAILNET_IP);
		await once(socket, "connect");
		const closed = once(
			socket.on("error", () => {}),
			"close",
		);
		await server.close();
		await closed;
	});
});

describe("looking for Tailscale", () => {
	const settledCalls = async (setup: Parameters<typeof dev>[0]) => {
		const source = fakeSource(down);
		const find = vi.spyOn(source, "find");
		const certificate = vi.spyOn(source, "certificate");
		const { output } = await dev({ ...setup, source });
		source.tailnet = up;
		await vi.waitFor(() => expect(certificate).toHaveBeenCalled());
		const calls = find.mock.calls.length;
		await sleep(source.pollMs * 5);
		return { extra: find.mock.calls.length - calls, certificate, output };
	};

	test.each(["local", "fail"] as const)(
		"stops once onError: %s has decided",
		async (onError) => {
			const options = { https: { onError } };
			const { extra, certificate } = await settledCalls({ options });
			expect(extra).toBe(0);
			expect(certificate).toHaveBeenCalledOnce();
		},
	);

	test("takes a busy address once it is free, after one warning", async () => {
		const other = await freePort();
		const blocker = createServer().listen(other, TAILNET_IP);
		await once(blocker, "listening");
		const { output } = await dev({ options: { port: other } });
		await sleep(100);
		expect(output().match(/is taken on/g)).toHaveLength(1);
		blocker.close();
		await vi.waitFor(async () => expect((await get(other)).status).toBe(200));
	});
});

test("a certificate is renewed while the server runs", async () => {
	const names = ["first.example", "second.example"];
	const source = fakeSource(up, async () => selfSigned(names.shift() ?? "x"));
	source.renewMs = 50;
	const { port } = await dev({ source, options: { https: true } });
	expect(await servedName(port)).toBe("first.example");
	await vi.waitFor(async () =>
		expect(await servedName(port)).not.toBe("first.example"),
	);
});

test("a handler's certificate that does not load stops the server", async () => {
	const onError = () => ({ cert: "nonsense", key: "nonsense" });
	await expect(dev({ options: { https: { onError } } })).rejects.toThrow(
		"The certificate from https.onError does not load",
	);
});

test("a short name Vite would block is not listed", async () => {
	const source = fakeSource({ ...down, dnsName: undefined, machine: "old" });
	const { server, port } = await dev({ source });
	source.tailnet = up;
	await vi.waitFor(() =>
		expect(server.resolvedUrls?.network).toEqual([
			`http://${DNS_NAME}:${port}/`,
		]),
	);
});
