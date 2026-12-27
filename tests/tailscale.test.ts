import { describe, expect, test } from "vitest";
import {
	allowedHosts,
	fromStatus,
	isTailscaleAddress,
} from "../src/tailscale.ts";

const running = {
	BackendState: "Running",
	CurrentTailnet: { MagicDNSEnabled: true },
	Self: {
		DNSName: "Box.yak-bebop.ts.net.",
		TailscaleIPs: ["100.64.0.1", "fd7a:115c:a1e0::1"],
	},
};

describe("fromStatus", () => {
	test("reads the machine's name and addresses", () => {
		expect(fromStatus(running, "fallback")).toEqual({
			addresses: ["100.64.0.1", "fd7a:115c:a1e0::1"],
			dnsName: "box.yak-bebop.ts.net",
			machine: "box",
			magicDns: true,
		});
	});

	test("keeps the name but no addresses while Tailscale is stopped", () => {
		const status = fromStatus({ ...running, BackendState: "Stopped" }, "x");
		expect(status.addresses).toEqual([]);
		expect(status.dnsName).toBe("box.yak-bebop.ts.net");
	});

	test("falls back to the system's name when logged out", () => {
		const status = fromStatus(
			{ BackendState: "NeedsLogin", Self: { DNSName: "", TailscaleIPs: null } },
			"Laptop",
		);
		expect(status).toMatchObject({ dnsName: undefined, machine: "laptop" });
	});
});

test.each([
	["machine", ["box.yak-bebop.ts.net", "box"]],
	["tailnet", [".yak-bebop.ts.net", "box"]],
] as const)("allowedHosts covers the %s", (scope, hosts) => {
	expect(allowedHosts(fromStatus(running, "x"), scope)).toEqual(hosts);
});

test.each([
	["100.64.0.1", true],
	["100.127.255.254", true],
	["100.128.0.1", false],
	["100.63.255.255", false],
	["192.168.1.4", false],
	["fd7a:115c:a1e0::1", true],
	["fd7a:115c:a1e1::1", false],
])("isTailscaleAddress(%s) is %s", (address, expected) => {
	expect(isTailscaleAddress(address)).toBe(expected);
});
