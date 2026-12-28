import { once } from "node:events";
import { createServer as createHttpServer } from "node:http";
import {
	type AddressInfo,
	createServer,
	isIPv6,
	type Server,
	type Socket,
} from "node:net";
import { createServer as createTlsServer } from "node:tls";
import type { Credentials, HttpsOptions } from "./options.ts";

/** The part of an HTTP, HTTPS or HTTP/2 server a relay needs. */
export interface Target {
	readonly listening: boolean;
	address(): AddressInfo | string | null;
	emit(event: string, ...args: unknown[]): boolean;
	once(event: "close", listener: () => void): unknown;
}

export type Handler = (socket: Socket) => void;

/** The first byte of a TLS handshake record, which no HTTP request starts with. */
const TLS_HANDSHAKE = 0x16;

/** Whether a server bound to `bound` already answers on `address`. */
export function covers(bound: string, address: string): boolean {
	if (bound === "::" || bound === address) return true;
	return bound === "0.0.0.0" && !isIPv6(address);
}

/** Listens on `address` until `target` closes. Resolves once listening. */
export async function relay(
	target: Target,
	address: string,
	port: number,
	handler: Handler,
): Promise<void> {
	const sockets = new Set<Socket>();
	const listener: Server = createServer(
		{ allowHalfOpen: true, noDelay: true },
		(socket) => {
			sockets.add(socket);
			socket.once("close", () => sockets.delete(socket));
			handler(socket);
		},
	);
	target.once("close", () => {
		listener.close();
		for (const socket of sockets) socket.destroy();
	});
	listener.listen(port, address);
	await once(listener, "listening");
	if (!target.listening) listener.close();
}

/** Hands `target` sockets whose TLS, if any, has already ended. */
function deliverTo(target: Target, targetIsTls: boolean): Handler {
	if (!targetIsTls) return (socket) => target.emit("connection", socket);

	// A TLS server expects a handshake on its sockets, so it is given requests instead.
	const front = createHttpServer((...args) => target.emit("request", ...args));
	front.on("upgrade", (...args) => target.emit("upgrade", ...args));
	return (socket) => front.emit("connection", socket);
}

export interface TlsFront {
	handle: Handler;
	renew(credentials: Credentials): void;
}

/** Ends TLS in front of `target`, and answers plain HTTP on the same port as `http` says. */
export function terminateTls(
	target: Target,
	options: {
		credentials: Credentials;
		/** The name and port the certificate is for. */
		authority: string;
		http: NonNullable<HttpsOptions["http"]>;
		/** Whether `target` speaks TLS itself. */
		targetIsTls: boolean;
	},
): TlsFront {
	const deliver = deliverTo(target, options.targetIsTls);
	const tls = createTlsServer(
		{ ...options.credentials, ALPNProtocols: ["http/1.1"] },
		deliver,
	);
	const redirect = createHttpServer((request, response) => {
		const location = `https://${options.authority}${request.url ?? "/"}`;
		response.writeHead(307, { location, connection: "close" }).end();
	});

	const plain: Record<typeof options.http, Handler> = {
		redirect: (socket) => redirect.emit("connection", socket),
		serve: deliver,
		refuse: (socket) => socket.destroy(),
	};

	function handle(socket: Socket): void {
		const drop = () => socket.destroy();
		socket.once("error", drop);
		socket.once("end", drop);
		socket.once("data", (first: Buffer) => {
			socket.pause();
			socket.off("error", drop);
			socket.off("end", drop);
			socket.unshift(first);
			if (first[0] === TLS_HANDSHAKE) tls.emit("connection", socket);
			else plain[options.http](socket);
			// Taken up after the new owner has attached its listeners.
			process.nextTick(() => socket.resume());
		});
	}

	return { handle, renew: (credentials) => tls.setSecureContext(credentials) };
}
