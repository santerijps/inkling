// Game server: serves the client (for local dev and single-host deploys)
// and runs the game over WebSockets.
import type { ServerWebSocket } from "bun";
import index from "../client/index.html";
import {
	type ServerMessage,
	makeRoomCode,
	parseClientMessage,
} from "../shared/protocol";
import { Room } from "./game";

interface SocketData {
	playerId?: string;
	room?: Room;
	windowStart: number;
	count: number;
}

const MAX_ROOMS = 1000;
const MAX_MESSAGES_PER_SECOND = 120;
const port = Number(process.env.PORT ?? 3000);
const allowedOrigins = (process.env.ALLOWED_ORIGINS ?? "")
	.split(",")
	.map((s) => s.trim())
	.filter(Boolean);

const rooms = new Map<string, Room>();
const sockets = new Map<string, ServerWebSocket<SocketData>>();

function sendTo(playerId: string, msg: ServerMessage) {
	sockets.get(playerId)?.send(JSON.stringify(msg));
}

function reply(ws: ServerWebSocket<SocketData>, msg: ServerMessage) {
	ws.send(JSON.stringify(msg));
}

function createRoom(): Room | null {
	if (rooms.size >= MAX_ROOMS) return null;
	let code = makeRoomCode();
	while (rooms.has(code)) code = makeRoomCode();
	const room = new Room(code, sendTo, undefined, () => rooms.delete(code));
	rooms.set(code, room);
	return room;
}

function attach(
	ws: ServerWebSocket<SocketData>,
	room: Room,
	playerId: string,
	token: string,
) {
	const previous = sockets.get(playerId);
	if (previous && previous !== ws) {
		previous.data.playerId = undefined;
		previous.close(4000, "Opened in another tab");
	}
	ws.data.playerId = playerId;
	ws.data.room = room;
	sockets.set(playerId, ws);
	reply(ws, { type: "welcome", roomId: room.id, playerId, token });
	room.snapshot(playerId);
}

function leaveCurrent(ws: ServerWebSocket<SocketData>) {
	const { room, playerId } = ws.data;
	if (room && playerId) {
		sockets.delete(playerId);
		room.removePlayer(playerId, "left");
	}
	ws.data.room = undefined;
	ws.data.playerId = undefined;
}

export const server = Bun.serve<SocketData>({
	port,
	development: process.env.NODE_ENV !== "production",
	routes: {
		"/": index,
		"/health": new Response("ok"),
	},
	fetch(req, server) {
		const url = new URL(req.url);
		if (url.pathname === "/ws") {
			const origin = req.headers.get("origin");
			if (
				allowedOrigins.length &&
				origin &&
				!allowedOrigins.includes(origin)
			)
				return new Response("Origin not allowed", { status: 403 });
			const ok = server.upgrade(req, {
				data: { windowStart: Date.now(), count: 0 },
			});
			return ok
				? undefined
				: new Response("Upgrade failed", { status: 400 });
		}
		return new Response("Not found", { status: 404 });
	},
	websocket: {
		idleTimeout: 60,
		sendPings: true,
		message(ws, raw) {
			const now = Date.now();
			if (now - ws.data.windowStart > 1000) {
				ws.data.windowStart = now;
				ws.data.count = 0;
			}
			if (++ws.data.count > MAX_MESSAGES_PER_SECOND) return;

			const msg = parseClientMessage(String(raw));
			if (!msg) return;

			if (msg.type === "create") {
				leaveCurrent(ws);
				const room = createRoom();
				if (!room) {
					reply(ws, {
						type: "error",
						message: "The server is full. Try again later.",
					});
					return;
				}
				const p = room.addPlayer(msg.name, msg.avatar)!;
				attach(ws, room, p.id, p.token);
				return;
			}

			if (msg.type === "join") {
				const room = rooms.get(msg.roomId);
				if (!room) {
					reply(ws, {
						type: "error",
						code: "room_not_found",
						message: `Room ${msg.roomId} doesn't exist. It may have ended.`,
					});
					return;
				}
				if (ws.data.room && ws.data.room !== room) leaveCurrent(ws);
				if (msg.playerId && msg.token) {
					const back = room.reconnect(msg.playerId, msg.token);
					if (back) {
						attach(ws, room, back.id, back.token);
						return;
					}
				}
				const p = room.addPlayer(msg.name, msg.avatar);
				if (!p) {
					reply(ws, {
						type: "error",
						code: "room_full",
						message: "That room is full.",
					});
					return;
				}
				attach(ws, room, p.id, p.token);
				return;
			}

			const { room, playerId } = ws.data;
			if (!room || !playerId) return;
			switch (msg.type) {
				case "leave":
					leaveCurrent(ws);
					break;
				case "settings":
					room.updateSettings(playerId, msg.settings);
					break;
				case "start":
					room.start(playerId);
					break;
				case "choose":
					room.choose(playerId, msg.index);
					break;
				case "draw":
					room.draw(playerId, msg.op);
					break;
				case "chat":
					room.chat(playerId, msg.text);
					break;
				case "skip":
					room.skip(playerId);
					break;
				case "playAgain":
					room.playAgain(playerId);
					break;
			}
		},
		close(ws) {
			const { room, playerId } = ws.data;
			if (!room || !playerId || sockets.get(playerId) !== ws) return;
			sockets.delete(playerId);
			room.disconnect(playerId);
		},
	},
});

console.log(`Server listening on http://localhost:${server.port}`);
