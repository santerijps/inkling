import {
	AVATARS,
	BRUSH_SIZES,
	DIFFICULTY_LABEL,
	DIFFICULTY_MULTIPLIER,
	DRAW_TIME_OPTIONS,
	type DrawOp,
	PALETTE,
	ROUND_OPTIONS,
	type RoomView,
	type ServerMessage,
	type Settings,
	type WordChoice,
	cleanRoomCode,
	isRoomCode,
	parseCustomWords,
} from "../shared/protocol";
import { avatarIcon } from "./avatars";
import { CanvasEngine, DrawInput, type Tool } from "./canvas";
import { type ConnState, Connection } from "./net";
import { isMuted, play, setMuted, unlockAudio } from "./sound";

const APP_NAME = "Inkling";

// ---------- tiny DOM helpers ----------

const $ = <T extends HTMLElement = HTMLElement>(id: string) =>
	document.getElementById(id) as T;

function el<K extends keyof HTMLElementTagNameMap>(
	tag: K,
	props: Partial<Record<string, string>> = {},
	...children: (Node | string | null | false)[]
): HTMLElementTagNameMap[K] {
	const node = document.createElement(tag);
	for (const [k, v] of Object.entries(props)) {
		if (v === undefined) continue;
		if (k === "class") node.className = v;
		else if (k === "text") node.textContent = v;
		else node.setAttribute(k, v);
	}
	for (const c of children) if (c) node.append(c);
	return node;
}

const SVG_NS = "http://www.w3.org/2000/svg";
function icon(d: string, size = 22): SVGSVGElement {
	const svg = document.createElementNS(SVG_NS, "svg");
	svg.setAttribute("width", String(size));
	svg.setAttribute("height", String(size));
	svg.setAttribute("viewBox", "0 0 24 24");
	svg.setAttribute("aria-hidden", "true");
	svg.setAttribute("fill", "none");
	svg.setAttribute("stroke", "currentColor");
	svg.setAttribute("stroke-width", "2");
	svg.setAttribute("stroke-linecap", "round");
	svg.setAttribute("stroke-linejoin", "round");
	const path = document.createElementNS(SVG_NS, "path");
	path.setAttribute("d", d);
	svg.append(path);
	return svg;
}

// ---------- storage ----------

interface Profile {
	name: string;
	avatar: number;
}
interface Session {
	playerId: string;
	token: string;
}

// The profile (name, animal) is remembered across visits; the room session only
// per tab, so two tabs in one browser are two players, and a reload rejoins.
const area = (key: string) =>
	key.startsWith("inkling:session:") ? sessionStorage : localStorage;

const store = {
	get<T>(key: string): T | null {
		try {
			const v = area(key).getItem(key);
			return v ? (JSON.parse(v) as T) : null;
		} catch {
			return null;
		}
	},
	set(key: string, value: unknown) {
		try {
			area(key).setItem(key, JSON.stringify(value));
		} catch {
			// Private mode or storage full: the game still works, it just won't remember you.
		}
	},
	remove(key: string) {
		try {
			area(key).removeItem(key);
		} catch {}
	},
};
const PROFILE_KEY = "inkling:profile";
const sessionKey = (room: string) => `inkling:session:${room}`;

// ---------- app state ----------

const randomAvatar = () => Math.floor(Math.random() * AVATARS.length);
const savedProfile = store.get<Partial<Profile>>(PROFILE_KEY);
let profile: Profile = {
	name: typeof savedProfile?.name === "string" ? savedProfile.name : "",
	// Profiles saved before animals had a colour instead: pick a fresh animal.
	avatar:
		typeof savedProfile?.avatar === "number" &&
		savedProfile.avatar < AVATARS.length
			? savedProfile.avatar
			: randomAvatar(),
};
let intent: { kind: "create" } | { kind: "join"; roomId: string } | null = null;
let roomId: string | null = null;
let me: Session | null = null;
let view: RoomView | null = null;
let choices: WordChoice[] = [];
let phaseDeadline = 0;
let currentScreen = "";
let everConnected = false;
let focusBoardWhenDrawing = false;
let announcedTimes = new Set<number>();
let tickedSeconds = new Set<number>();
let lastHint: string | null = null;

const toolState = { tool: "brush" as Tool, color: 0, size: 1 };

const conn = new Connection(onMessage, onConnState, onOpen);

// ---------- elements ----------

const screens = {
	home: $("screen-home"),
	lobby: $("screen-lobby"),
	game: $("screen-game"),
	over: $("screen-over"),
};
const board = $<HTMLCanvasElement>("board");
const engine = new CanvasEngine(board);
const chatLog = $<HTMLUListElement>("chat-log");
const guessInput = $<HTMLInputElement>("guess-input");
const dialog = $<HTMLDialogElement>("choose-dialog");

const input = new DrawInput({
	board,
	cursorLayer: $<HTMLCanvasElement>("cursor-layer"),
	getTool: () => toolState,
	canDraw: () => isDrawing(),
	local: (op) => engine.apply(op),
	send: (op) => conn.send({ type: "draw", op }),
	announce: (t) => ($("pen-status").textContent = t),
});

function isDrawer() {
	return !!view && !!me && view.drawerId === me.playerId;
}
function isDrawing() {
	return isDrawer() && view?.phase === "drawing";
}
function isHost() {
	return !!view && !!me && view.hostId === me.playerId;
}
function playerName(id: string | null) {
	return view?.players.find((p) => p.id === id)?.name ?? "Someone";
}

// ---------- announcements (screen readers) ----------

function announce(text: string, urgent = false) {
	const region = $(urgent ? "alert" : "announcer");
	region.textContent = "";
	setTimeout(() => (region.textContent = text), 50);
}

// ---------- connection ----------

function onOpen() {
	everConnected = true;
	if (intent?.kind === "create") {
		conn.send({
			type: "create",
			name: profile.name,
			avatar: profile.avatar,
		});
	} else if (intent?.kind === "join") {
		const session = store.get<Session>(sessionKey(intent.roomId));
		conn.send({
			type: "join",
			roomId: intent.roomId,
			name: profile.name,
			avatar: profile.avatar,
			...(session ?? {}),
		});
	}
}

function onConnState(state: ConnState, attempt: number) {
	const banner = $("conn-banner");
	if (state === "open") {
		banner.hidden = true;
		return;
	}
	if (state === "replaced") {
		banner.textContent = `You opened this game in another tab or device. Reload this page to play here instead.`;
		banner.hidden = false;
		return;
	}
	if (!intent) {
		banner.hidden = true;
		return;
	}
	banner.textContent =
		everConnected && view
			? "Connection lost. Reconnecting…"
			: attempt > 2
				? "Still connecting. The game server may be waking up, which can take up to a minute."
				: "Connecting to the game server…";
	banner.hidden = false;
}

function want(next: typeof intent) {
	intent = next;
	conn.start();
	if (conn.isOpen) onOpen();
	else onConnState("connecting", 0);
}

function onMessage(msg: ServerMessage) {
	switch (msg.type) {
		case "welcome":
			me = { playerId: msg.playerId, token: msg.token };
			roomId = msg.roomId;
			intent = { kind: "join", roomId: msg.roomId };
			store.set(sessionKey(msg.roomId), me);
			if (location.hash.slice(1) !== msg.roomId)
				history.replaceState(null, "", `#${msg.roomId}`);
			break;
		case "state": {
			const prev = view;
			view = msg.room;
			if (view.remainingMs !== null)
				phaseDeadline = performance.now() + view.remainingMs;
			if (
				!prev ||
				prev.phase !== view.phase ||
				prev.drawerId !== view.drawerId
			) {
				announcedTimes = new Set();
				tickedSeconds = new Set();
				input.reset();
			}
			playStateSounds(prev, view);
			render(prev);
			break;
		}
		case "choices":
			choices = msg.words;
			render(view);
			break;
		case "canvas":
			engine.load(msg.ops);
			break;
		case "draw":
			engine.apply(msg.op);
			break;
		case "chat":
			addChat(msg.kind, msg.text, msg.name);
			// Guesses get their own sounds from the state; your own messages stay quiet.
			if (
				(msg.kind === "message" || msg.kind === "guessed") &&
				msg.name !== playerName(me?.playerId ?? null)
			)
				play("blip");
			break;
		case "error":
			onServerError(msg.code, msg.message);
			break;
	}
}

/** Sounds for what changed between two states: guesses, and turns starting and ending. */
function playStateSounds(prev: RoomView | null, next: RoomView) {
	// The first state after joining or reconnecting describes the past: stay quiet.
	if (!prev || prev.id !== next.id) return;
	let delay = 0;
	if (next.phase === "drawing" || next.phase === "turnEnd") {
		const newlyGuessed = next.players.filter(
			(p) =>
				p.guessed &&
				prev.players.some((q) => q.id === p.id && !q.guessed),
		);
		if (newlyGuessed.some((p) => p.id === me?.playerId)) {
			play("correct");
			delay = 0.45;
		} else if (newlyGuessed.length) {
			play("otherGuessed");
			delay = 0.45;
		}
	}
	if (prev.phase === next.phase) return;
	if (next.phase === "drawing") play("turnStart", delay);
	else if (next.phase === "turnEnd") play("turnEnd", delay);
}

function onServerError(code: string | undefined, message: string) {
	if (code === "room_not_found" || code === "room_full") {
		if (intent?.kind === "join") store.remove(sessionKey(intent.roomId));
		resetToHome();
		showCodeError(message);
		return;
	}
	if (currentScreen === "lobby") {
		const err = $("lobby-error");
		err.textContent = message;
		err.hidden = false;
	} else {
		addChat("warn", message);
	}
}

// ---------- home ----------

function buildHome() {
	const picker = $("avatar-picker");
	AVATARS.forEach((a, i) => {
		const id = `avatar-${i}`;
		const radio = el("input", {
			type: "radio",
			name: "avatar",
			id,
			value: String(i),
		});
		radio.checked = i === profile.avatar;
		radio.addEventListener("change", () => {
			profile.avatar = i;
			store.set(PROFILE_KEY, profile);
		});
		const label = el(
			"label",
			{ for: id },
			el("span", { class: "avatar-ring" }, avatarIcon(i, 48)),
			el("span", { class: "avatar-name", text: a.name }),
		);
		picker.append(el("div", { class: "avatar-option" }, radio, label));
	});

	const nameInput = $<HTMLInputElement>("name-input");
	nameInput.value = profile.name;
	nameInput.addEventListener("input", () => setNameError(false));

	$("profile-form").addEventListener("submit", (e) => {
		e.preventDefault();
		if (!readName()) return;
		const code = inviteCode();
		want(code ? { kind: "join", roomId: code } : { kind: "create" });
	});

	const codeInput = $<HTMLInputElement>("code-input");
	codeInput.addEventListener("input", () => {
		codeInput.removeAttribute("aria-invalid");
		$("code-error").hidden = true;
	});
	$("join-form").addEventListener("submit", (e) => {
		e.preventDefault();
		const code = cleanRoomCode(codeInput.value);
		if (!isRoomCode(code)) {
			showCodeError("Room codes are 5 letters and numbers, like K7QM2.");
			return;
		}
		if (!readName()) return;
		want({ kind: "join", roomId: code });
	});
}

function readName(): boolean {
	const nameInput = $<HTMLInputElement>("name-input");
	const name = nameInput.value.replace(/\s+/g, " ").trim();
	if (!name) {
		setNameError(true);
		nameInput.focus();
		return false;
	}
	profile.name = name;
	store.set(PROFILE_KEY, profile);
	return true;
}

function setNameError(on: boolean) {
	const nameInput = $("name-input");
	$("name-error").hidden = !on;
	if (on) nameInput.setAttribute("aria-invalid", "true");
	else nameInput.removeAttribute("aria-invalid");
}

function showCodeError(message: string) {
	const codeInput = $("code-input");
	const err = $("code-error");
	err.textContent = message;
	err.hidden = false;
	codeInput.setAttribute("aria-invalid", "true");
	$("join-section").hidden = false;
	codeInput.focus();
}

/** A room code from the URL (an invite link) that we're not in yet. */
function inviteCode(): string | null {
	const code = cleanRoomCode(decodeURIComponent(location.hash.slice(1)));
	return isRoomCode(code) ? code : null;
}

/**
 * True when this tab is already in that room (a reload), so it rejoins straight away.
 * A new invite always stops at the home screen first, to pick a name and an animal.
 */
function isRejoin(code: string): boolean {
	return !!profile.name && !!store.get<Session>(sessionKey(code));
}

function renderHome() {
	const code = inviteCode();
	const note = $("invite-note");
	note.hidden = !code;
	note.textContent = code
		? `You're joining room ${code}. Pick your name and animal first.`
		: "";
	$("primary-action").textContent = code
		? `Join room ${code}`
		: "Create a room";
	$("join-section").hidden = !!code;
}

function resetToHome() {
	intent = null;
	roomId = null;
	me = null;
	view = null;
	choices = [];
	engine.load([]);
	chatLog.replaceChildren();
	if (dialog.open) dialog.close();
	if (location.hash)
		history.replaceState(null, "", location.pathname + location.search);
	$("conn-banner").hidden = true;
	render(null);
}

function leave() {
	conn.send({ type: "leave" });
	if (roomId) store.remove(sessionKey(roomId));
	resetToHome();
}

// ---------- lobby ----------

function buildLobby() {
	const rounds = $<HTMLSelectElement>("rounds-select");
	for (const r of ROUND_OPTIONS)
		rounds.append(el("option", { value: String(r), text: String(r) }));
	const time = $<HTMLSelectElement>("time-select");
	for (const t of DRAW_TIME_OPTIONS)
		time.append(el("option", { value: String(t), text: `${t} seconds` }));

	let debounce: ReturnType<typeof setTimeout> | undefined;
	const push = () => {
		clearTimeout(debounce);
		if (isHost()) conn.send({ type: "settings", settings: readSettings() });
	};
	for (const id of [
		"rounds-select",
		"time-select",
		"list-select",
		"only-custom",
	])
		$(id).addEventListener("change", push);
	$("custom-words").addEventListener("input", () => {
		updateCustomCount(
			parseCustomWords($<HTMLTextAreaElement>("custom-words").value)
				.length,
		);
		clearTimeout(debounce);
		debounce = setTimeout(push, 400);
	});
	$("custom-words").addEventListener("blur", push);
	$("settings-form").addEventListener("submit", (e) => e.preventDefault());

	$("start-btn").addEventListener("click", () => {
		$("lobby-error").hidden = true;
		conn.send({ type: "start" });
	});
	$("share-btn").addEventListener("click", shareInvite);
	$("copy-btn").addEventListener("click", () => copyInvite());
	if (!("share" in navigator)) {
		$("share-btn").hidden = true;
		$("copy-btn").classList.add("grow");
		$("copy-btn").textContent = "Copy invite link";
	}
}

function readSettings(): Settings {
	return {
		rounds: Number($<HTMLSelectElement>("rounds-select").value),
		drawTime: Number($<HTMLSelectElement>("time-select").value),
		wordList: $<HTMLSelectElement>("list-select").value,
		customWords: parseCustomWords(
			$<HTMLTextAreaElement>("custom-words").value,
		),
		onlyCustom: $<HTMLInputElement>("only-custom").checked,
	};
}

function updateCustomCount(n: number) {
	const only = $<HTMLInputElement>("only-custom").checked;
	$("custom-count").textContent =
		n === 0
			? "No words added."
			: `${n} word${n === 1 ? "" : "s"} added.` +
				(only && n < 3
					? " Add at least 3 to use only your words."
					: "");
}

function inviteUrl() {
	return `${location.origin}${location.pathname}#${roomId}`;
}

async function shareInvite() {
	try {
		await navigator.share({
			title: `Join my ${APP_NAME} game`,
			text: `Room ${roomId}`,
			url: inviteUrl(),
		});
	} catch (err) {
		if ((err as Error).name !== "AbortError") copyInvite();
	}
}

async function copyInvite() {
	const status = $("copy-status");
	try {
		await navigator.clipboard.writeText(inviteUrl());
		status.textContent = "Invite link copied.";
	} catch {
		status.textContent = `Copy this link: ${inviteUrl()}`;
	}
}

function setIfIdle(
	element: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement,
	value: string,
) {
	if (document.activeElement !== element && element.value !== value)
		element.value = value;
}

function renderLobby(v: RoomView) {
	const host = isHost();
	$("lobby-code").textContent = v.id;
	$("host-badge").hidden = !host;

	const list = $("lobby-players");
	list.replaceChildren(
		...v.players.map((p) => {
			const tags = [
				p.id === me?.playerId ? "you" : "",
				p.id === v.hostId ? "host" : "",
				p.connected ? "" : "offline",
			].filter(Boolean);
			return el(
				"li",
				{},
				avatarIcon(p.avatar, 28),
				el("span", {
					text: p.name + (tags.length ? ` (${tags.join(", ")})` : ""),
				}),
			);
		}),
	);
	$("lobby-players-title").textContent =
		`Players · ${v.players.length} of 10`;

	const listSelect = $<HTMLSelectElement>("list-select");
	if (listSelect.options.length !== v.wordLists.length) {
		listSelect.replaceChildren(
			...v.wordLists.map((l) =>
				el("option", { value: l.id, text: l.name }),
			),
		);
	}
	setIfIdle($<HTMLSelectElement>("rounds-select"), String(v.settings.rounds));
	setIfIdle($<HTMLSelectElement>("time-select"), String(v.settings.drawTime));
	setIfIdle(listSelect, v.settings.wordList);
	const custom = $<HTMLTextAreaElement>("custom-words");
	if (
		document.activeElement !== custom &&
		parseCustomWords(custom.value).join(",") !==
			v.settings.customWords.join(",")
	)
		custom.value = v.settings.customWords.join(", ");
	const only = $<HTMLInputElement>("only-custom");
	if (document.activeElement !== only) only.checked = v.settings.onlyCustom;
	updateCustomCount(
		host
			? parseCustomWords(custom.value).length
			: v.settings.customWords.length,
	);

	$<HTMLFieldSetElement>("settings-fields").disabled = !host;
	$("settings-note").hidden = host;
	$("start-btn").hidden = !host;
	const waiting = $("waiting-note");
	waiting.hidden = host && v.players.length >= 2;
	waiting.textContent = host
		? "Invite at least one more player to start."
		: "Waiting for the host to start the game…";
}

// ---------- game ----------

const TOOL_ICONS: Record<Tool, { label: string; d: string }> = {
	brush: {
		label: "Brush",
		d: "M4 20c3 0 5-2 5-4s-2-3-3-2-2 3-2 6zM9 15L20 4",
	},
	fill: {
		label: "Fill",
		d: "M5 11l7-7 7 7-7 7zM19 14c0 2 1 3 1 4a1 1 0 01-2 0c0-1 1-2 1-4z",
	},
	eraser: { label: "Eraser", d: "M7 20h10M4 15l9-9 6 6-7 7H8z" },
};

/** A set of role="radio" buttons with arrow-key navigation and one tab stop. */
function radioGroup(
	container: HTMLElement,
	buttons: HTMLButtonElement[],
	selected: number,
	onSelect: (i: number) => void,
	columns = buttons.length,
) {
	const select = (i: number, focus: boolean) => {
		buttons.forEach((b, j) => {
			b.setAttribute("aria-checked", String(i === j));
			b.tabIndex = i === j ? 0 : -1;
		});
		if (focus) buttons[i]!.focus();
		onSelect(i);
	};
	buttons.forEach((b, i) => {
		b.type = "button";
		b.setAttribute("role", "radio");
		b.addEventListener("click", () => select(i, false));
		b.addEventListener("keydown", (e) => {
			const n = buttons.length;
			const moves: Record<string, number> = {
				ArrowRight: 1,
				ArrowLeft: -1,
				ArrowDown: columns,
				ArrowUp: -columns,
			};
			let next: number | null = null;
			if (e.key in moves) next = (i + moves[e.key]! + n) % n;
			else if (e.key === "Home") next = 0;
			else if (e.key === "End") next = n - 1;
			if (next === null) return;
			e.preventDefault();
			select(next, true);
		});
		container.append(b);
	});
	select(selected, false);
}

function buildGame() {
	radioGroup(
		$("palette"),
		PALETTE.map((c) =>
			el("button", {
				class: "swatch",
				"aria-label": c.name,
				style: `background:${c.hex}`,
			}),
		),
		toolState.color,
		(i) => {
			toolState.color = i;
			if (toolState.tool === "eraser") selectTool("brush");
		},
		7,
	);
	radioGroup(
		$("sizes"),
		BRUSH_SIZES.map((s) =>
			el(
				"button",
				{ class: "tool-btn", "aria-label": `${s.name} brush` },
				el("span", {
					class: "size-dot",
					style: `width:${Math.min(22, s.px)}px;height:${Math.min(22, s.px)}px`,
				}),
			),
		),
		toolState.size,
		(i) => (toolState.size = i),
	);
	const kinds = Object.keys(TOOL_ICONS) as Tool[];
	toolButtons = kinds.map((k) =>
		el(
			"button",
			{ class: "tool-btn", "aria-label": TOOL_ICONS[k].label },
			icon(TOOL_ICONS[k].d),
		),
	);
	radioGroup(
		$("tool-kinds"),
		toolButtons,
		0,
		(i) => (toolState.tool = kinds[i]!),
	);

	const op = (o: DrawOp) => {
		if (!isDrawing()) return;
		engine.apply(o);
		conn.send({ type: "draw", op: o });
	};
	$("undo-btn").addEventListener("click", () => {
		op({ t: "undo" });
		announce("Undone.");
	});
	$("clear-btn").addEventListener("click", () => {
		op({ t: "clear" });
		announce("Canvas cleared.");
	});
	$("skip-btn").addEventListener("click", () => conn.send({ type: "skip" }));
	$("choose-skip").addEventListener("click", () => {
		conn.send({ type: "skip" });
		dialog.close();
	});
	dialog.addEventListener("cancel", (e) => e.preventDefault());

	$("guess-form").addEventListener("submit", (e) => {
		e.preventDefault();
		const text = guessInput.value.trim();
		if (!text) return;
		conn.send({ type: "chat", text });
		guessInput.value = "";
	});

	for (const b of document.querySelectorAll<HTMLButtonElement>(".leave-btn"))
		b.addEventListener("click", () => {
			if (
				view &&
				view.phase !== "lobby" &&
				view.phase !== "gameOver" &&
				!confirm("Leave the game? Your score will be lost.")
			)
				return;
			leave();
		});
	$("again-btn").addEventListener("click", () =>
		conn.send({ type: "playAgain" }),
	);
}

const SPEAKER = "M11 5L6 9H3v6h3l5 4z";
const SOUND_ON = `${SPEAKER}M15.5 8.5a5 5 0 010 7M18.5 5.5a9 9 0 010 13`;
const SOUND_OFF = `${SPEAKER}M16 9l6 6M22 9l-6 6`;

/**
 * Every mute button shows the same setting, which is saved for next time.
 * Its label says what a tap does ("Mute sounds" or "Unmute sounds").
 */
function buildMute() {
	const buttons = document.querySelectorAll<HTMLButtonElement>(".mute-btn");
	const show = () => {
		for (const b of buttons) {
			b.querySelector(".mute-icon")!.replaceChildren(
				icon(isMuted() ? SOUND_OFF : SOUND_ON),
			);
			b.querySelector(".mute-label")!.textContent = isMuted()
				? "Unmute sounds"
				: "Mute sounds";
		}
	};
	for (const b of buttons)
		b.addEventListener("click", () => {
			setMuted(!isMuted());
			show();
			announce(isMuted() ? "Sounds off." : "Sounds on.");
		});
	show();
}

/** The game header's menu on phones. On wide screens its items show inline instead. */
const menuBtn = $<HTMLButtonElement>("menu-btn");
const gameMenu = $("game-menu");

function setMenuOpen(open: boolean, refocus = false) {
	gameMenu.classList.toggle("open", open);
	menuBtn.setAttribute("aria-expanded", String(open));
	if (open) gameMenu.querySelector<HTMLButtonElement>("button")?.focus();
	else if (refocus) menuBtn.focus();
}

function buildMenu() {
	menuBtn.addEventListener("click", () =>
		setMenuOpen(!gameMenu.classList.contains("open")),
	);
	// A choice closes the menu (leaving asks first, in its own handler).
	gameMenu.addEventListener("click", (e) => {
		if ((e.target as Element).closest("button")) setMenuOpen(false, true);
	});
	menuBtn.parentElement!.addEventListener("keydown", (e) => {
		if (e.key === "Escape" && gameMenu.classList.contains("open"))
			setMenuOpen(false, true);
	});
	document.addEventListener("pointerdown", (e) => {
		const t = e.target as Node;
		if (!gameMenu.contains(t) && !menuBtn.contains(t)) setMenuOpen(false);
	});
}

let toolButtons: HTMLButtonElement[] = [];
function selectTool(t: Tool) {
	const i = (Object.keys(TOOL_ICONS) as Tool[]).indexOf(t);
	toolButtons[i]?.click();
}

function addChat(kind: string, text: string, name?: string) {
	const li = el("li", { class: kind });
	if (name) li.append(el("b", { text: name }), " ");
	li.append(text);
	const nearBottom =
		chatLog.scrollHeight - chatLog.scrollTop - chatLog.clientHeight < 40;
	chatLog.append(li);
	while (chatLog.children.length > 150) chatLog.firstElementChild?.remove();
	if (nearBottom) chatLog.scrollTop = chatLog.scrollHeight;
}

function hintLabel(hint: string) {
	const parts = [...hint].map((ch) =>
		ch === "_" ? "blank" : ch === " " ? "space" : ch,
	);
	const letters = [...hint].filter((c) => c !== " " && c !== "-").length;
	return `Guess the word: ${letters} letters. ${parts.join(", ")}`;
}

function renderWord(v: RoomView) {
	const caption = $("word-caption");
	const title = $("game-title");
	title.classList.remove("hint");
	title.removeAttribute("aria-label");
	if (v.phase === "choosing") {
		caption.textContent = "";
		title.textContent = isDrawer()
			? "Pick a word"
			: `${playerName(v.drawerId)} is choosing`;
	} else if (v.word) {
		caption.textContent =
			v.phase === "turnEnd"
				? "The word was"
				: isDrawer()
					? "Draw this"
					: "You got it!";
		title.textContent = v.word.toUpperCase();
	} else if (v.hint) {
		caption.textContent = "Guess this";
		title.classList.add("hint");
		title.replaceChildren(
			...[...v.hint].map((ch) =>
				ch === " "
					? el("span", { class: "gap" })
					: ch === "_"
						? "_"
						: ch.toUpperCase(),
			),
		);
		title.setAttribute("aria-label", hintLabel(v.hint));
		if (
			lastHint &&
			lastHint !== v.hint &&
			lastHint.length === v.hint.length
		)
			announce(`New hint. ${hintLabel(v.hint)}`);
	} else {
		caption.textContent = "";
		title.textContent = "";
	}
	lastHint = v.hint;
	fitWord();
}

/** Shrinks the header word until its longest word fits, so it never breaks mid-word. */
function fitWord() {
	const title = $("game-title");
	title.style.fontSize = "";
	title.style.overflowWrap = "";
	title.style.whiteSpace = "nowrap";
	if (!title.textContent) return;
	const overflows = () => title.scrollWidth > title.clientWidth + 1;
	const full = parseFloat(getComputedStyle(title).fontSize);
	// First try to keep the header on one line, shrinking a little if needed.
	let size = full;
	while (overflows() && size > 15) {
		size -= 1;
		title.style.fontSize = `${size}px`;
	}
	if (!overflows()) return;
	// Still too long: wrap between words, shrinking only a word too long for a line.
	title.style.whiteSpace = "";
	title.style.fontSize = "";
	size = full;
	while (overflows() && size > 12) {
		size -= 1;
		title.style.fontSize = `${size}px`;
	}
	// A host's very long custom word may still not fit: let it wrap rather than spill.
	if (overflows()) title.style.overflowWrap = "anywhere";
}

function renderOverlay(v: RoomView) {
	const overlay = $("canvas-overlay");
	const content = $("overlay-content");
	if (v.phase === "choosing" && !isDrawer()) {
		content.replaceChildren(
			el("p", {
				class: "overlay-big",
				text: `${playerName(v.drawerId)} is choosing a word…`,
			}),
		);
		overlay.hidden = false;
	} else if (v.phase === "turnEnd") {
		const scored = [...v.players].sort(
			(a, b) => b.turnPoints - a.turnPoints,
		);
		content.replaceChildren(
			el("p", {
				class: "overlay-big",
				text: v.word ? `The word was ${v.word}` : "Turn skipped",
			}),
			el(
				"ul",
				{ class: "turn-points" },
				...scored.map((p) =>
					el(
						"li",
						{},
						`${p.name} `,
						el("span", {
							class: "plus",
							text: p.turnPoints ? `+${p.turnPoints}` : "+0",
						}),
					),
				),
			),
		);
		overlay.hidden = false;
	} else {
		overlay.hidden = true;
	}
}

function renderPlayers(v: RoomView) {
	const ranked = [...v.players].sort((a, b) => b.score - a.score);
	$("game-players").replaceChildren(
		...ranked.map((p, i) => {
			const status =
				p.id === v.drawerId && v.phase !== "turnEnd"
					? "Drawing"
					: !p.connected
						? "Offline"
						: p.guessed
							? "Guessed it"
							: v.phase === "drawing"
								? "Guessing"
								: "";
			const classes = [
				p.id === me?.playerId ? "me" : "",
				p.guessed ? "guessed" : "",
				p.connected ? "" : "offline",
			].join(" ");
			return el(
				"li",
				{
					class: classes,
					style: `--player:${AVATARS[p.avatar]?.color}`,
				},
				el("span", { class: "p-rank", text: String(i + 1) }),
				avatarIcon(p.avatar, 30),
				el(
					"span",
					{ class: "p-body" },
					el("span", {
						class: "p-name",
						text: p.name + (p.id === me?.playerId ? " (you)" : ""),
					}),
					el("span", {
						class: "p-meta",
						text: `${p.score} pts${status ? ` · ${status}` : ""}`,
					}),
				),
			);
		}),
	);
}

function renderGame(v: RoomView) {
	const drawer = isDrawer();
	const drawing = isDrawing();
	screens.game.classList.toggle(
		"is-drawer",
		drawer && (v.phase === "choosing" || v.phase === "drawing"),
	);
	// Phones show the short form; screen readers always get the long one.
	$("round-label").replaceChildren(
		el("span", {
			class: "round-long",
			text: `Round ${v.round} of ${v.settings.rounds}`,
		}),
		el("span", {
			class: "round-short",
			"aria-hidden": "true",
			text: `${v.round}/${v.settings.rounds}`,
		}),
	);
	renderWord(v);
	renderOverlay(v);
	renderPlayers(v);

	const tag = $("drawer-tag");
	tag.hidden = v.phase !== "drawing" || drawer;
	tag.textContent = `${playerName(v.drawerId)} is drawing`;

	$("tools").hidden = !drawing;
	$("canvas-wrap").classList.toggle("can-draw", drawing);
	board.tabIndex = drawing ? 0 : -1;
	if (drawing) {
		board.setAttribute("role", "application");
		board.setAttribute("aria-label", "Drawing canvas");
		$("canvas-help").textContent =
			"Draw with a mouse, finger or pen. With a keyboard: arrow keys move the pen, Space or Enter puts it down or lifts it, Shift with an arrow moves in small steps, Escape lifts the pen.";
	} else {
		board.setAttribute("role", "img");
		board.setAttribute(
			"aria-label",
			v.phase === "drawing"
				? `Picture being drawn by ${playerName(v.drawerId)}`
				: "Drawing canvas",
		);
		$("canvas-help").textContent = "";
	}
	if (drawing && focusBoardWhenDrawing) {
		focusBoardWhenDrawing = false;
		board.focus({ preventScroll: true });
	}

	const me_ = v.players.find((p) => p.id === me?.playerId);
	guessInput.disabled = drawing;
	guessInput.placeholder = drawing
		? "Chat opens after your turn"
		: v.phase === "drawing" && me_?.guessed
			? "Chat with players who got it"
			: v.phase === "drawing"
				? "Type your guess"
				: "Say something";
	(guessInput.nextElementSibling as HTMLButtonElement).disabled = drawing;

	// Word choice dialog
	if (v.phase === "choosing" && drawer && choices.length) {
		const box = $("choices");
		const key = choices.map((c) => c.word).join("|");
		if (box.dataset.key !== key) {
			box.dataset.key = key;
			box.replaceChildren(
				...choices.map((c, i) => {
					const b = el("button", {
						type: "button",
						class: "btn btn-outline choice",
					});
					b.append(
						el("span", { class: "choice-word", text: c.word }),
					);
					if (c.level) {
						const label = DIFFICULTY_LABEL[c.level];
						const bonus = DIFFICULTY_MULTIPLIER[c.level];
						b.append(
							el("span", {
								class: `level level-${c.level}`,
								text:
									bonus > 1
										? `${label} · ×${bonus} points`
										: label,
							}),
						);
						// Without this, screen readers run the two spans together ("treeEasy").
						b.setAttribute(
							"aria-label",
							bonus > 1
								? `${c.word}, ${label}, ${bonus} times the points`
								: `${c.word}, ${label}`,
						);
					}
					b.addEventListener("click", () => {
						conn.send({ type: "choose", index: i });
						focusBoardWhenDrawing = true;
						dialog.close();
					});
					return b;
				}),
			);
		}
		if (!dialog.open) dialog.showModal();
	} else if (dialog.open) {
		dialog.close();
	}
}

// ---------- game over ----------

function renderOver(v: RoomView) {
	const ranked = [...v.players].sort((a, b) => b.score - a.score);
	const top = ranked[0];
	$("winner-line").textContent = top
		? `${top.name} wins with ${top.score} points!`
		: "";
	$("final-scores").replaceChildren(
		...ranked.map((p, i) =>
			el(
				"li",
				{},
				el("span", { class: "rank", text: String(i + 1) }),
				avatarIcon(p.avatar, 32),
				el("span", {
					class: "name",
					text: p.name + (p.id === me?.playerId ? " (you)" : ""),
				}),
				el("span", { text: `${p.score} pts` }),
			),
		),
	);
	$("again-btn").hidden = !isHost();
	$("again-note").hidden = isHost();
}

// ---------- screens ----------

const TITLES: Record<string, string> = {
	// The title in index.html, which search engines show.
	home: document.title,
	lobby: `Lobby · ${APP_NAME}`,
	game: `Playing · ${APP_NAME}`,
	over: `Game over · ${APP_NAME}`,
};

function showScreen(name: keyof typeof screens) {
	if (currentScreen === name) return;
	const first = currentScreen === "";
	currentScreen = name;
	for (const [k, s] of Object.entries(screens)) s.hidden = k !== name;
	document.title = TITLES[name]!;
	if (name !== "game" && dialog.open) dialog.close();
	setMenuOpen(false);
	if (!first)
		screens[name]
			.querySelector<HTMLElement>("h1")
			?.focus({ preventScroll: true });
	window.scrollTo(0, 0);
}

function render(_prev: RoomView | null) {
	if (!view) {
		showScreen("home");
		renderHome();
		return;
	}
	if (view.phase === "lobby") {
		showScreen("lobby");
		renderLobby(view);
	} else if (view.phase === "gameOver") {
		showScreen("over");
		renderOver(view);
	} else {
		showScreen("game");
		renderGame(view);
	}
}

// ---------- timer ----------

function tick() {
	const timer = $("timer");
	if (!view || view.remainingMs === null || currentScreen !== "game") {
		timer.textContent = "";
		return;
	}
	const left = Math.max(
		0,
		Math.ceil((phaseDeadline - performance.now()) / 1000),
	);
	const text = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`;
	if (timer.textContent !== text) {
		timer.textContent = text;
		timer.setAttribute("aria-label", `${left} seconds left`);
	}
	timer.classList.toggle("low", view.phase === "drawing" && left <= 10);
	if (view.phase === "drawing") {
		for (const mark of [30, 10]) {
			if (left === mark && !announcedTimes.has(mark)) {
				announcedTimes.add(mark);
				announce(`${mark} seconds left.`);
			}
		}
		if (left >= 1 && left <= 5 && !tickedSeconds.has(left)) {
			tickedSeconds.add(left);
			play("tick", 0, left === 1);
		}
	}
	if (dialog.open)
		$("choose-time").textContent =
			`${left} ${left === 1 ? "second" : "seconds"} to choose. If you don't, a word is picked for you.`;
}

// ---------- phone keyboard and viewport ----------

let fullHeight = 0;
function updateViewport() {
	const h = window.visualViewport?.height ?? window.innerHeight;
	fullHeight = Math.max(fullHeight, window.innerHeight, h);
	document.documentElement.style.setProperty("--app-h", `${Math.round(h)}px`);
	document.body.classList.toggle("kbd-open", h < fullHeight * 0.75);
	if (currentScreen === "game") window.scrollTo(0, 0);
}
window.visualViewport?.addEventListener("resize", updateViewport);
window.addEventListener("resize", () => {
	updateViewport();
	fitWord();
});
window.addEventListener("orientationchange", () => {
	fullHeight = 0;
	setTimeout(updateViewport, 300);
});

// ---------- start ----------

window.addEventListener("hashchange", () => {
	const code = inviteCode();
	if (!code || code === roomId) return;
	if (roomId) leave();
	history.replaceState(null, "", `#${code}`);
	if (isRejoin(code)) want({ kind: "join", roomId: code });
	else render(null);
});

buildHome();
buildLobby();
buildGame();
buildMute();
buildMenu();
unlockAudio();
updateViewport();
render(null);
setInterval(tick, 250);

const initialCode = inviteCode();
conn.start(); // Connect early so a sleeping server starts waking up.
if (initialCode && isRejoin(initialCode))
	want({ kind: "join", roomId: initialCode });
