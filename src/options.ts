/** A PEM certificate chain and its private key. */
export interface Credentials {
	cert: string;
	key: string;
}

/**
 * What to do without a certificate: serve the tailnet over HTTP, keep the server
 * on this machine only, or stop it from starting. Once the server runs, "fail" means "local".
 */
export type HttpsFallback = "http" | "local" | "fail";

export interface HttpsOptions {
	/**
	 * Taken when no certificate can be obtained. A function decides for itself, and can
	 * return a certificate of its own.
	 * @default "http"
	 */
	onError?:
		| HttpsFallback
		| ((
				error: Error,
		  ) => HttpsFallback | Credentials | Promise<HttpsFallback | Credentials>);
	/**
	 * What a plain HTTP request to the HTTPS port gets. "serve" redirects when Vite has
	 * `server.https`, since Vite then leaves the host unchecked.
	 * @default "redirect"
	 */
	http?: "redirect" | "serve" | "refuse";
}

export interface TailnetOptions {
	/**
	 * Off leaves Vite exactly as it was.
	 * @default true, except under Vitest
	 */
	enabled?: boolean;
	/** Port on the Tailscale addresses, the same as the local one unless set. */
	port?: number;
	/**
	 * Which MagicDNS names Vite answers to: this machine's, or any in the tailnet.
	 * Other names go in Vite's own `server.allowedHosts`.
	 * @default "machine"
	 */
	allowedHosts?: "machine" | "tailnet";
	/**
	 * Serve the tailnet over HTTPS with this machine's Tailscale certificate.
	 * The local address stays as Vite has it.
	 * @default false
	 */
	https?: boolean | HttpsOptions;
}
