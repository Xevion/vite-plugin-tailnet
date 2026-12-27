import type { Plugin } from "vite";
import type { TailnetOptions } from "./options.ts";
import { createPlugin } from "./plugin.ts";
import { tailscale } from "./tailscale.ts";

export type {
	Credentials,
	HttpsFallback,
	HttpsOptions,
	TailnetOptions,
} from "./options.ts";

/**
 * Makes Vite's dev and preview servers reachable over Tailscale, by address and by
 * MagicDNS name. Nothing is opened to the local network.
 */
export default function tailnet(options: TailnetOptions = {}): Plugin {
	// Vitest reads the same config, and its server is not one to share.
	const enabled = options.enabled ?? !process.env.VITEST;
	return createPlugin({ ...options, enabled }, tailscale);
}
