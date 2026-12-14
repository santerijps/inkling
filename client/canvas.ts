// Drawing surface: replays draw ops onto a fixed 800×600 canvas,
// and turns pointer or keyboard input into ops when it's your turn.
import {
	BRUSH_SIZES,
	CANVAS_H,
	CANVAS_W,
	type DrawOp,
	PALETTE,
	WHITE_INDEX,
	applyOpToList,
} from "../shared/protocol";

export class CanvasEngine {
	private ops: DrawOp[] = [];
	private strokes = new Map<
		string,
		{ c: number; s: number; x: number; y: number }
	>();
	private readonly ctx: CanvasRenderingContext2D;

	constructor(canvas: HTMLCanvasElement) {
		this.ctx = canvas.getContext("2d", { willReadFrequently: true })!;
		this.wipe();
	}

	get opCount() {
		return this.ops.length;
	}

	load(ops: DrawOp[]) {
		this.ops = [];
		this.wipe();
		for (const op of ops) this.apply(op);
	}

	apply(op: DrawOp) {
		if (op.t === "undo" || op.t === "clear") {
			this.ops = applyOpToList(this.ops, op);
			this.redraw();
			return;
		}
		this.ops = applyOpToList(this.ops, op);
		this.render(op);
	}

	private wipe() {
		this.strokes.clear();
		this.ctx.fillStyle = "#FFFFFF";
		this.ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);
	}

	private redraw() {
		this.wipe();
		for (const op of this.ops) this.render(op);
	}

	private render(op: DrawOp) {
		const ctx = this.ctx;
		if (op.t === "begin") {
			this.strokes.set(op.id, { c: op.c, s: op.s, x: op.x, y: op.y });
			ctx.fillStyle = PALETTE[op.c]!.hex;
			ctx.beginPath();
			ctx.arc(op.x, op.y, BRUSH_SIZES[op.s]!.px / 2, 0, Math.PI * 2);
			ctx.fill();
		} else if (op.t === "move") {
			const st = this.strokes.get(op.id);
			if (!st) return;
			ctx.strokeStyle = PALETTE[st.c]!.hex;
			ctx.lineWidth = BRUSH_SIZES[st.s]!.px;
			ctx.lineCap = "round";
			ctx.lineJoin = "round";
			ctx.beginPath();
			ctx.moveTo(st.x, st.y);
			for (let i = 0; i < op.pts.length; i += 2) {
				ctx.lineTo(op.pts[i]!, op.pts[i + 1]!);
			}
			ctx.stroke();
			st.x = op.pts[op.pts.length - 2]!;
			st.y = op.pts[op.pts.length - 1]!;
		} else if (op.t === "fill") {
			floodFill(ctx, op.x, op.y, PALETTE[op.c]!.hex);
		}
	}
}

function hexToRgb(hex: string): [number, number, number] {
	const n = parseInt(hex.slice(1), 16);
	return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** Scanline flood fill with a little tolerance for anti-aliased edges. */
function floodFill(
	ctx: CanvasRenderingContext2D,
	x0: number,
	y0: number,
	hex: string,
) {
	const w = CANVAS_W;
	const h = CANVAS_H;
	const x = Math.min(w - 1, Math.max(0, Math.round(x0)));
	const y = Math.min(h - 1, Math.max(0, Math.round(y0)));
	const img = ctx.getImageData(0, 0, w, h);
	const d = img.data;
	const [fr, fg, fb] = hexToRgb(hex);
	const start = (y * w + x) * 4;
	const sr = d[start]!;
	const sg = d[start + 1]!;
	const sb = d[start + 2]!;
	if (Math.abs(sr - fr) < 8 && Math.abs(sg - fg) < 8 && Math.abs(sb - fb) < 8)
		return;
	const TOL = 60;
	const seen = new Uint8Array(w * h);
	const matches = (i: number) => {
		const p = i * 4;
		return (
			Math.abs(d[p]! - sr) <= TOL &&
			Math.abs(d[p + 1]! - sg) <= TOL &&
			Math.abs(d[p + 2]! - sb) <= TOL
		);
	};
	const stack = [y * w + x];
	while (stack.length) {
		const i = stack.pop()!;
		if (seen[i]) continue;
		const row = Math.floor(i / w);
		let lx = i % w;
		let rx = lx;
		while (lx > 0 && !seen[row * w + lx - 1] && matches(row * w + lx - 1))
			lx--;
		while (
			rx < w - 1 &&
			!seen[row * w + rx + 1] &&
			matches(row * w + rx + 1)
		)
			rx++;
		for (let cx = lx; cx <= rx; cx++) {
			const j = row * w + cx;
			seen[j] = 1;
			const p = j * 4;
			d[p] = fr;
			d[p + 1] = fg;
			d[p + 2] = fb;
			d[p + 3] = 255;
			if (row > 0 && !seen[j - w] && matches(j - w)) stack.push(j - w);
			if (row < h - 1 && !seen[j + w] && matches(j + w))
				stack.push(j + w);
		}
	}
	ctx.putImageData(img, 0, 0);
}

export type Tool = "brush" | "fill" | "eraser";

export interface InputOptions {
	board: HTMLCanvasElement;
	cursorLayer: HTMLCanvasElement;
	getTool(): { tool: Tool; color: number; size: number };
	canDraw(): boolean;
	/** Apply locally right away. */
	local(op: DrawOp): void;
	/** Send to the server. */
	send(op: DrawOp): void;
	announce(text: string): void;
}

const KEY_STEP = 20;
const KEY_STEP_FINE = 5;

/** Pointer (mouse, touch, pen) and keyboard drawing. */
export class DrawInput {
	private strokeId: string | null = null;
	private pending: number[] = [];
	private flushQueued = false;
	private seq = 0;
	private readonly prefix = Math.random().toString(36).slice(2, 8);
	private cursor = { x: CANVAS_W / 2, y: CANVAS_H / 2 };
	private keyboardPenDown = false;
	private readonly cursorCtx: CanvasRenderingContext2D;

	constructor(private readonly o: InputOptions) {
		this.cursorCtx = o.cursorLayer.getContext("2d")!;
		const b = o.board;
		b.addEventListener("pointerdown", (e) => this.onDown(e));
		b.addEventListener("pointermove", (e) => this.onMove(e));
		b.addEventListener("pointerup", () => this.endStroke());
		b.addEventListener("pointercancel", () => this.endStroke());
		b.addEventListener("lostpointercapture", () => this.endStroke());
		b.addEventListener("keydown", (e) => this.onKey(e));
		b.addEventListener("focus", () => this.drawCursor());
		b.addEventListener("blur", () => {
			this.liftKeyboardPen(false);
			this.clearCursor();
		});
	}

	/** Call when the turn ends or tools change state. */
	reset() {
		this.endStroke();
		this.keyboardPenDown = false;
		this.clearCursor();
		if (document.activeElement === this.o.board) this.drawCursor();
	}

	private nextId() {
		return `${this.prefix}${(this.seq++).toString(36)}`;
	}

	private toCanvas(e: PointerEvent) {
		const r = this.o.board.getBoundingClientRect();
		return {
			x: Math.round(((e.clientX - r.left) / r.width) * CANVAS_W),
			y: Math.round(((e.clientY - r.top) / r.height) * CANVAS_H),
		};
	}

	private emit(op: DrawOp) {
		this.o.local(op);
		this.o.send(op);
	}

	private begin(x: number, y: number) {
		const { tool, color, size } = this.o.getTool();
		const id = this.nextId();
		if (tool === "fill") {
			this.emit({ t: "fill", id, c: color, x, y });
			return false;
		}
		this.strokeId = id;
		const c = tool === "eraser" ? WHITE_INDEX : color;
		this.emit({ t: "begin", id, c, s: size, x, y });
		return true;
	}

	private addPoints(pts: number[]) {
		if (!this.strokeId) return;
		this.o.local({ t: "move", id: this.strokeId, pts });
		this.pending.push(...pts);
		if (this.pending.length >= 500) this.flush();
		else if (!this.flushQueued) {
			this.flushQueued = true;
			setTimeout(() => this.flush(), 40);
		}
	}

	private flush() {
		this.flushQueued = false;
		if (!this.strokeId || this.pending.length === 0) return;
		this.o.send({ t: "move", id: this.strokeId, pts: this.pending });
		this.pending = [];
	}

	private endStroke() {
		this.flush();
		this.strokeId = null;
	}

	private onDown(e: PointerEvent) {
		if (!this.o.canDraw() || e.button > 0) return;
		e.preventDefault();
		const { x, y } = this.toCanvas(e);
		if (this.begin(x, y)) this.o.board.setPointerCapture(e.pointerId);
	}

	private onMove(e: PointerEvent) {
		if (!this.strokeId || !this.o.canDraw()) return;
		const events = e.getCoalescedEvents?.() ?? [e];
		const pts: number[] = [];
		for (const ev of events.length ? events : [e]) {
			const { x, y } = this.toCanvas(ev);
			pts.push(x, y);
		}
		this.addPoints(pts);
	}

	// ---------- keyboard drawing ----------

	private onKey(e: KeyboardEvent) {
		if (!this.o.canDraw()) return;
		const step = e.shiftKey ? KEY_STEP_FINE : KEY_STEP;
		let dx = 0;
		let dy = 0;
		switch (e.key) {
			case "ArrowLeft":
				dx = -step;
				break;
			case "ArrowRight":
				dx = step;
				break;
			case "ArrowUp":
				dy = -step;
				break;
			case "ArrowDown":
				dy = step;
				break;
			case " ":
			case "Enter": {
				e.preventDefault();
				if (this.o.getTool().tool === "fill") {
					this.begin(this.cursor.x, this.cursor.y);
					this.o.announce("Filled.");
				} else if (this.keyboardPenDown) {
					this.liftKeyboardPen(true);
				} else {
					this.keyboardPenDown = this.begin(
						this.cursor.x,
						this.cursor.y,
					);
					if (this.keyboardPenDown)
						this.o.announce("Pen down. Move with the arrow keys.");
				}
				this.drawCursor();
				return;
			}
			case "Escape":
				if (this.keyboardPenDown) {
					e.preventDefault();
					this.liftKeyboardPen(true);
					this.drawCursor();
				}
				return;
			default:
				return;
		}
		e.preventDefault();
		this.cursor.x = Math.min(CANVAS_W, Math.max(0, this.cursor.x + dx));
		this.cursor.y = Math.min(CANVAS_H, Math.max(0, this.cursor.y + dy));
		if (this.keyboardPenDown)
			this.addPoints([this.cursor.x, this.cursor.y]);
		this.drawCursor();
	}

	private liftKeyboardPen(announce: boolean) {
		if (!this.keyboardPenDown) return;
		this.keyboardPenDown = false;
		this.endStroke();
		if (announce) this.o.announce("Pen up.");
	}

	private clearCursor() {
		this.cursorCtx.clearRect(0, 0, CANVAS_W, CANVAS_H);
	}

	private drawCursor() {
		this.clearCursor();
		if (!this.o.canDraw() || document.activeElement !== this.o.board)
			return;
		if (!this.o.board.matches(":focus-visible")) return;
		const ctx = this.cursorCtx;
		const { x, y } = this.cursor;
		const r = Math.max(8, BRUSH_SIZES[this.o.getTool().size]!.px / 2 + 4);
		for (const [color, width] of [
			["#FFFFFF", 6],
			[this.keyboardPenDown ? "#E5383B" : "#2F5BEA", 3],
		] as const) {
			ctx.strokeStyle = color;
			ctx.lineWidth = width;
			ctx.beginPath();
			ctx.arc(x, y, r, 0, Math.PI * 2);
			ctx.moveTo(x - r - 8, y);
			ctx.lineTo(x - r + 2, y);
			ctx.moveTo(x + r - 2, y);
			ctx.lineTo(x + r + 8, y);
			ctx.moveTo(x, y - r - 8);
			ctx.lineTo(x, y - r + 2);
			ctx.moveTo(x, y + r - 2);
			ctx.lineTo(x, y + r + 8);
			ctx.stroke();
		}
	}
}
