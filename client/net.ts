// A WebSocket that reconnects by itself (phones drop connections all the time).
import type { ClientMessage, ServerMessage } from "../shared/protocol";

function serverUrl(): string {
	let configured: string | undefined;
	try {
		// Inlined at build time for the GitHub Pages build (see package.json).
		configured = process.env.BUN_PUBLIC_SERVER_URL;
	} catch {
		configured = undefined;
	}
	if (configured)
		return configured.replace(/^http/, "ws").replace(/\/$/, "") + "/ws";
	const proto = location.protocol === "https:" ? "wss" : "ws";
	return `${proto}://${location.host}/ws`;
}

export type ConnState = "connecting" | "open" | "closed" | "replaced";

export class Connection {
	private ws: WebSocket | null = null;
	private attempt = 0;
	private retryTimer: ReturnType<typeof setTimeout> | null = null;
	private stopped = true;

	constructor(
		private readonly onMessage: (msg: ServerMessage) => void,
		private readonly onState: (state: ConnState, attempt: number) => void,
		/** Called each time the socket opens, so the app can (re)join its room. */
		private readonly onOpen: () => void,
	) {
		document.addEventListener("visibilitychange", () => {
			if (document.visibilityState === "visible") this.reconnectNow();
		});
		window.addEventListener("online", () => this.reconnectNow());
	}

	get isOpen() {
		return this.ws?.readyState === WebSocket.OPEN;
	}

	start() {
		this.stopped = false;
		if (!this.ws) this.connect();
	}

	send(msg: ClientMessage) {
		if (this.isOpen) this.ws!.send(JSON.stringify(msg));
	}

	private reconnectNow() {
		if (
			this.stopped ||
			this.isOpen ||
			this.ws?.readyState === WebSocket.CONNECTING
		)
			return;
		if (this.retryTimer) clearTimeout(this.retryTimer);
		this.attempt = 0;
		this.connect();
	}

	private connect() {
		this.retryTimer = null;
		this.onState("connecting", this.attempt);
		const ws = new WebSocket(serverUrl());
		this.ws = ws;
		ws.onopen = () => {
			this.attempt = 0;
			this.onState("open", 0);
			this.onOpen();
		};
		ws.onmessage = (e) => {
			try {
				this.onMessage(JSON.parse(String(e.data)) as ServerMessage);
			} catch {
				// Ignore anything that isn't valid JSON.
			}
		};
		ws.onclose = (e) => {
			if (this.ws !== ws) return;
			this.ws = null;
			if (e.code === 4000) {
				// The same player opened the game somewhere else; don't fight over it.
				this.stopped = true;
				this.onState("replaced", 0);
				return;
			}
			this.onState("closed", this.attempt);
			if (this.stopped) return;
			const delay = Math.min(5000, 500 * 2 ** this.attempt);
			this.attempt++;
			this.retryTimer = setTimeout(() => this.connect(), delay);
		};
	}
}
