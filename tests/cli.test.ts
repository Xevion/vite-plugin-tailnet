import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { certainAddresses, tailscale } from "../src/tailscale.ts";

let bin: string;

beforeEach(() => {
	bin = mkdtempSync(join(tmpdir(), "vite-plugin-tailnet-bin-"));
	vi.stubEnv("PATH", `${bin}:/usr/bin:/bin`);
});
afterEach(() => {
	vi.unstubAllEnvs();
	rmSync(bin, { recursive: true });
});

/** Puts a `tailscale` command on PATH that runs `script`. */
function install(script: string): void {
	writeFileSync(join(bin, "tailscale"), `#!/bin/sh\n${script}\n`);
	chmodSync(join(bin, "tailscale"), 0o755);
}

describe("find", () => {
	test("reads the status", async () => {
		const status = {
			BackendState: "Running",
			CurrentTailnet: { MagicDNSEnabled: true },
			Self: { DNSName: "box.x.ts.net.", TailscaleIPs: ["100.64.0.1"] },
		};
		install(
			`[ "$*" = "status --json --peers=false" ] && echo '${JSON.stringify(status)}'`,
		);
		expect(await tailscale.find()).toEqual({
			addresses: ["100.64.0.1"],
			dnsName: "box.x.ts.net",
			machine: "box",
			magicDns: true,
		});
	});

	test.each([
		["fails", "exit 1"],
		["answers nonsense", "echo nonsense"],
	])("falls back when the command %s", async (_label, script) => {
		install(script);
		expect(await tailscale.find()).toMatchObject({
			machine: hostname().toLowerCase(),
			magicDns: false,
		});
	});
});

describe("certificate", () => {
	const block = (kind: string) =>
		`-----BEGIN ${kind}-----\nAAAA\n-----END ${kind}-----`;

	test("splits the chain from the key", async () => {
		const chain = `${block("CERTIFICATE")}\n${block("CERTIFICATE")}`;
		install(`echo '${chain}\n${block("EC PRIVATE KEY")}'`);
		const { cert, key } = await tailscale.certificate("box.x.ts.net");
		expect(key).toBe(block("EC PRIVATE KEY"));
		expect(cert.trim()).toBe(chain);
	});

	test("passes on what the command said", async () => {
		install("echo 'Access denied: use sudo' >&2; exit 1");
		await expect(tailscale.certificate("box.x.ts.net")).rejects.toThrow(
			/^Access denied: use sudo$/,
		);
	});

	test("says when the command is missing", async () => {
		vi.stubEnv("PATH", bin);
		await expect(tailscale.certificate("box.x.ts.net")).rejects.toThrow(
			"the tailscale command was not found",
		);
	});
});

test("without the command only an interface with Tailscale's IPv6 prefix counts", () => {
	const entry = (address: string) => ({ address }) as never;
	expect(
		certainAddresses({
			CloudflareWARP: [entry("100.96.0.7"), entry("2606:4700::1")],
			tailscale0: [entry("100.64.0.1"), entry("fd7a:115c:a1e0::1")],
		}),
	).toEqual(["100.64.0.1", "fd7a:115c:a1e0::1"]);
});
