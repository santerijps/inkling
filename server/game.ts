// One game room: players, turns, words, scoring and the drawing for the current turn.
import {
	AVATARS,
	type ChatKind,
	DEFAULT_SETTINGS,
	DIFFICULTY_MULTIPLIER,
	type Difficulty,
	type DrawOp,
	MAX_PLAYERS,
	type Phase,
	type RoomView,
	type ServerMessage,
	type Settings,
	type WordChoice,
	applyOpToList,
	normalizeWord,
} from "../shared/protocol";
import { WORD_LISTS, WORD_LIST_SUMMARY } from "./words";

export interface Clock {
	now(): number;
	/** Runs fn after ms; returns a function that cancels it. */
	after(ms: number, fn: () => void): () => void;
}

export const realClock: Clock = {
	now: () => Date.now(),
	after(ms, fn) {
		const t = setTimeout(fn, ms);
		return () => clearTimeout(t);
	},
};

export const CHOOSE_MS = 15_000;
export const TURN_END_MS = 5_000;
export const RECONNECT_GRACE_MS = 60_000;
const MAX_OPS = 20_000;
const DRAWER_POINTS_PER_GUESS = 60;
const LEVELS: Difficulty[] = ["easy", "medium", "hard"];

interface Player {
	id: string;
	token: string;
	name: string;
	avatar: number;
	score: number;
	turnPoints: number;
	connected: boolean;
	guessed: boolean;
}

type Send = (playerId: string, msg: ServerMessage) => void;

export class Room {
	readonly players = new Map<string, Player>();
	hostId: string | null = null;
	phase: Phase = "lobby";
	settings: Settings = { ...DEFAULT_SETTINGS, customWords: [] };
	round = 0;
	drawerId: string | null = null;
	word: string | null = null;
	level: Difficulty | null = null;
	choices: WordChoice[] = [];
	ops: DrawOp[] = [];

	private order: string[] = [];
	private turnIndex = -1;
	private revealed = new Set<number>();
	private phaseEndsAt = 0;
	private usedWords = new Set<string>();
	private phaseTimers: (() => void)[] = [];
	private graceTimers = new Map<string, () => void>();

	constructor(
		readonly id: string,
		private readonly send: Send,
		private readonly clock: Clock = realClock,
		private readonly onEmpty: () => void = () => {},
		private readonly random: () => number = Math.random,
	) {}

	// ---------- players ----------

	addPlayer(name: string, avatar: number): Player | null {
		if (this.players.size >= MAX_PLAYERS) return null;
		const player: Player = {
			id: crypto.randomUUID(),
			token: crypto.randomUUID(),
			name: this.uniqueName(name),
			avatar: this.freeAvatar(avatar),
			score: 0,
			turnPoints: 0,
			connected: true,
			guessed: false,
		};
		this.players.set(player.id, player);
		this.hostId ??= player.id;
		if (this.inGame()) this.order.push(player.id);
		this.system(`${player.name} joined.`);
		this.sync();
		return player;
	}

	/** Re-attaches a player who dropped out, if the token matches. */
	reconnect(playerId: string, token: string): Player | null {
		const player = this.players.get(playerId);
		if (!player || player.token !== token) return null;
		this.graceTimers.get(playerId)?.();
		this.graceTimers.delete(playerId);
		if (!player.connected) {
			player.connected = true;
			this.system(`${player.name} is back.`);
		}
		this.sync();
		return player;
	}

	/** The socket dropped: keep the player (and score) for a grace period. */
	disconnect(playerId: string) {
		const player = this.players.get(playerId);
		if (!player || !player.connected) return;
		player.connected = false;
		this.system(`${player.name} lost connection.`);
		this.graceTimers.set(
			playerId,
			this.clock.after(RECONNECT_GRACE_MS, () =>
				this.removePlayer(playerId, "left"),
			),
		);
		if (this.phase === "drawing" && this.everyoneGuessed()) this.endTurn();
		else this.sync();
	}

	removePlayer(playerId: string, _reason: "left") {
		const player = this.players.get(playerId);
		if (!player) return;
		this.graceTimers.get(playerId)?.();
		this.graceTimers.delete(playerId);
		this.players.delete(playerId);

		if (this.players.size === 0) {
			this.clearPhaseTimers();
			this.onEmpty();
			return;
		}
		this.system(`${player.name} left.`);
		if (this.hostId === playerId) {
			const next = this.players.values().next().value as Player;
			this.hostId = next.id;
			this.system(`${next.name} is now the host.`);
		}
		const idx = this.order.indexOf(playerId);
		if (idx !== -1) {
			this.order.splice(idx, 1);
			if (idx <= this.turnIndex) this.turnIndex--;
		}
		if (this.inGame() && this.players.size < 2) {
			this.backToLobby("Not enough players left, so the game stopped.");
			return;
		}
		if (
			this.drawerId === playerId &&
			(this.phase === "choosing" || this.phase === "drawing")
		) {
			this.endTurn();
			return;
		}
		if (this.phase === "drawing" && this.everyoneGuessed()) {
			this.endTurn();
			return;
		}
		this.sync();
	}

	// ---------- lobby ----------

	updateSettings(playerId: string, settings: Settings) {
		if (playerId !== this.hostId || this.phase !== "lobby") return;
		if (!WORD_LISTS[settings.wordList]) return;
		this.settings = settings;
		this.sync();
	}

	start(playerId: string) {
		if (playerId !== this.hostId) return;
		if (this.phase !== "lobby") return;
		if (this.players.size < 2) {
			this.send(playerId, {
				type: "error",
				message: "You need at least 2 players to start.",
			});
			return;
		}
		if (this.wordPool().length < 3) {
			this.send(playerId, {
				type: "error",
				message:
					"Add at least 3 of your own words, or turn off “Use only my words”.",
			});
			return;
		}
		for (const p of this.players.values()) {
			p.score = 0;
			p.turnPoints = 0;
		}
		this.usedWords.clear();
		this.round = 1;
		this.order = [...this.players.keys()];
		this.turnIndex = -1;
		this.system("The game has started!");
		this.nextTurn();
	}

	playAgain(playerId: string) {
		if (playerId !== this.hostId || this.phase !== "gameOver") return;
		this.backToLobby();
	}

	// ---------- turns ----------

	private nextTurn() {
		this.clearPhaseTimers();
		this.turnIndex++;
		while (
			this.turnIndex < this.order.length &&
			!this.players.has(this.order[this.turnIndex]!)
		)
			this.turnIndex++;
		if (this.turnIndex >= this.order.length) {
			this.round++;
			if (this.round > this.settings.rounds) {
				this.gameOver();
				return;
			}
			this.order = [...this.players.keys()];
			this.turnIndex = 0;
		}
		const drawer = this.players.get(this.order[this.turnIndex]!)!;
		this.drawerId = drawer.id;
		for (const p of this.players.values()) {
			p.guessed = false;
			p.turnPoints = 0;
		}
		this.word = null;
		this.level = null;
		this.revealed.clear();
		this.ops = [];
		this.choices = this.pickChoices();
		this.setPhase("choosing", CHOOSE_MS);
		this.phaseTimers.push(
			this.clock.after(CHOOSE_MS, () =>
				this.choose(
					drawer.id,
					Math.floor(this.random() * this.choices.length),
				),
			),
		);
		this.broadcast({ type: "canvas", ops: [] });
		this.send(drawer.id, { type: "choices", words: this.choices });
		this.system(`${drawer.name} is choosing a word.`);
		this.sync();
	}

	choose(playerId: string, index: number) {
		if (this.phase !== "choosing" || playerId !== this.drawerId) return;
		const choice = this.choices[index];
		if (!choice) return;
		this.clearPhaseTimers();
		this.word = choice.word;
		this.level = choice.level;
		this.usedWords.add(normalizeWord(choice.word));
		const total = this.settings.drawTime * 1000;
		this.setPhase("drawing", total);
		this.phaseTimers.push(this.clock.after(total, () => this.endTurn()));
		const reveals = this.revealCount();
		for (let k = 1; k <= reveals; k++) {
			this.phaseTimers.push(
				this.clock.after((total * k) / (reveals + 1), () =>
					this.revealLetter(),
				),
			);
		}
		const drawer = this.players.get(playerId)!;
		this.system(`${drawer.name} is drawing now.`);
		this.sync();
	}

	skip(playerId: string) {
		if (playerId !== this.drawerId) return;
		if (this.phase !== "choosing" && this.phase !== "drawing") return;
		const drawer = this.players.get(playerId)!;
		this.system(`${drawer.name} skipped their turn.`);
		this.endTurn();
	}

	draw(playerId: string, op: DrawOp) {
		if (this.phase !== "drawing" || playerId !== this.drawerId) return;
		if (this.ops.length >= MAX_OPS && op.t !== "undo" && op.t !== "clear")
			return;
		this.ops = applyOpToList(this.ops, op);
		const msg: ServerMessage = { type: "draw", op };
		for (const p of this.players.values())
			if (p.id !== playerId && p.connected) this.send(p.id, msg);
	}

	chat(playerId: string, text: string) {
		const player = this.players.get(playerId);
		if (!player) return;
		if (this.phase !== "drawing" || !this.word) {
			this.broadcast({
				type: "chat",
				kind: "message",
				name: player.name,
				text,
			});
			return;
		}
		if (playerId === this.drawerId) {
			this.send(playerId, {
				type: "chat",
				kind: "warn",
				text: "You can't chat while you're drawing.",
			});
			return;
		}
		if (player.guessed) {
			// Only people who already know the word see this.
			const msg: ServerMessage = {
				type: "chat",
				kind: "guessed",
				name: player.name,
				text,
			};
			for (const p of this.players.values())
				if (p.guessed || p.id === this.drawerId) this.send(p.id, msg);
			return;
		}
		const guess = normalizeWord(text);
		const answer = normalizeWord(this.word);
		if (guess === answer) {
			this.correctGuess(player);
			return;
		}
		this.broadcast({
			type: "chat",
			kind: "message",
			name: player.name,
			text,
		});
		if (answer.length >= 4 && editDistance(guess, answer) === 1) {
			this.send(playerId, {
				type: "chat",
				kind: "close",
				text: `“${text}” is close!`,
			});
		}
	}

	private correctGuess(player: Player) {
		const total = this.settings.drawTime * 1000;
		const left = Math.max(0, this.phaseEndsAt - this.clock.now());
		const mult = this.level ? DIFFICULTY_MULTIPLIER[this.level] : 1;
		const roundTo5 = (n: number) => Math.round(n / 5) * 5;
		const points = roundTo5((100 + (400 * left) / total) * mult);
		player.guessed = true;
		player.turnPoints = points;
		player.score += points;
		const drawer = this.drawerId
			? this.players.get(this.drawerId)
			: undefined;
		if (drawer) {
			const drawerPoints = roundTo5(DRAWER_POINTS_PER_GUESS * mult);
			drawer.turnPoints += drawerPoints;
			drawer.score += drawerPoints;
		}
		this.broadcast({
			type: "chat",
			kind: "correct",
			text: `${player.name} guessed the word!`,
		});
		if (this.everyoneGuessed()) this.endTurn();
		else this.sync();
	}

	private everyoneGuessed(): boolean {
		let guessers = 0;
		for (const p of this.players.values()) {
			if (p.id === this.drawerId || !p.connected) continue;
			guessers++;
			if (!p.guessed) return false;
		}
		return guessers > 0;
	}

	private endTurn() {
		if (this.phase !== "choosing" && this.phase !== "drawing") return;
		this.clearPhaseTimers();
		if (this.word) this.system(`The word was “${this.word}”.`);
		this.setPhase("turnEnd", TURN_END_MS);
		this.phaseTimers.push(
			this.clock.after(TURN_END_MS, () => this.nextTurn()),
		);
		this.sync();
	}

	private gameOver() {
		this.clearPhaseTimers();
		this.phase = "gameOver";
		this.drawerId = null;
		this.word = null;
		this.round = this.settings.rounds;
		const ranked = [...this.players.values()].sort(
			(a, b) => b.score - a.score,
		);
		const winner = ranked[0];
		if (winner)
			this.system(
				`Game over! ${winner.name} wins with ${winner.score} points.`,
			);
		this.sync();
	}

	private backToLobby(reason?: string) {
		this.clearPhaseTimers();
		this.phase = "lobby";
		this.round = 0;
		this.drawerId = null;
		this.word = null;
		this.ops = [];
		for (const p of this.players.values()) {
			p.score = 0;
			p.turnPoints = 0;
			p.guessed = false;
		}
		if (reason) this.system(reason);
		this.broadcast({ type: "canvas", ops: [] });
		this.sync();
	}

	// ---------- words ----------

	/** Every word that can come up, with its difficulty (host words have none). */
	private wordPool(): WordChoice[] {
		const custom: WordChoice[] = this.settings.customWords.map((word) => ({
			word,
			level: null,
		}));
		const list = WORD_LISTS[this.settings.wordList];
		const builtIn: WordChoice[] =
			this.settings.onlyCustom || !list
				? []
				: LEVELS.flatMap((level) =>
						list.words[level].map((word) => ({ word, level })),
					);
		// A host word that's also a built-in word keeps the built-in difficulty.
		const seen = new Set<string>();
		return [...builtIn, ...custom].filter((c) => {
			const k = normalizeWord(c.word);
			if (seen.has(k)) return false;
			seen.add(k);
			return true;
		});
	}

	/**
	 * Three words to choose from: one easy, one medium and one hard. Host words
	 * can fill any slot. Words already drawn this game are avoided while possible.
	 */
	private pickChoices(): WordChoice[] {
		const pool = this.wordPool();
		const fresh = pool.filter(
			(c) => !this.usedWords.has(normalizeWord(c.word)),
		);
		const source = fresh.length >= 3 ? fresh : pool;
		const picked: WordChoice[] = [];
		const take = (candidates: WordChoice[]) => {
			const left = candidates.filter((c) => !picked.includes(c));
			const choice = left[Math.floor(this.random() * left.length)];
			if (choice) picked.push(choice);
		};
		for (const level of LEVELS) {
			take(source.filter((c) => c.level === level || c.level === null));
		}
		while (picked.length < 3 && picked.length < source.length) take(source);
		return picked;
	}

	private letterIndexes(): number[] {
		if (!this.word) return [];
		return [...this.word].flatMap((ch, i) =>
			/[\p{L}\p{N}]/u.test(ch) ? [i] : [],
		);
	}

	private revealCount(): number {
		const letters = this.letterIndexes().length;
		return letters >= 7 ? 2 : letters >= 4 ? 1 : 0;
	}

	private revealLetter() {
		const hidden = this.letterIndexes().filter(
			(i) => !this.revealed.has(i),
		);
		if (hidden.length <= 1) return;
		this.revealed.add(hidden[Math.floor(this.random() * hidden.length)]!);
		this.sync();
	}

	hint(): string | null {
		if (!this.word || this.phase !== "drawing") return null;
		const letters = new Set(this.letterIndexes());
		return [...this.word]
			.map((ch, i) =>
				letters.has(i) && !this.revealed.has(i) ? "_" : ch,
			)
			.join("");
	}

	// ---------- views and messaging ----------

	viewFor(playerId: string): RoomView {
		const me = this.players.get(playerId);
		const canSeeWord =
			this.phase === "turnEnd" ||
			playerId === this.drawerId ||
			(this.phase === "drawing" && !!me?.guessed);
		const timed =
			this.phase === "choosing" ||
			this.phase === "drawing" ||
			this.phase === "turnEnd";
		return {
			id: this.id,
			phase: this.phase,
			hostId: this.hostId,
			settings: this.settings,
			wordLists: WORD_LIST_SUMMARY,
			players: [...this.players.values()].map((p) => ({
				id: p.id,
				name: p.name,
				avatar: p.avatar,
				score: p.score,
				turnPoints: p.turnPoints,
				connected: p.connected,
				guessed: p.guessed,
			})),
			round: this.round,
			drawerId: this.drawerId,
			hint: this.hint(),
			word: canSeeWord ? this.word : null,
			level:
				this.phase === "drawing" || this.phase === "turnEnd"
					? this.level
					: null,
			remainingMs: timed
				? Math.max(0, this.phaseEndsAt - this.clock.now())
				: null,
		};
	}

	/** Everything a (re)joining player needs to catch up. */
	snapshot(playerId: string) {
		this.send(playerId, { type: "state", room: this.viewFor(playerId) });
		this.send(playerId, { type: "canvas", ops: this.ops });
		if (this.phase === "choosing" && playerId === this.drawerId)
			this.send(playerId, { type: "choices", words: this.choices });
	}

	sync() {
		for (const p of this.players.values())
			if (p.connected)
				this.send(p.id, { type: "state", room: this.viewFor(p.id) });
	}

	private broadcast(msg: ServerMessage) {
		for (const p of this.players.values())
			if (p.connected) this.send(p.id, msg);
	}

	private system(text: string, kind: ChatKind = "system") {
		this.broadcast({ type: "chat", kind, text });
	}

	private setPhase(phase: Phase, ms: number) {
		this.phase = phase;
		this.phaseEndsAt = this.clock.now() + ms;
	}

	private clearPhaseTimers() {
		for (const cancel of this.phaseTimers) cancel();
		this.phaseTimers = [];
	}

	private inGame() {
		return (
			this.phase === "choosing" ||
			this.phase === "drawing" ||
			this.phase === "turnEnd"
		);
	}

	private uniqueName(name: string): string {
		const taken = new Set([...this.players.values()].map((p) => p.name));
		if (!taken.has(name)) return name;
		for (let n = 2; ; n++) {
			const candidate = `${name.slice(0, 17)} ${n}`;
			if (!taken.has(candidate)) return candidate;
		}
	}

	/** The wanted animal if no one has it yet, otherwise the first free one. */
	private freeAvatar(wanted: number): number {
		const taken = new Set([...this.players.values()].map((p) => p.avatar));
		if (!taken.has(wanted)) return wanted;
		const free = AVATARS.findIndex((_, i) => !taken.has(i));
		return free === -1 ? wanted : free;
	}
}

export function editDistance(a: string, b: string): number {
	const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
	for (let i = 1; i <= a.length; i++) {
		let diag = prev[0]!;
		prev[0] = i;
		for (let j = 1; j <= b.length; j++) {
			const tmp = prev[j]!;
			prev[j] = Math.min(
				prev[j]! + 1,
				prev[j - 1]! + 1,
				diag + (a[i - 1] === b[j - 1] ? 0 : 1),
			);
			diag = tmp;
		}
	}
	return prev[b.length]!;
}
