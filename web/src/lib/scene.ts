// The draft scene: everything the preview shows and "Send to display" applies together.
import limits from "../generated/limits.json";
import { effectiveColors, type Settings, type SettingsPatch } from "./schema";
import { layoutText } from "./text";

export const SWATCHES: string[] = limits.preset_swatches;
export const SPEEDS = [0.5, 0.75, 1];

export interface Draft {
  reaction: string;
  nameA: string;
  nameB: string;
  colourA: string;
  colourB: string;
  messageOn: boolean;
  message: string;
  textColour: string;
  brightness: number; // percent of the firmware-approved cap
  speed: number;
  cycles: number;
  hold: boolean;
}

export function draftFromSettings(s: Settings, reaction = "idle"): Draft {
  const r = s.reactions[reaction];
  return {
    reaction,
    nameA: s.names.sheep_a,
    nameB: s.names.sheep_b,
    colourA: s.colors.sheep_a,
    colourB: s.colors.sheep_b,
    messageOn: s.text.enabled,
    message: s.text.message,
    textColour: s.text.color,
    brightness: s.brightness_percent,
    speed: r?.speed ?? 1,
    cycles: r?.cycles ?? 1,
    hold: false,
  };
}

/** The look part of the scene, as a settings patch (colours, names, brightness and the message). */
export function sceneLook(d: Draft): SettingsPatch {
  return {
    names: { sheep_a: d.nameA.trim() || "Sheep A", sheep_b: d.nameB.trim() || "Sheep B" },
    colors: { sheep_a: d.colourA, sheep_b: d.colourB },
    brightness_percent: d.brightness,
    text: { enabled: d.messageOn && d.message.trim() !== "", message: d.message.trim() || "HELLO WORLD", color: d.textColour, size: 0 },
  };
}

/** Why the message cannot be sent, or null. Only checked while a message is switched on. */
export function messageProblem(d: Draft): string | null {
  if (!d.messageOn || d.message.trim() === "") return null;
  const t = layoutText(d.message);
  return t.ok ? null : t.error;
}

/** The three sheep colours the preview and the display use for this draft. */
export function draftColours(saved: Settings, d: Draft): [string, string, string] {
  const eff = effectiveColors({ ...saved, colors: { ...saved.colors, sheep_a: d.colourA, sheep_b: d.colourB } });
  return [eff.sheep_a, eff.sheep_b, eff.effects];
}
