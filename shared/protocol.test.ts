import { describe, expect, test } from "bun:test";
import {
	type DrawOp,
	applyOpToList,
	cleanRoomCode,
	isRoomCode,
	makeRoomCode,
	parseClientMessage,
	parseCustomWords,
} from "./protocol";

describe("room codes", () => {
	test("generated codes are valid", () => {
		for (let i = 0; i < 100; i++)
			expect(isRoomCode(makeRoomCode())).toBe(true);
	});

	test("rejects ambiguous characters", () => {
		expect(isRoomCode("ABC0O")).toBe(false);
	});

	test("cleans typed codes", () => {
		expect(cleanRoomCode(" k7q-m2 ")).toBe("K7QM2");
	});
});

describe("parseClientMessage", () => {
	test("parses a join and tidies the name", () => {
		expect(
			parseClientMessage(
				'{"type":"join","roomId":"K7QM2","name":"  Sam   B ","avatar":2}',
			),
		).toEqual({ type: "join", roomId: "K7QM2", name: "Sam B", avatar: 2 });
	});

	test("accepts any of the 10 animals, and `color` from older pages", () => {
		expect(
			parseClientMessage('{"type":"create","name":"Sam","avatar":9}'),
		).toEqual({ type: "create", name: "Sam", avatar: 9 });
		expect(
			parseClientMessage('{"type":"create","name":"Sam","color":4}'),
		).toEqual({ type: "create", name: "Sam", avatar: 4 });
		expect(
			parseClientMessage('{"type":"create","name":"Sam","avatar":10}'),
		).toBeNull();
	});

	test("rejects junk", () => {
		expect(parseClientMessage("not json")).toBeNull();
		expect(parseClientMessage('{"type":"chat","text":"   "}')).toBeNull();
		expect(
			parseClientMessage(
				'{"type":"join","roomId":"nope","name":"Sam","color":0}',
			),
		).toBeNull();
		expect(
			parseClientMessage('{"type":"create","name":"Sam","color":99}'),
		).toBeNull();
	});

	test("clamps draw coordinates and rejects bad ops", () => {
		expect(
			parseClientMessage(
				JSON.stringify({
					type: "draw",
					op: { t: "move", id: "a", pts: [-5, 9999] },
				}),
			),
		).toEqual({ type: "draw", op: { t: "move", id: "a", pts: [0, 600] } });
		expect(
			parseClientMessage(
				JSON.stringify({
					type: "draw",
					op: { t: "move", id: "a", pts: [1] },
				}),
			),
		).toBeNull();
	});

	test("cleans custom words in settings", () => {
		const msg = parseClientMessage(
			JSON.stringify({
				type: "settings",
				settings: {
					rounds: 3,
					drawTime: 80,
					wordList: "animals",
					customWords: ["pine apple ", "Pine Apple", "x"],
					onlyCustom: false,
				},
			}),
		);
		expect(msg?.type === "settings" && msg.settings.customWords).toEqual([
			"pine apple",
		]);
	});
});

test("parseCustomWords splits on commas and new lines", () => {
	expect(parseCustomWords("lighthouse, Aunt  Maria\npineapple,,")).toEqual([
		"lighthouse",
		"Aunt Maria",
		"pineapple",
	]);
});

test("applyOpToList undo removes the last stroke only", () => {
	let ops: DrawOp[] = [];
	ops = applyOpToList(ops, { t: "begin", id: "a", c: 0, s: 0, x: 0, y: 0 });
	ops = applyOpToList(ops, { t: "begin", id: "b", c: 0, s: 0, x: 0, y: 0 });
	ops = applyOpToList(ops, { t: "move", id: "b", pts: [1, 1] });
	ops = applyOpToList(ops, { t: "undo" });
	expect(ops).toHaveLength(1);
	expect(applyOpToList(ops, { t: "clear" })).toEqual([]);
});
