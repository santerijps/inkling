// Messages exchanged over the WebSocket between client and server.
// The server is authoritative: it holds the word, scores and timers.

export const CANVAS_W = 800;
export const CANVAS_H = 600;
export const MAX_PLAYERS = 10;
export const NAME_MAX = 20;
export const CHAT_MAX = 100;
export const WORD_MAX = 32;
export const CUSTOM_WORDS_MAX = 300;

/** Animal avatars, one per possible player. The color is the face's background and the player's color. */
export const AVATARS = [
	{ id: "lion", name: "Lion", color: "#FFE08A" },
	{ id: "giraffe", name: "Giraffe", color: "#A8D8FF" },
	{ id: "fox", name: "Fox", color: "#C7A8FF" },
	{ id: "monkey", name: "Monkey", color: "#8EE0A8" },
	{ id: "gorilla", name: "Gorilla", color: "#FFB3A6" },
	{ id: "panda", name: "Panda", color: "#9FE1CB" },
	{ id: "cat", name: "Cat", color: "#FFC2E0" },
	{ id: "dog", name: "Dog", color: "#FFD3A8" },
	{ id: "mouse", name: "Mouse", color: "#CFE89A" },
	{ id: "hippo", name: "Hippo", color: "#BFD0FF" },
] as const;

export type AvatarId = (typeof AVATARS)[number]["id"];

export const PALETTE = [
	{ hex: "#17171C", name: "Black" },
	{ hex: "#FFFFFF", name: "White" },
	{ hex: "#8A8A94", name: "Grey" },
	{ hex: "#E5383B", name: "Red" },
	{ hex: "#FF8A1F", name: "Orange" },
	{ hex: "#FFC83D", name: "Yellow" },
	{ hex: "#17803F", name: "Green" },
	{ hex: "#8EE0A8", name: "Mint" },
	{ hex: "#2F5BEA", name: "Blue" },
	{ hex: "#7CC4FF", name: "Sky" },
	{ hex: "#7B3FE4", name: "Purple" },
	{ hex: "#FF8AC4", name: "Pink" },
	{ hex: "#B9772A", name: "Brown" },
	{ hex: "#FFE29A", name: "Sand" },
] as const;
export const WHITE_INDEX = 1;

export const BRUSH_SIZES = [
	{ px: 5, name: "Small" },
	{ px: 12, name: "Medium" },
	{ px: 26, name: "Large" },
] as const;

export type Phase = "lobby" | "choosing" | "drawing" | "turnEnd" | "gameOver";

export type Difficulty = "easy" | "medium" | "hard";

/** Harder words are worth more, for both the drawer and the guessers. */
export const DIFFICULTY_MULTIPLIER: Record<Difficulty, number> = {
	easy: 1,
	medium: 1.25,
	hard: 1.5,
};

export const DIFFICULTY_LABEL: Record<Difficulty, string> = {
	easy: "Easy",
	medium: "Medium",
	hard: "Hard",
};

/** A word the drawer can pick. Host-added words have no difficulty. */
export interface WordChoice {
	word: string;
	level: Difficulty | null;
}

export interface Settings {
	rounds: number;
	drawTime: number;
	wordList: string;
	customWords: string[];
	onlyCustom: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
	rounds: 3,
	drawTime: 80,
	wordList: "everyday",
	customWords: [],
	onlyCustom: false,
};

export const ROUND_OPTIONS = [1, 2, 3, 4, 5, 6, 8, 10];
export const DRAW_TIME_OPTIONS = [30, 45, 60, 80, 100, 120, 150, 180, 240];

export interface PlayerView {
	id: string;
	name: string;
	/** Index into AVATARS. */
	avatar: number;
	score: number;
	turnPoints: number;
	connected: boolean;
	guessed: boolean;
}

export interface RoomView {
	id: string;
	phase: Phase;
	hostId: string | null;
	settings: Settings;
	wordLists: { id: string; name: string }[];
	players: PlayerView[];
	round: number;
	drawerId: string | null;
	/** The word with hidden letters as "_". Null outside a drawing turn. */
	hint: string | null;
	/** Only sent to people allowed to see it: the drawer, players who guessed it, and everyone once the turn ends. */
	word: string | null;
	/** Time left in the current phase, if it has a timer. */
	remainingMs: number | null;
	/** Difficulty of the word being drawn (not secret). */
	level: Difficulty | null;
}

export type DrawOp =
	| { t: "begin"; id: string; c: number; s: number; x: number; y: number }
	| { t: "move"; id: string; pts: number[] }
	| { t: "fill"; id: string; c: number; x: number; y: number }
	| { t: "undo" }
	| { t: "clear" };

export type ClientMessage =
	| { type: "create"; name: string; avatar: number }
	| {
			type: "join";
			roomId: string;
			name: string;
			avatar: number;
			playerId?: string;
			token?: string;
	  }
	| { type: "leave" }
	| { type: "settings"; settings: Settings }
	| { type: "start" }
	| { type: "choose"; index: number }
	| { type: "draw"; op: DrawOp }
	| { type: "chat"; text: string }
	| { type: "skip" }
	| { type: "playAgain" };

export type ChatKind =
	"message" | "guessed" | "system" | "correct" | "close" | "warn";

export type ServerMessage =
	| { type: "welcome"; roomId: string; playerId: string; token: string }
	| { type: "state"; room: RoomView }
	| { type: "choices"; words: WordChoice[] }
	| { type: "canvas"; ops: DrawOp[] }
	| { type: "draw"; op: DrawOp }
	| { type: "chat"; kind: ChatKind; name?: string; text: string }
	| { type: "error"; code?: "room_not_found" | "room_full"; message: string };

const ROOM_CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const ROOM_CODE_RE = new RegExp(`^[${ROOM_CODE_CHARS}]{5}$`);

/** Short, unambiguous room code (no 0/O or 1/I). */
export function makeRoomCode(length = 5): string {
	const bytes = crypto.getRandomValues(new Uint8Array(length));
	return Array.from(
		bytes,
		(b) => ROOM_CODE_CHARS[b % ROOM_CODE_CHARS.length],
	).join("");
}

export function isRoomCode(value: string): boolean {
	return ROOM_CODE_RE.test(value);
}

/** Normalises a typed room code: upper case, no spaces. */
export function cleanRoomCode(value: string): string {
	return value.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

/** Lower case, trimmed, single spaces: used to compare guesses with the word. */
export function normalizeWord(value: string): string {
	return value.normalize("NFKC").toLowerCase().trim().replace(/\s+/g, " ");
}

/** Splits a host's typed list ("a, b\nc") into clean, unique words. */
export function parseCustomWords(text: string): string[] {
	const seen = new Set<string>();
	const out: string[] = [];
	for (const raw of text.split(/[,\n]/)) {
		const word = raw.trim().replace(/\s+/g, " ");
		const key = normalizeWord(word);
		if (word.length < 2 || word.length > WORD_MAX || seen.has(key))
			continue;
		seen.add(key);
		out.push(word);
		if (out.length >= CUSTOM_WORDS_MAX) break;
	}
	return out;
}

/** Applies a draw op to an op list, the same way on server and clients. */
export function applyOpToList(ops: DrawOp[], op: DrawOp): DrawOp[] {
	if (op.t === "clear") return [];
	if (op.t === "undo") {
		const last = ops.at(-1);
		if (!last || !("id" in last)) return ops;
		return ops.filter((o) => !("id" in o) || o.id !== last.id);
	}
	ops.push(op);
	return ops;
}

// ---------- validation of untrusted client messages ----------

const isInt = (v: unknown, min: number, max: number): v is number =>
	typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;

/** The avatar index; pages from before animals sent it as `color`. */
function avatarOf(msg: Record<string, unknown>): number | null {
	const v = msg.avatar ?? msg.color;
	return isInt(v, 0, AVATARS.length - 1) ? v : null;
}

const clamp = (v: number, min: number, max: number) =>
	Math.min(max, Math.max(min, v));

function cleanName(v: unknown): string | null {
	if (typeof v !== "string") return null;
	const name = v.replace(/\s+/g, " ").trim().slice(0, NAME_MAX);
	return name || null;
}

function coord(v: unknown, max: number): number | null {
	if (typeof v !== "number" || !Number.isFinite(v)) return null;
	return Math.round(clamp(v, 0, max));
}

function parseDrawOp(v: unknown): DrawOp | null {
	if (typeof v !== "object" || v === null) return null;
	const o = v as Record<string, unknown>;
	if (o.t === "undo" || o.t === "clear") return { t: o.t };
	if (typeof o.id !== "string" || o.id.length === 0 || o.id.length > 40)
		return null;
	const id = o.id;
	if (o.t === "begin" || o.t === "fill") {
		const x = coord(o.x, CANVAS_W);
		const y = coord(o.y, CANVAS_H);
		if (x === null || y === null || !isInt(o.c, 0, PALETTE.length - 1))
			return null;
		if (o.t === "fill") return { t: "fill", id, c: o.c, x, y };
		if (!isInt(o.s, 0, BRUSH_SIZES.length - 1)) return null;
		return { t: "begin", id, c: o.c, s: o.s, x, y };
	}
	if (o.t === "move") {
		if (
			!Array.isArray(o.pts) ||
			o.pts.length === 0 ||
			o.pts.length % 2 !== 0 ||
			o.pts.length > 512
		)
			return null;
		const pts: number[] = [];
		for (let i = 0; i < o.pts.length; i++) {
			const c = coord(o.pts[i], i % 2 === 0 ? CANVAS_W : CANVAS_H);
			if (c === null) return null;
			pts.push(c);
		}
		return { t: "move", id, pts };
	}
	return null;
}

function parseSettings(v: unknown): Settings | null {
	if (typeof v !== "object" || v === null) return null;
	const s = v as Record<string, unknown>;
	if (!isInt(s.rounds, 1, 10) || !isInt(s.drawTime, 30, 240)) return null;
	if (typeof s.wordList !== "string" || s.wordList.length > 40) return null;
	if (typeof s.onlyCustom !== "boolean" || !Array.isArray(s.customWords))
		return null;
	const customWords = parseCustomWords(
		s.customWords
			.filter((w): w is string => typeof w === "string")
			.join(","),
	);
	return {
		rounds: s.rounds,
		drawTime: s.drawTime,
		wordList: s.wordList,
		customWords,
		onlyCustom: s.onlyCustom,
	};
}

export function parseClientMessage(raw: string): ClientMessage | null {
	if (raw.length > 64_000) return null;
	let data: unknown;
	try {
		data = JSON.parse(raw);
	} catch {
		return null;
	}
	if (typeof data !== "object" || data === null) return null;
	const msg = data as Record<string, unknown>;
	switch (msg.type) {
		case "create": {
			const name = cleanName(msg.name);
			const avatar = avatarOf(msg);
			if (!name || avatar === null) return null;
			return { type: "create", name, avatar };
		}
		case "join": {
			const name = cleanName(msg.name);
			const avatar = avatarOf(msg);
			if (
				!name ||
				typeof msg.roomId !== "string" ||
				!isRoomCode(msg.roomId) ||
				avatar === null
			)
				return null;
			const out: ClientMessage = {
				type: "join",
				roomId: msg.roomId,
				name,
				avatar,
			};
			if (
				typeof msg.playerId === "string" &&
				typeof msg.token === "string"
			) {
				out.playerId = msg.playerId.slice(0, 64);
				out.token = msg.token.slice(0, 64);
			}
			return out;
		}
		case "settings": {
			const settings = parseSettings(msg.settings);
			return settings ? { type: "settings", settings } : null;
		}
		case "choose":
			return isInt(msg.index, 0, 2)
				? { type: "choose", index: msg.index }
				: null;
		case "draw": {
			const op = parseDrawOp(msg.op);
			return op ? { type: "draw", op } : null;
		}
		case "chat": {
			if (typeof msg.text !== "string") return null;
			const text = msg.text
				.replace(/\s+/g, " ")
				.trim()
				.slice(0, CHAT_MAX);
			return text ? { type: "chat", text } : null;
		}
		case "leave":
		case "start":
		case "skip":
		case "playAgain":
			return { type: msg.type };
		default:
			return null;
	}
}
