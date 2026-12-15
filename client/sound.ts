// Short game sounds, synthesised with the Web Audio API: no audio files to load.

const MUTE_KEY = "inkling:muted";

let ctx: AudioContext | null = null;
let muted = readMuted();

function readMuted(): boolean {
	try {
		return localStorage.getItem(MUTE_KEY) === "1";
	} catch {
		return false;
	}
}

export function isMuted() {
	return muted;
}

export function setMuted(value: boolean) {
	muted = value;
	try {
		localStorage.setItem(MUTE_KEY, value ? "1" : "0");
	} catch {
		// Private mode: the choice lasts until the page closes.
	}
}

/**
 * Browsers only let a page play sound after the player has tapped or typed,
 * so the audio context is created (or resumed) on the first such input.
 */
export function unlockAudio() {
	const unlock = () => {
		try {
			ctx ??= new AudioContext();
			if (ctx.state === "suspended") void ctx.resume();
		} catch {
			// No Web Audio: the game stays silent.
		}
	};
	for (const ev of ["pointerdown", "keydown"])
		document.addEventListener(ev, unlock, { capture: true });
}

type Wave = OscillatorType;

/** One note: a quick attack, then a fade, which gives a bell-like decay. */
function tone(
	freq: number,
	start: number,
	dur: number,
	wave: Wave,
	gain: number,
	slideTo?: number,
) {
	if (!ctx || ctx.state !== "running") return;
	const t = ctx.currentTime + start;
	const osc = ctx.createOscillator();
	const amp = ctx.createGain();
	osc.type = wave;
	osc.frequency.setValueAtTime(freq, t);
	if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
	amp.gain.setValueAtTime(0.0001, t);
	amp.gain.exponentialRampToValueAtTime(gain, t + 0.01);
	amp.gain.exponentialRampToValueAtTime(0.0001, t + dur);
	osc.connect(amp).connect(ctx.destination);
	osc.start(t);
	osc.stop(t + dur + 0.05);
}

const SOUNDS = {
	/** You guessed the word: a rising ding. */
	correct(at: number) {
		tone(880, at, 0.15, "triangle", 0.2);
		tone(1318.5, at + 0.1, 0.4, "triangle", 0.2);
	},
	/** Someone else guessed it: a softer chime. */
	otherGuessed(at: number) {
		tone(1046.5, at, 0.5, "sine", 0.11);
		tone(1568, at + 0.06, 0.5, "sine", 0.05);
	},
	/** A drawing turn starts: an upbeat jingle. */
	turnStart(at: number) {
		[523.25, 659.25, 783.99, 1046.5].forEach((f, i) =>
			tone(f, at + i * 0.1, 0.2, "square", 0.05),
		);
	},
	/** A turn ends: a falling jingle. */
	turnEnd(at: number) {
		[783.99, 659.25, 523.25].forEach((f, i) =>
			tone(f, at + i * 0.15, 0.25, "triangle", 0.18),
		);
		tone(392, at + 0.45, 0.6, "triangle", 0.18);
	},
	/** One of the last seconds on the clock; the final one is higher. */
	tick(at: number, last = false) {
		tone(last ? 1200 : 900, at, 0.06, "square", 0.05);
	},
	/** A chat message or wrong guess: a quiet blip. */
	blip(at: number) {
		tone(600, at, 0.08, "sine", 0.09, 450);
	},
};

export type SoundName = keyof typeof SOUNDS;

/** Plays a sound now, or `delay` seconds from now. Silent when muted. */
export function play(name: SoundName, delay = 0, last = false) {
	if (muted) return;
	SOUNDS[name](delay, last);
}
