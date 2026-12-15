import { beforeEach, describe, expect, test } from "bun:test";
import type { ServerMessage } from "../shared/protocol";
import {
	CHOOSE_MS,
	type Clock,
	RECONNECT_GRACE_MS,
	Room,
	TURN_END_MS,
	editDistance,
} from "./game";
import { WORD_LISTS } from "./words";

class FakeClock implements Clock {
	t = 0;
	private timers: { at: number; fn: () => void; id: number }[] = [];
	private nextId = 0;
	now() {
		return this.t;
	}
	after(ms: number, fn: () => void) {
		const id = this.nextId++;
		this.timers.push({ at: this.t + ms, fn, id });
		return () => {
			this.timers = this.timers.filter((x) => x.id !== id);
		};
	}
	advance(ms: number) {
		const end = this.t + ms;
		for (;;) {
			this.timers.sort((a, b) => a.at - b.at);
			const next = this.timers[0];
			if (!next || next.at > end) break;
			this.timers.shift();
			this.t = next.at;
			next.fn();
		}
		this.t = end;
	}
}

let clock: FakeClock;
let inbox: Map<string, ServerMessage[]>;
let room: Room;

const msgs = (id: string) => inbox.get(id) ?? [];
const lastState = (id: string) =>
	msgs(id).findLast((m) => m.type === "state")?.room;
const chats = (id: string) =>
	msgs(id).flatMap((m) => (m.type === "chat" ? [m] : []));

beforeEach(() => {
	clock = new FakeClock();
	inbox = new Map();
	room = new Room(
		"ABCDE",
		(id, msg) => inbox.set(id, [...msgs(id), msg]),
		clock,
		() => {},
		() => 0,
	);
});

function startTwoPlayerGame() {
	const a = room.addPlayer("Sam", 0)!;
	const b = room.addPlayer("Noa", 1)!;
	room.updateSettings(a.id, {
		rounds: 1,
		drawTime: 60,
		wordList: "animals",
		customWords: [],
		onlyCustom: false,
	});
	room.start(a.id);
	return { a, b };
}

describe("Room", () => {
	test("first player is host, names are made unique", () => {
		const a = room.addPlayer("Sam", 0)!;
		const b = room.addPlayer("Sam", 1)!;
		expect(room.hostId).toBe(a.id);
		expect(b.name).toBe("Sam 2");
	});

	test("each player gets a different animal", () => {
		const a = room.addPlayer("Sam", 3)!;
		const b = room.addPlayer("Noa", 3)!;
		const c = room.addPlayer("Kim", 0)!;
		expect(a.avatar).toBe(3);
		expect(b.avatar).toBe(0); // 3 was taken: first free one
		expect(c.avatar).toBe(1); // 0 was taken by now
		for (let i = 0; i < 7; i++) room.addPlayer(`P${i}`, 3);
		const all = [...room.players.values()].map((p) => p.avatar);
		expect(new Set(all).size).toBe(10);
		expect(
			lastState(a.id)?.players.find((p) => p.id === b.id)?.avatar,
		).toBe(0);
	});

	test("cannot start alone", () => {
		const a = room.addPlayer("Sam", 0)!;
		room.start(a.id);
		expect(room.phase).toBe("lobby");
		expect(msgs(a.id).some((m) => m.type === "error")).toBe(true);
	});

	test("only-custom needs at least 3 words", () => {
		const a = room.addPlayer("Sam", 0)!;
		room.addPlayer("Noa", 1);
		room.updateSettings(a.id, {
			rounds: 1,
			drawTime: 60,
			wordList: "animals",
			customWords: ["one", "two"],
			onlyCustom: true,
		});
		room.start(a.id);
		expect(room.phase).toBe("lobby");
	});

	test("non-host cannot change settings or start", () => {
		room.addPlayer("Sam", 0);
		const b = room.addPlayer("Noa", 1)!;
		room.updateSettings(b.id, { ...room.settings, rounds: 9 });
		room.start(b.id);
		expect(room.settings.rounds).toBe(3);
		expect(room.phase).toBe("lobby");
	});

	test("drawer gets 3 choices; word is hidden from guessers", () => {
		const { a, b } = startTwoPlayerGame();
		expect(room.phase).toBe("choosing");
		expect(room.drawerId).toBe(a.id);
		const choices = msgs(a.id).find((m) => m.type === "choices");
		expect(choices?.type === "choices" && choices.words.length).toBe(3);
		expect(msgs(b.id).some((m) => m.type === "choices")).toBe(false);

		room.choose(a.id, 0);
		expect(room.phase).toBe("drawing");
		expect(lastState(a.id)?.word).toBe(room.word);
		expect(lastState(b.id)?.word).toBeNull();
		expect(lastState(b.id)?.hint).toMatch(/^[_ -]+$/);
	});

	test("choices are one easy, one medium and one hard word from the list", () => {
		const { a } = startTwoPlayerGame();
		const msg = msgs(a.id).find((m) => m.type === "choices");
		const words = msg?.type === "choices" ? msg.words : [];
		expect(words.map((c) => c.level)).toEqual(["easy", "medium", "hard"]);
		for (const c of words)
			expect(WORD_LISTS.animals!.words[c.level!]).toContain(c.word);
	});

	test("hard words score more for the guesser and the drawer", () => {
		const { a, b } = startTwoPlayerGame();
		room.choose(a.id, 2);
		expect(room.level).toBe("hard");
		expect(lastState(b.id)?.level).toBe("hard");
		clock.advance(30_000);
		room.chat(b.id, room.word!);
		expect(room.players.get(b.id)!.score).toBe(450); // 300 × 1.5
		expect(room.players.get(a.id)!.score).toBe(90); // 60 × 1.5
	});

	test("host-only words fill all three slots without a difficulty", () => {
		const a = room.addPlayer("Sam", 0)!;
		room.addPlayer("Noa", 1);
		room.updateSettings(a.id, {
			rounds: 1,
			drawTime: 60,
			wordList: "animals",
			customWords: ["alpha", "beta", "gamma"],
			onlyCustom: true,
		});
		room.start(a.id);
		const msg = msgs(a.id).find((m) => m.type === "choices");
		const words = msg?.type === "choices" ? msg.words : [];
		expect(words.map((c) => c.word).sort()).toEqual([
			"alpha",
			"beta",
			"gamma",
		]);
		expect(words.every((c) => c.level === null)).toBe(true);
		room.choose(a.id, 0);
		expect(lastState(a.id)?.level).toBeNull();
	});

	test("auto-picks a word when the drawer doesn't choose", () => {
		startTwoPlayerGame();
		clock.advance(CHOOSE_MS);
		expect(room.phase).toBe("drawing");
		expect(room.word).not.toBeNull();
	});

	test("correct guess scores, ends turn when everyone guessed, and game ends", () => {
		const { a, b } = startTwoPlayerGame();
		room.choose(a.id, 0);
		clock.advance(30_000);
		room.chat(b.id, ` ${room.word!.toUpperCase()} `);
		const pb = room.players.get(b.id)!;
		const pa = room.players.get(a.id)!;
		expect(pb.score).toBe(300); // 100 + 400 * half the time left
		expect(pa.score).toBe(60);
		expect(room.phase).toBe("turnEnd");
		expect(lastState(b.id)?.word).toBe(room.word);
		// The guess text itself is never broadcast.
		expect(chats(a.id).some((c) => c.kind === "message")).toBe(false);

		clock.advance(TURN_END_MS); // Noa's turn
		expect(room.drawerId).toBe(b.id);
		room.skip(b.id);
		clock.advance(TURN_END_MS);
		expect(room.phase).toBe("gameOver");
	});

	test("close guesses get a private hint", () => {
		const { a, b } = startTwoPlayerGame();
		room.choose(a.id, 0);
		const word = room.word!;
		room.chat(b.id, word.slice(0, -1));
		if (word.length >= 4) {
			expect(chats(b.id).some((c) => c.kind === "close")).toBe(true);
			expect(chats(a.id).some((c) => c.kind === "close")).toBe(false);
		}
	});

	test("drawer can't chat during the turn", () => {
		const { a } = startTwoPlayerGame();
		room.choose(a.id, 0);
		room.chat(a.id, "hello");
		expect(chats(a.id).at(-1)?.kind).toBe("warn");
	});

	test("draw ops are relayed to others and undo removes the last stroke", () => {
		const { a, b } = startTwoPlayerGame();
		room.choose(a.id, 0);
		room.draw(a.id, { t: "begin", id: "s1", c: 0, s: 1, x: 1, y: 1 });
		room.draw(a.id, { t: "move", id: "s1", pts: [2, 2] });
		room.draw(a.id, { t: "fill", id: "f1", c: 3, x: 5, y: 5 });
		room.draw(a.id, { t: "undo" });
		expect(room.ops.map((o) => o.t)).toEqual(["begin", "move"]);
		expect(msgs(b.id).filter((m) => m.type === "draw")).toHaveLength(4);
		expect(msgs(a.id).filter((m) => m.type === "draw")).toHaveLength(0);
		room.draw(b.id, { t: "clear" });
		expect(room.ops).toHaveLength(2);
	});

	test("reconnecting within the grace period keeps the score", () => {
		const { a, b } = startTwoPlayerGame();
		room.choose(a.id, 0);
		room.chat(b.id, room.word!);
		const score = room.players.get(b.id)!.score;
		room.disconnect(b.id);
		clock.advance(RECONNECT_GRACE_MS - 1000);
		expect(room.reconnect(b.id, "wrong-token")).toBeNull();
		const back = room.reconnect(b.id, room.players.get(b.id)!.token);
		expect(back?.score).toBe(score);
		clock.advance(5000);
		expect(room.players.has(b.id)).toBe(true);
	});

	test("players are removed after the grace period; game stops below 2 players", () => {
		const { a, b } = startTwoPlayerGame();
		room.disconnect(b.id);
		clock.advance(RECONNECT_GRACE_MS);
		expect(room.players.has(b.id)).toBe(false);
		expect(room.phase).toBe("lobby");
		expect(room.hostId).toBe(a.id);
	});

	test("host moves on when the host leaves", () => {
		const a = room.addPlayer("Sam", 0)!;
		const b = room.addPlayer("Noa", 1)!;
		room.removePlayer(a.id, "left");
		expect(room.hostId).toBe(b.id);
	});

	test("letters are revealed over time", () => {
		const a = room.addPlayer("Sam", 0)!;
		const b = room.addPlayer("Noa", 1)!;
		room.updateSettings(a.id, {
			rounds: 1,
			drawTime: 60,
			wordList: "animals",
			customWords: ["crocodile", "flamingo", "elephant"],
			onlyCustom: true,
		});
		room.start(a.id);
		room.choose(a.id, 0);
		const hidden = () =>
			[...(lastState(b.id)?.hint ?? "")].filter((c) => c === "_").length;
		const before = hidden();
		clock.advance(45_000);
		expect(hidden()).toBe(before - 2);
	});
});

test("word lists: every tier is well stocked and no word appears twice", () => {
	const all = WORD_LISTS.mix!.words;
	for (const tier of [all.easy, all.medium, all.hard])
		expect(tier.length).toBeGreaterThanOrEqual(90);
	const flat = [...all.easy, ...all.medium, ...all.hard].map((w) =>
		w.toLowerCase(),
	);
	const dupes = flat.filter((w, i) => flat.indexOf(w) !== i);
	expect(dupes).toEqual([]);
	for (const w of flat) expect(w).toMatch(/^[a-z]+( [a-z]+)?$/);
});

test("editDistance", () => {
	expect(editDistance("giraffe", "girafe")).toBe(1);
	expect(editDistance("cat", "dog")).toBe(3);
	expect(editDistance("", "ab")).toBe(2);
});
