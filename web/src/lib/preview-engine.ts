// Drives the browser preview with the SAME rules as the display: the reaction plays its cycles (or holds)
// and then idles, the message makes the sheep move out of the way through the shared LayoutController, and
// the text appears only once there is room. Pure logic with an injected clock so it is unit-tested.
import { LayoutController, textBox, type Off } from "./habitat";
import type { Envelopes } from "./envelopes";
import type { Library, Masks, TextOverlay } from "./sprites";
import { layoutText } from "./text";

export interface PreviewScene {
  reaction: string;
  speed: number; // 0.5 .. 1
  cycles: number; // 1 .. 20
  hold: boolean;
  message: string | null; // null: no message
  messageColour: string;
}
export interface PreviewFrame {
  masks: Masks;
  offA: Off;
  offB: Off;
  extraS: Off;
  text: TextOverlay | null;
  reaction: string;
  state: string;
  textError: string | null;
}

export class PreviewEngine {
  readonly ctl = new LayoutController("stacked");
  private cur = "idle";
  private frame = 0;
  private acc = 0;
  private cycle = 0;
  private last: number | null = null;
  private scene: PreviewScene;
  private pts: [number, number][] = [];
  private textColour = "#F0F5F1";
  private error: string | null = null;
  private lastMessage: string | null = null;

  constructor(private lib: Library, private env: Envelopes, scene: PreviewScene, now = 0) {
    this.scene = { ...scene, message: null };
    this.cur = scene.reaction;
    this.setScene(scene, now, true);
  }

  private retarget(now: number) {
    const box = this.pts.length ? textBox(this.pts, 64) : null;
    this.ctl.setScene(now, box, this.env.a, this.env.b, this.env.shared[this.cur] ?? null);
  }

  /** Apply the draft scene. A changed reaction (or `restart`) starts it from its first frame. */
  setScene(next: PreviewScene, now: number, restart = false) {
    const reactionChanged = next.reaction !== this.scene.reaction;
    const prevMessage = this.lastMessage;
    this.scene = next;
    this.textColour = next.messageColour;
    if (reactionChanged || restart) this.replay(now);
    if (next.message !== prevMessage) {
      this.lastMessage = next.message;
      this.error = null;
      this.pts = [];
      if (next.message !== null && next.message.trim() !== "") {
        const t = layoutText(next.message);
        if (t.ok) this.pts = t.pixels;
        else this.error = t.error;
      }
      this.retarget(now);
    }
  }

  replay(now: number) {
    this.cur = this.scene.reaction;
    this.frame = 0;
    this.acc = 0;
    this.cycle = 0;
    this.last = now;
    this.retarget(now);
  }

  private advance(now: number) {
    if (this.last === null) this.last = now;
    let dt = now - this.last;
    this.last = now;
    if (dt < 0 || dt > 1000) dt = 0; // a hidden tab must not fast-forward the animation
    const speed = this.cur === "idle" ? 1 : this.scene.speed;
    this.acc += dt * speed;
    for (;;) {
      const frames = this.lib.byId[this.cur].frames;
      const dur = frames[this.frame].durationMs;
      if (this.acc < dur) break;
      this.acc -= dur;
      this.frame++;
      if (this.frame >= frames.length) {
        this.frame = 0;
        this.cycle++;
        if (this.cur !== "idle" && !this.scene.hold && this.cycle >= this.scene.cycles) {
          this.cur = "idle"; // a reaction plays its cycles and then returns to idle, like the display
          this.cycle = 0;
          this.retarget(now);
        }
      }
    }
  }

  step(now: number): PreviewFrame {
    this.advance(now);
    const o = this.ctl.step(now);
    const f = this.lib.byId[this.cur].frames[this.frame];
    const text: TextOverlay | null =
      o.textVisible && this.pts.length ? { pixels: this.pts, colour: this.textColour, box: textBox(this.pts, 64) } : null;
    return { masks: f.masks, offA: o.a, offB: o.b, extraS: o.s, text, reaction: this.cur, state: this.ctl.state, textError: this.error };
  }
}
