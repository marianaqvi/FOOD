// Versioned settings and command schema, with strict server-side validation.
// Shared by the API, the repository and the UI. Pure TypeScript: no Node or browser APIs.
// Limits come from shared/limits.json (copied by `npm run sync-assets`); the firmware keeps
// its own copy of the hard limits and tests assert they agree.
import limits from "../generated/limits.json";
import mallowAssets from "../generated/mallow.json";
import { AUTO_SIZE, TEXT_SIZES, layoutText, normaliseMessage } from "./text";

export const SCHEMA_VERSION = 1;
export const REACTION_IDS: readonly string[] = limits.reaction_ids;
export const EVENT_NAMES: readonly string[] = limits.event_names;
export const SPEED_MIN: number = limits.speed.min;
export const SPEED_MAX: number = limits.speed.max;
export const CYCLES_MIN: number = limits.cycles.min;
export const CYCLES_MAX: number = limits.cycles.max;
export const HOLD_MAX_SECONDS: number = limits.hold_max_seconds;
export const TTL = limits.command_ttl_seconds;
export const TIMING = limits.device_timing_seconds;
export const NAME_MAX = 24;
export const LABEL_MAX = 32;
export const PRESETS_MAX = 20;
export const ROTATION_MAX = 18;
export const ROTATION_INTERVAL = { min: 30, max: 3600 };

export const MAX_MALLOWS = 5; // engine capacity (firmware/world.py); settings.world.places (default 4) is the real limit
export const DEFAULT_PLACES = 4; // 3 regulars and 1 guest
export const GUEST_PLACES = 1; // places kept back from regulars
export type Role = "regular" | "guest";
/** The reserved text zone is 44 px wide (x 10..53): in the Mallow world a message must fit inside it. */
export const WORLD_TEXT_WIDTH = mallowAssets.text_exclusion.x_max - mallowAssets.text_exclusion.x_min + 1;
export const DEFAULT_ACCESSORY = "#E8D68F";
const MALLOW_ID = /^[a-z0-9-]{1,36}$/;

export type Hex = string; // "#RRGGBB", stored upper-case

export interface Colors {
  sheep_a: Hex;
  sheep_b: Hex;
  effects: Hex;
}
export interface ReactionSetting {
  enabled: boolean;
  label: string | null; // null = use the label from the asset file
  speed: number; // 0.5 .. 1
  cycles: number; // 1 .. 20
}
export interface Ambient {
  mode: "idle" | "rotation";
  rotation: string[]; // reaction ids, enabled ones only
  interval_s: number;
}
export interface Preset {
  id: string;
  name: string;
  colors: Colors;
}
export interface TextSettings {
  enabled: boolean;
  message: string; // stored upper-case; letters, numbers and . , ! ? - : ' + /
  color: Hex;
  size: number; // 0 = automatic (the default), 1 or 2
}
export interface MallowSetting {
  id: string; // chosen by the browser once ("Join the world" twice cannot add twice), 1-36 of a-z 0-9 -
  name: string;
  color: Hex;
  role?: Role; // absent means regular (every Mallow from before guests existed)
  joined_on?: string; // London date a guest arrived: guests leave at midnight
}
export interface WorldSettings {
  enabled: boolean; // false: the classic two sheep (kept as a fallback)
  seed: number; // the world's random seed (browser preview and board use the same one)
  accessory_color: Hex; // umbrellas, hearts, music notes, Zs
  backgrounds: boolean; // play the scheduled green and FOOD gradients on the display (staff can still play them by hand)
  places: number; // how many Mallows may live in the world (1-5)
  mallows: MallowSetting[]; // at most MAX_MALLOWS
}
export type MallowOp =
  | { op: "add"; id: string; name: string; color: Hex; role?: Role; joined_on?: string }
  | { op: "update"; id: string; name?: string; color?: Hex; role?: Role; joined_on?: string }
  | { op: "remove"; id: string };
export interface WorldPatch {
  enabled?: boolean;
  seed?: number;
  accessory_color?: Hex;
  backgrounds?: boolean;
  places?: number;
  mallows?: MallowSetting[]; // replace the whole roster (used by undo and by loading saved state)
  ops?: MallowOp[]; // add / edit / remove one Mallow; an edit never restarts a Mallow or repeats its arrival
}

export interface Settings {
  schema_version: number;
  revision: number;
  updated_at: string;
  names: { sheep_a: string; sheep_b: string };
  colors: Colors;
  effects_linked: boolean; // true: effects use Sheep A's colour
  brightness_percent: number; // 0..100 of the firmware-approved cap, NOT raw hardware output
  ambient: Ambient;
  reactions: Record<string, ReactionSetting>;
  events: Record<string, string | null>; // event name -> reaction id
  presets: Preset[];
  text: TextSettings; // small capitals drawn over the sheep, centred on the join of the two panels
  world: WorldSettings;
  blackout: boolean; // changed only through commands; survives reboot until explicit resume
}

/** Fields a staff PATCH may change. `blackout`, `revision` etc. are deliberately not here. */
export interface SettingsPatch {
  names?: Partial<Settings["names"]>;
  colors?: Partial<Colors>;
  effects_linked?: boolean;
  brightness_percent?: number;
  ambient?: Partial<Ambient>;
  reactions?: Record<string, Partial<ReactionSetting>>;
  events?: Record<string, string | null>;
  presets?: Preset[];
  text?: Partial<TextSettings>;
  world?: WorldPatch;
}

export type Result<T> = { ok: true; value: T } | { ok: false; errors: string[] };

const DEFAULT_EVENTS: Record<string, string | null> = {
  "person.arrived": "arrive",
  "weather.changed": "weather_cloud",
  birthday: "birthday",
  "gesture.wave": "wave",
  "schedule.sunset": "sunset",
};

export function defaultSettings(now = new Date(0).toISOString()): Settings {
  const reactions: Record<string, ReactionSetting> = {};
  for (const id of REACTION_IDS) reactions[id] = { enabled: true, label: null, speed: 1, cycles: 1 };
  const events: Record<string, string | null> = {};
  for (const e of EVENT_NAMES) events[e] = DEFAULT_EVENTS[e] ?? null;
  return {
    schema_version: SCHEMA_VERSION,
    revision: 1,
    updated_at: now,
    names: { sheep_a: "Sheep A", sheep_b: "Sheep B" },
    colors: { ...limits.default_colors },
    effects_linked: false,
    brightness_percent: 100,
    ambient: { mode: "idle", rotation: [], interval_s: 120 },
    reactions,
    events,
    presets: [],
    text: { enabled: false, message: "HELLO WORLD", color: limits.default_colors.sheep_a, size: AUTO_SIZE },
    world: { enabled: true, seed: 20261204, accessory_color: DEFAULT_ACCESSORY, backgrounds: true, places: DEFAULT_PLACES, mallows: [] },
    blackout: false,
  };
}

// ---- validation helpers ------------------------------------------------------------------

const HEX = /^#[0-9a-fA-F]{6}$/;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function unknownKeys(o: Record<string, unknown>, allowed: readonly string[], path: string, errors: string[]) {
  for (const k of Object.keys(o)) if (!allowed.includes(k)) errors.push(`${path}${k}: unknown field`);
}
function hex(v: unknown, path: string, errors: string[]): Hex | undefined {
  if (typeof v !== "string" || !HEX.test(v)) {
    errors.push(`${path}: must be #RRGGBB`);
    return undefined;
  }
  return v.toUpperCase();
}
function text(v: unknown, path: string, max: number, errors: string[]): string | undefined {
  if (typeof v !== "string") {
    errors.push(`${path}: must be a string`);
    return undefined;
  }
  const t = v.trim();
  // printable text only: no control characters, no markup brackets (labels are rendered by the UI)
  if (t.length < 1 || t.length > max || /[\u0000-\u001f\u007f<>]/.test(t)) {
    errors.push(`${path}: 1 to ${max} printable characters, no < or >`);
    return undefined;
  }
  return t;
}
function num(v: unknown, path: string, lo: number, hi: number, errors: string[], integer = false): number | undefined {
  if (typeof v !== "number" || !Number.isFinite(v) || v < lo || v > hi || (integer && !Number.isInteger(v))) {
    errors.push(`${path}: must be ${integer ? "an integer" : "a number"} from ${lo} to ${hi}`);
    return undefined;
  }
  return v;
}
function reactionId(v: unknown, path: string, errors: string[]): string | undefined {
  if (typeof v !== "string" || !REACTION_IDS.includes(v)) {
    errors.push(`${path}: unknown reaction id`);
    return undefined;
  }
  return v;
}

export function validateSettingsPatch(input: unknown): Result<SettingsPatch> {
  const errors: string[] = [];
  const out: SettingsPatch = {};
  if (!isObj(input)) return { ok: false, errors: ["patch must be an object"] };
  unknownKeys(input, ["names", "colors", "effects_linked", "brightness_percent", "ambient", "reactions", "events", "presets", "text", "world"], "", errors);

  if ("names" in input) {
    const n = input.names;
    if (!isObj(n)) errors.push("names: must be an object");
    else {
      unknownKeys(n, ["sheep_a", "sheep_b"], "names.", errors);
      out.names = {};
      for (const k of ["sheep_a", "sheep_b"] as const) if (k in n) {
        const t = text(n[k], `names.${k}`, NAME_MAX, errors);
        if (t !== undefined) out.names[k] = t;
      }
    }
  }
  if ("colors" in input) {
    const c = input.colors;
    if (!isObj(c)) errors.push("colors: must be an object");
    else {
      unknownKeys(c, ["sheep_a", "sheep_b", "effects"], "colors.", errors);
      out.colors = {};
      for (const k of ["sheep_a", "sheep_b", "effects"] as const) if (k in c) {
        const h = hex(c[k], `colors.${k}`, errors);
        if (h !== undefined) out.colors[k] = h;
      }
    }
  }
  if ("effects_linked" in input) {
    if (typeof input.effects_linked !== "boolean") errors.push("effects_linked: must be a boolean");
    else out.effects_linked = input.effects_linked;
  }
  if ("brightness_percent" in input) {
    const b = num(input.brightness_percent, "brightness_percent", 0, 100, errors, true);
    if (b !== undefined) out.brightness_percent = b;
  }
  if ("ambient" in input) {
    const a = input.ambient;
    if (!isObj(a)) errors.push("ambient: must be an object");
    else {
      unknownKeys(a, ["mode", "rotation", "interval_s"], "ambient.", errors);
      out.ambient = {};
      if ("mode" in a) {
        if (a.mode !== "idle" && a.mode !== "rotation") errors.push("ambient.mode: must be idle or rotation");
        else out.ambient.mode = a.mode;
      }
      if ("rotation" in a) {
        if (!Array.isArray(a.rotation) || a.rotation.length > ROTATION_MAX) errors.push(`ambient.rotation: array of at most ${ROTATION_MAX} reaction ids`);
        else {
          const ids = a.rotation.map((r, i) => reactionId(r, `ambient.rotation[${i}]`, errors));
          if (ids.every((i) => i !== undefined)) out.ambient.rotation = ids as string[];
        }
      }
      if ("interval_s" in a) {
        const n = num(a.interval_s, "ambient.interval_s", ROTATION_INTERVAL.min, ROTATION_INTERVAL.max, errors, true);
        if (n !== undefined) out.ambient.interval_s = n;
      }
    }
  }
  if ("reactions" in input) {
    const r = input.reactions;
    if (!isObj(r)) errors.push("reactions: must be an object");
    else {
      out.reactions = {};
      for (const [id, s] of Object.entries(r)) {
        if (!REACTION_IDS.includes(id)) {
          errors.push(`reactions.${id}: unknown reaction id`);
          continue;
        }
        if (!isObj(s)) {
          errors.push(`reactions.${id}: must be an object`);
          continue;
        }
        unknownKeys(s, ["enabled", "label", "speed", "cycles"], `reactions.${id}.`, errors);
        const o: Partial<ReactionSetting> = {};
        if ("enabled" in s) {
          if (typeof s.enabled !== "boolean") errors.push(`reactions.${id}.enabled: must be a boolean`);
          else o.enabled = s.enabled;
        }
        if ("label" in s) {
          if (s.label === null) o.label = null;
          else {
            const t = text(s.label, `reactions.${id}.label`, LABEL_MAX, errors);
            if (t !== undefined) o.label = t;
          }
        }
        if ("speed" in s) {
          const n = num(s.speed, `reactions.${id}.speed`, SPEED_MIN, SPEED_MAX, errors);
          if (n !== undefined) o.speed = n;
        }
        if ("cycles" in s) {
          const n = num(s.cycles, `reactions.${id}.cycles`, CYCLES_MIN, CYCLES_MAX, errors, true);
          if (n !== undefined) o.cycles = n;
        }
        out.reactions[id] = o;
      }
    }
  }
  if ("events" in input) {
    const e = input.events;
    if (!isObj(e)) errors.push("events: must be an object");
    else {
      out.events = {};
      for (const [name, v] of Object.entries(e)) {
        if (!EVENT_NAMES.includes(name)) {
          errors.push(`events.${name}: unknown event`);
          continue;
        }
        if (v === null) out.events[name] = null;
        else {
          const id = reactionId(v, `events.${name}`, errors);
          if (id !== undefined) out.events[name] = id;
        }
      }
    }
  }
  if ("presets" in input) {
    const p = input.presets;
    if (!Array.isArray(p) || p.length > PRESETS_MAX) errors.push(`presets: array of at most ${PRESETS_MAX}`);
    else {
      const list: Preset[] = [];
      const seen = new Set<string>();
      p.forEach((item, i) => {
        if (!isObj(item)) return void errors.push(`presets[${i}]: must be an object`);
        unknownKeys(item, ["id", "name", "colors"], `presets[${i}].`, errors);
        const id = typeof item.id === "string" && /^[a-z0-9-]{1,36}$/.test(item.id) ? item.id : undefined;
        if (!id) errors.push(`presets[${i}].id: 1 to 36 chars of a-z, 0-9, -`);
        else if (seen.has(id)) errors.push(`presets[${i}].id: duplicate`);
        else seen.add(id);
        const name = text(item.name, `presets[${i}].name`, NAME_MAX, errors);
        const c = item.colors;
        if (!isObj(c)) return void errors.push(`presets[${i}].colors: must be an object`);
        unknownKeys(c, ["sheep_a", "sheep_b", "effects"], `presets[${i}].colors.`, errors);
        const cs = ["sheep_a", "sheep_b", "effects"].map((k) => hex(c[k], `presets[${i}].colors.${k}`, errors));
        if (id && name && cs.every((x) => x !== undefined)) list.push({ id, name, colors: { sheep_a: cs[0]!, sheep_b: cs[1]!, effects: cs[2]! } });
      });
      out.presets = list;
    }
  }
  if ("text" in input) {
    const t = input.text;
    if (!isObj(t)) errors.push("text: must be an object");
    else {
      unknownKeys(t, ["enabled", "message", "color", "size", "position"], "text.", errors); // "position" is a retired field: accepted, ignored
      out.text = {};
      if ("enabled" in t) {
        if (typeof t.enabled !== "boolean") errors.push("text.enabled: must be a boolean");
        else out.text.enabled = t.enabled;
      }
      if ("message" in t) {
        const m = typeof t.message === "string" ? normaliseMessage(t.message) : ({ ok: false, error: "must be a string" } as const);
        if (!m.ok) errors.push(`text.message: ${m.error}`);
        else out.text.message = m.message;
      }
      if ("color" in t) {
        const h = hex(t.color, "text.color", errors);
        if (h !== undefined) out.text.color = h;
      }
      if ("size" in t) {
        if (typeof t.size !== "number" || (t.size !== AUTO_SIZE && !TEXT_SIZES.includes(t.size))) errors.push("text.size: must be 0 (automatic), 1 or 2");
        else out.text.size = t.size;
      }
    }
  }
  if ("world" in input) {
    const w = input.world;
    if (!isObj(w)) errors.push("world: must be an object");
    else {
      unknownKeys(w, ["enabled", "seed", "accessory_color", "backgrounds", "places", "mallows", "ops"], "world.", errors);
      const o: WorldPatch = {};
      if ("enabled" in w) {
        if (typeof w.enabled !== "boolean") errors.push("world.enabled: must be a boolean");
        else o.enabled = w.enabled;
      }
      if ("seed" in w) {
        const n = num(w.seed, "world.seed", 0, 4294967295, errors, true);
        if (n !== undefined) o.seed = n;
      }
      if ("places" in w) {
        const n = num(w.places, "world.places", 1, MAX_MALLOWS, errors, true);
        if (n !== undefined) o.places = n;
      }
      if ("backgrounds" in w) {
        if (typeof w.backgrounds !== "boolean") errors.push("world.backgrounds: must be a boolean");
        else o.backgrounds = w.backgrounds;
      }
      if ("accessory_color" in w) {
        const h = hex(w.accessory_color, "world.accessory_color", errors);
        if (h !== undefined) o.accessory_color = h;
      }
      const mallowFields = (m: Record<string, unknown>, where: string, needAll: boolean) => {
        const id = typeof m.id === "string" && MALLOW_ID.test(m.id) ? m.id : undefined;
        if (!id) errors.push(`${where}.id: 1 to 36 chars of a-z, 0-9, -`);
        let name: string | undefined;
        let color: Hex | undefined;
        if (needAll || "name" in m) name = text(m.name, `${where}.name`, NAME_MAX, errors);
        if (needAll || "color" in m) color = hex(m.color, `${where}.color`, errors);
        let role: Role | undefined;
        let joined_on: string | undefined;
        if ("role" in m && m.role !== undefined) {
          if (m.role !== "regular" && m.role !== "guest") errors.push(`${where}.role: regular or guest`);
          else role = m.role;
        }
        if ("joined_on" in m && m.joined_on !== undefined) {
          if (typeof m.joined_on !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(m.joined_on)) errors.push(`${where}.joined_on: YYYY-MM-DD`);
          else joined_on = m.joined_on;
        }
        return { id, name, color, role, joined_on };
      };
      if ("mallows" in w) {
        const list = w.mallows;
        if (!Array.isArray(list) || list.length > MAX_MALLOWS) errors.push(`world.mallows: array of at most ${MAX_MALLOWS}`);
        else {
          const out: MallowSetting[] = [];
          list.forEach((m, i) => {
            if (!isObj(m)) return void errors.push(`world.mallows[${i}]: must be an object`);
            unknownKeys(m, ["id", "name", "color", "role", "joined_on"], `world.mallows[${i}].`, errors);
            const f = mallowFields(m, `world.mallows[${i}]`, true);
            if (f.id && f.name && f.color) out.push({ id: f.id, name: f.name, color: f.color, ...(f.role ? { role: f.role } : {}), ...(f.joined_on ? { joined_on: f.joined_on } : {}) });
          });
          o.mallows = out;
        }
      }
      if ("ops" in w) {
        const list = w.ops;
        if (!Array.isArray(list) || list.length > 8) errors.push("world.ops: array of at most 8");
        else {
          const ops: MallowOp[] = [];
          list.forEach((m, i) => {
            const where = `world.ops[${i}]`;
            if (!isObj(m)) return void errors.push(`${where}: must be an object`);
            if (m.op === "add") {
              unknownKeys(m, ["op", "id", "name", "color", "role", "joined_on"], `${where}.`, errors);
              const f = mallowFields(m, where, true);
              if (f.id && f.name && f.color) ops.push({ op: "add", id: f.id, name: f.name, color: f.color, ...(f.role ? { role: f.role } : {}), ...(f.joined_on ? { joined_on: f.joined_on } : {}) });
            } else if (m.op === "update") {
              unknownKeys(m, ["op", "id", "name", "color", "role"], `${where}.`, errors);
              const f = mallowFields(m, where, false);
              if (!("name" in m) && !("color" in m) && !("role" in m)) errors.push(`${where}: nothing to change`);
              if (f.id && ("name" in m ? f.name : true) && ("color" in m ? f.color : true)) ops.push({ op: "update", id: f.id, ...("name" in m ? { name: f.name } : {}), ...("color" in m ? { color: f.color } : {}), ...(f.role ? { role: f.role } : {}), ...(f.joined_on ? { joined_on: f.joined_on } : {}) } as MallowOp);
            } else if (m.op === "remove") {
              unknownKeys(m, ["op", "id"], `${where}.`, errors);
              const id = typeof m.id === "string" && MALLOW_ID.test(m.id) ? m.id : undefined;
              if (!id) errors.push(`${where}.id: 1 to 36 chars of a-z, 0-9, -`);
              else ops.push({ op: "remove", id });
            } else errors.push(`${where}.op: add, update or remove`);
          });
          o.ops = ops;
        }
      }
      out.world = o;
    }
  }
  return errors.length ? { ok: false, errors } : { ok: true, value: out };
}

/** Apply a validated patch. Cross-field rules are enforced here, so the result is always valid. */
export function applyPatch(base: Settings, patch: SettingsPatch): Result<Settings> {
  const next: Settings = JSON.parse(JSON.stringify(base));
  if (patch.names) Object.assign(next.names, patch.names);
  if (patch.colors) Object.assign(next.colors, patch.colors);
  if (patch.effects_linked !== undefined) next.effects_linked = patch.effects_linked;
  if (patch.brightness_percent !== undefined) next.brightness_percent = patch.brightness_percent;
  if (patch.ambient) Object.assign(next.ambient, patch.ambient);
  if (patch.reactions) for (const [id, s] of Object.entries(patch.reactions)) Object.assign(next.reactions[id], s);
  if (patch.events) Object.assign(next.events, patch.events);
  if (patch.presets) next.presets = patch.presets;
  if (patch.text) Object.assign(next.text, patch.text);

  const errors: string[] = [];
  if (patch.world) {
    const w = patch.world;
    if (w.enabled !== undefined) next.world.enabled = w.enabled;
    if (w.seed !== undefined) next.world.seed = w.seed;
    if (w.accessory_color !== undefined) next.world.accessory_color = w.accessory_color;
    if (w.backgrounds !== undefined) next.world.backgrounds = w.backgrounds;
    if (w.places !== undefined) next.world.places = w.places;
    const regularsBefore = base.world.mallows.filter((m) => m.role !== "guest").length;
    if (w.mallows) next.world.mallows = w.mallows.map((m) => ({ ...m }));
    for (const op of w.ops ?? []) {
      const i = next.world.mallows.findIndex((m) => m.id === op.id);
      if (op.op === "add") {
        if (i >= 0) continue; // the same "Join the world" sent twice: nothing happens, nobody is added twice
        next.world.mallows.push({ id: op.id, name: op.name, color: op.color, ...(op.role ? { role: op.role } : {}), ...(op.joined_on ? { joined_on: op.joined_on } : {}) });
        next.world.enabled = true; // introducing a Mallow switches the world on
      } else if (i < 0) errors.push(`world.ops: no Mallow with id ${op.id}`);
      else if (op.op === "update") Object.assign(next.world.mallows[i], { ...(op.name !== undefined ? { name: op.name } : {}), ...(op.color !== undefined ? { color: op.color } : {}), ...(op.role !== undefined ? { role: op.role } : {}), ...(op.joined_on !== undefined ? { joined_on: op.joined_on } : {}) });
      else next.world.mallows.splice(i, 1);
    }
    if (next.world.mallows.length > next.world.places) errors.push(`world.mallows: the world holds at most ${next.world.places} Mallows`);
    const regulars = next.world.mallows.filter((m) => m.role !== "guest").length;
    const regularRoom = Math.max(1, next.world.places - GUEST_PLACES);
    if ((w.ops ?? []).some((o) => (o.op === "add" || o.op === "update") && o.role === "regular") && regulars > regularRoom && regulars > regularsBefore)
      errors.push(`world.mallows: only ${regularRoom} places are for regulars (one is kept for a guest)`);
    const ids = new Set<string>();
    const names = new Set<string>();
    for (const m of next.world.mallows) {
      if (ids.has(m.id)) errors.push(`world.mallows: duplicate id ${m.id}`);
      ids.add(m.id);
      const key = m.name.toLowerCase();
      if (names.has(key)) errors.push(`world.mallows: the name ${m.name} is already taken`);
      names.add(key);
    }
  }
  for (const [ev, id] of Object.entries(next.events)) {
    if (id && !next.reactions[id].enabled) errors.push(`events.${ev}: ${id} is disabled`);
  }
  for (const id of next.ambient.rotation) if (!next.reactions[id].enabled) errors.push(`ambient.rotation: ${id} is disabled`);
  if (next.ambient.mode === "rotation" && next.ambient.rotation.length === 0) errors.push("ambient.rotation: choose at least one reaction for rotation mode");
  if (!next.reactions.idle.enabled) errors.push("reactions.idle: idle cannot be disabled (it is the fallback)");
  const lt = layoutText(next.text.message, next.text.size, next.world.enabled ? WORLD_TEXT_WIDTH : 64);
  if (!lt.ok) errors.push(`text: ${lt.error}`); // the stored message must always be displayable on the 64 x 64 square
  return errors.length ? { ok: false, errors } : { ok: true, value: next };
}

// ---- commands ----------------------------------------------------------------------------

export const BACKDROP_ACTIONS = ["green", "food", "stop", "unlock"] as const;
export type BackdropAction = (typeof BACKDROP_ACTIONS)[number];
export const BACKDROP_MINUTES = { min: 1, max: 10, green: 2, food: 3 };

export type CommandRequest =
  | { type: "play"; reaction: string; speed?: number; cycles?: number; hold?: boolean; ttl_s?: number; request_id?: string }
  | { type: "event"; event: string; ttl_s?: number; request_id?: string }
  | { type: "idle"; ttl_s?: number; request_id?: string }
  | { type: "backdrop"; action: BackdropAction; minutes?: number; ttl_s?: number; request_id?: string }
  | { type: "blackout"; request_id?: string }
  | { type: "resume"; request_id?: string };

export function validateCommandRequest(input: unknown): Result<CommandRequest> {
  const errors: string[] = [];
  if (!isObj(input)) return { ok: false, errors: ["body must be an object"] };
  const type = input.type;
  const common = (allowed: string[]) => unknownKeys(input, ["type", "request_id", ...allowed], "", errors);
  let request_id: string | undefined;
  if ("request_id" in input) {
    if (typeof input.request_id !== "string" || !/^[A-Za-z0-9_-]{8,64}$/.test(input.request_id)) errors.push("request_id: 8 to 64 chars of A-Z a-z 0-9 _ -");
    else request_id = input.request_id;
  }
  let ttl_s: number | undefined;
  const ttl = () => {
    if ("ttl_s" in input) ttl_s = num(input.ttl_s, "ttl_s", TTL.min, TTL.max, errors, true);
  };
  let out: CommandRequest | undefined;
  if (type === "play") {
    common(["reaction", "speed", "cycles", "hold", "ttl_s"]);
    ttl();
    const reaction = reactionId(input.reaction, "reaction", errors);
    const o: { speed?: number; cycles?: number; hold?: boolean } = {};
    if ("speed" in input) o.speed = num(input.speed, "speed", SPEED_MIN, SPEED_MAX, errors);
    if ("cycles" in input) o.cycles = num(input.cycles, "cycles", CYCLES_MIN, CYCLES_MAX, errors, true);
    if ("hold" in input) {
      if (typeof input.hold !== "boolean") errors.push("hold: must be a boolean");
      else o.hold = input.hold;
    }
    if (reaction) out = { type, reaction, ...o, ttl_s, request_id };
  } else if (type === "event") {
    common(["event", "ttl_s"]);
    ttl();
    if (typeof input.event !== "string" || !EVENT_NAMES.includes(input.event)) errors.push("event: unknown event");
    else out = { type, event: input.event, ttl_s, request_id };
  } else if (type === "idle") {
    common(["ttl_s"]);
    ttl();
    out = { type, ttl_s, request_id };
  } else if (type === "backdrop") {
    common(["action", "minutes", "ttl_s"]);
    ttl();
    const action = (BACKDROP_ACTIONS as readonly unknown[]).includes(input.action) ? (input.action as BackdropAction) : undefined;
    if (!action) errors.push("action: green, food, stop or unlock");
    let minutes: number | undefined;
    if ("minutes" in input) minutes = num(input.minutes, "minutes", BACKDROP_MINUTES.min, BACKDROP_MINUTES.max, errors, true);
    if (action) out = { type, action, minutes, ttl_s, request_id };
  } else if (type === "blackout" || type === "resume") {
    common([]);
    out = { type, request_id };
  } else {
    errors.push("type: must be play, event, idle, backdrop, blackout or resume");
  }
  return errors.length || !out ? { ok: false, errors } : { ok: true, value: out };
}

// ---- scenes ------------------------------------------------------------------------------

/** A complete scene: the look (colours, brightness, message) plus what to play, applied atomically. */
export interface SceneRequest {
  expected_revision?: number;
  scene: SettingsPatch;
  play: Extract<CommandRequest, { type: "play" | "idle" }>;
  request_id?: string;
}
const SCENE_KEYS = ["names", "colors", "effects_linked", "brightness_percent", "text"];

export function validateSceneRequest(input: unknown): Result<SceneRequest> {
  const errors: string[] = [];
  if (!isObj(input)) return { ok: false, errors: ["body must be an object"] };
  unknownKeys(input, ["expected_revision", "scene", "play", "ttl_s", "request_id"], "", errors);
  let expected: number | undefined;
  if ("expected_revision" in input) expected = num(input.expected_revision, "expected_revision", 1, 1e9, errors, true);
  let patch: SettingsPatch = {};
  if (!("scene" in input)) errors.push("scene: required");
  else if (!isObj(input.scene)) errors.push("scene: must be an object");
  else {
    for (const k of Object.keys(input.scene)) if (!SCENE_KEYS.includes(k)) errors.push(`scene.${k}: not part of a scene`);
    const v = validateSettingsPatch(input.scene);
    if (!v.ok) errors.push(...v.errors.map((e) => `scene.${e}`));
    else patch = v.value;
  }
  let play: SceneRequest["play"] | undefined;
  if (!isObj(input.play)) errors.push("play: required");
  else {
    const type = input.play.type;
    if (type !== "play" && type !== "idle") errors.push("play.type: must be play or idle");
    else {
      const merged: Record<string, unknown> = { ...input.play };
      if (input.request_id !== undefined) merged.request_id = input.request_id;
      if (input.ttl_s !== undefined) merged.ttl_s = input.ttl_s;
      const c = validateCommandRequest(merged);
      if (!c.ok) errors.push(...c.errors.map((e) => `play.${e}`));
      else play = c.value as SceneRequest["play"];
    }
  }
  if (errors.length || !play) return { ok: false, errors };
  return { ok: true, value: { expected_revision: expected, scene: patch, play, request_id: play.request_id } };
}

// ---- device payloads ---------------------------------------------------------------------

export interface DeviceCommand {
  id: string;
  type: "play" | "idle" | "backdrop"; // backdrop: reaction is green, food, stop or unlock, cycles is the minutes to play
  reaction: string | null;
  speed: number;
  cycles: number;
  hold: boolean;
  expires_at: string;
  requires_revision: number | null; // the settings revision this command was sent with: play it only once applied
}
export interface DeviceConfig {
  game?: DeviceGame;
  vote?: DeviceVote;
  schema_version: number;
  revision: number;
  asset_version: string;
  colors: Colors;
  brightness_percent: number;
  ambient: Ambient;
  enabled_reactions: string[];
  /** size is 1 or 2; auto_size tells current firmware to pick the size itself. Older firmware ignores
   *  auto_size and expects size 1 or 2 plus a "position", so both are still sent (backward compatible). */
  text: { enabled: boolean; message: string; color: Hex; size: number; position: string; auto_size: boolean };
  /** The Mallow world. Absent for older servers; old firmware ignores it. raining comes from the weather feed. */
  world: { enabled: boolean; seed: number; accessory_color: Hex; raining: boolean; backgrounds: boolean; mallows: MallowSetting[] };
  command: DeviceCommand | null;
  blackout: boolean;
  poll_interval_s: number;
  heartbeat_interval_s: number;
  server_time: string;
}

export function effectiveColors(s: Settings): Colors {
  return { ...s.colors, effects: s.effects_linked ? s.colors.sheep_a : s.colors.effects };
}

export function buildDeviceConfig(s: Settings, command: DeviceCommand | null, assetVersion: string, nowIso: string, raining = false, game: DeviceGame | null = null, vote: DeviceVote | null = null): DeviceConfig {
  return {
    ...(game ? { game } : {}),
    ...(vote ? { vote } : {}),
    schema_version: SCHEMA_VERSION,
    revision: s.revision,
    asset_version: assetVersion,
    colors: effectiveColors(s),
    brightness_percent: s.brightness_percent,
    ambient: s.ambient,
    enabled_reactions: REACTION_IDS.filter((id) => s.reactions[id].enabled),
    text: { enabled: s.text.enabled, message: s.text.message, color: s.text.color, size: s.text.size === AUTO_SIZE ? 1 : s.text.size, position: "bottom", auto_size: s.text.size === AUTO_SIZE },
    world: { enabled: s.world.enabled, seed: s.world.seed, accessory_color: s.world.accessory_color, raining, backgrounds: s.world.backgrounds, mallows: s.world.mallows.map((m) => ({ id: m.id, name: m.name, color: m.color })) },
    command,
    blackout: s.blackout,
    poll_interval_s: TIMING.poll,
    heartbeat_interval_s: TIMING.heartbeat,
    server_time: nowIso,
  };
}

/** What the board reports about where everyone is, about every two seconds. Never trusted for anything but drawing the mirror. */
export interface WorldSnapshot {
  t: number; // the board's world clock in ms (also fixes where the rain falls)
  r: boolean; // raining
  bd: "green" | "food" | null; // backdrop on the panels
  a: { id: string; x: number; y: number; face: 1 | -1; st: number; clip: string; fi: number; ft: number }[];
}
const CLIP_NAMES: readonly string[] = Object.keys(mallowAssets.animations);
export function validateWorldSnapshot(input: unknown): Result<WorldSnapshot> {
  const errors: string[] = [];
  if (!isObj(input)) return { ok: false, errors: ["body must be an object"] };
  unknownKeys(input, ["t", "r", "bd", "a"], "", errors);
  const t = num(input.t, "t", 0, 4294967295, errors, true);
  if (typeof input.r !== "boolean") errors.push("r: must be a boolean");
  if (input.bd !== null && input.bd !== "green" && input.bd !== "food") errors.push("bd: green, food or null");
  const a: WorldSnapshot["a"] = [];
  if (!Array.isArray(input.a) || input.a.length > MAX_MALLOWS) errors.push(`a: array of at most ${MAX_MALLOWS}`);
  else
    input.a.forEach((row, i) => {
      if (!Array.isArray(row) || row.length !== 8) return void errors.push(`a[${i}]: eight values`);
      const [id, x, y, face, st, clip, fi, ft] = row;
      if (typeof id !== "string" || !MALLOW_ID.test(id)) errors.push(`a[${i}].id`);
      if (typeof x !== "number" || !Number.isInteger(x) || x < -20 || x > 84) errors.push(`a[${i}].x`);
      if (typeof y !== "number" || !Number.isInteger(y) || y < -20 || y > 84) errors.push(`a[${i}].y`);
      if (face !== 1 && face !== -1) errors.push(`a[${i}].face`);
      if (typeof st !== "number" || !Number.isInteger(st) || st < 0 || st > 8) errors.push(`a[${i}].state`);
      if (typeof clip !== "string" || !CLIP_NAMES.includes(clip)) errors.push(`a[${i}].clip`);
      if (typeof fi !== "number" || !Number.isInteger(fi) || fi < 0 || fi > 63) errors.push(`a[${i}].frame`);
      if (typeof ft !== "number" || !Number.isInteger(ft) || ft < 0 || ft > 5000) errors.push(`a[${i}].ms`);
      if (!errors.length) a.push({ id: id as string, x: x as number, y: y as number, face: face as 1 | -1, st: st as number, clip: clip as string, fi: fi as number, ft: ft as number });
    });
  return errors.length ? { ok: false, errors } : { ok: true, value: { t: t as number, r: input.r as boolean, bd: input.bd as WorldSnapshot["bd"], a } };
}

export interface Heartbeat {
  games?: boolean; // this firmware can run matches
  game?: { id: string; phase: string; score: [number, number]; winner: number; why: string | null } | null;
  fw_version: string;
  asset_version: string;
  config_revision: number;
  last_command_id: string | null;
  reaction: string | null;
  state: "idle" | "playing" | "blackout" | "fallback" | "booting";
  blackout: boolean;
  brightness_permille: number;
  effective_cap_permille: number;
  uptime_s: number;
  free_ram?: number;
  rssi?: number;
  simulated?: boolean;
  mode?: "world" | "classic";
  mallows?: number;
  time_synced?: boolean;
  takeover?: "green" | "food" | null;
  backgrounds?: "on" | "off" | "locked" | "fault"; // whether full-panel gradients can play (locked = the board restarted while one was on)
  backdrop?: "green" | "food" | null; // what is actually on the panels
}

const GAME_PHASES: readonly string[] = ["count", "play", "point", "paused", "over", "done"];
/** What the board is told about a match: who plays which side, their colour and the secret for their arrows. */
export interface DeviceVote {
  id: string;
  q: string;
  l: string;
  r: string;
  m: { i: string; c: string; s: number }[]; // s: -1 not voted, 0 left, 1 right
}
export interface DeviceGame {
  id: string;
  kind: "tennis" | "bounce";
  mode: "solo" | "versus";
  p: { c: string; k: string; n: string }[];
}

export function validateHeartbeat(input: unknown): Result<Heartbeat> {
  const errors: string[] = [];
  if (!isObj(input)) return { ok: false, errors: ["body must be an object"] };
  unknownKeys(
    input,
    ["fw_version", "asset_version", "config_revision", "last_command_id", "reaction", "state", "blackout", "brightness_permille", "effective_cap_permille", "uptime_s", "free_ram", "rssi", "simulated", "mode", "mallows", "time_synced", "takeover", "backgrounds", "backdrop", "games", "game"],
    "",
    errors,
  );
  const str = (k: string, max: number) => {
    const v = input[k];
    if (typeof v !== "string" || v.length < 1 || v.length > max || /[\u0000-\u001f<>]/.test(v)) {
      errors.push(`${k}: 1 to ${max} printable characters`);
      return "";
    }
    return v;
  };
  const fw_version = str("fw_version", 32);
  const asset_version = str("asset_version", 32);
  const config_revision = num(input.config_revision, "config_revision", 0, 1e9, errors, true) ?? 0;
  let last_command_id: string | null = null;
  if (input.last_command_id !== null && input.last_command_id !== undefined) {
    if (typeof input.last_command_id !== "string" || !/^[0-9a-f-]{36}$/.test(input.last_command_id)) errors.push("last_command_id: must be a uuid or null");
    else last_command_id = input.last_command_id;
  }
  let reaction: string | null = null;
  if (input.reaction !== null && input.reaction !== undefined) {
    const r = reactionId(input.reaction, "reaction", errors);
    if (r) reaction = r;
  }
  const states = ["idle", "playing", "blackout", "fallback", "booting"];
  if (typeof input.state !== "string" || !states.includes(input.state)) errors.push("state: unknown");
  if (typeof input.blackout !== "boolean") errors.push("blackout: must be a boolean");
  const brightness_permille = num(input.brightness_permille, "brightness_permille", 0, 1000, errors, true) ?? 0;
  const effective_cap_permille = num(input.effective_cap_permille, "effective_cap_permille", 0, 1000, errors, true) ?? 0;
  const uptime_s = num(input.uptime_s, "uptime_s", 0, 1e9, errors, true) ?? 0;
  const out: Heartbeat = {
    fw_version,
    asset_version,
    config_revision,
    last_command_id,
    reaction,
    state: input.state as Heartbeat["state"],
    blackout: input.blackout as boolean,
    brightness_permille,
    effective_cap_permille,
    uptime_s,
  };
  if ("free_ram" in input) out.free_ram = num(input.free_ram, "free_ram", 0, 1e9, errors, true);
  if ("rssi" in input) out.rssi = num(input.rssi, "rssi", -150, 0, errors, true);
  if ("mode" in input) {
    if (input.mode !== "world" && input.mode !== "classic") errors.push("mode: world or classic");
    else out.mode = input.mode;
  }
  if ("mallows" in input) out.mallows = num(input.mallows, "mallows", 0, MAX_MALLOWS, errors, true);
  if ("time_synced" in input) {
    if (typeof input.time_synced !== "boolean") errors.push("time_synced: must be a boolean");
    else out.time_synced = input.time_synced;
  }
  if ("takeover" in input) {
    if (input.takeover !== null && input.takeover !== "green" && input.takeover !== "food") errors.push("takeover: green, food or null");
    else out.takeover = input.takeover as "green" | "food" | null;
  }
  if ("backgrounds" in input) {
    if (input.backgrounds !== "on" && input.backgrounds !== "off" && input.backgrounds !== "locked" && input.backgrounds !== "fault") errors.push("backgrounds: on, off, locked or fault");
    else out.backgrounds = input.backgrounds;
  }
  if ("backdrop" in input) {
    if (input.backdrop !== null && input.backdrop !== "green" && input.backdrop !== "food") errors.push("backdrop: green, food or null");
    else out.backdrop = input.backdrop as "green" | "food" | null;
  }
  if ("games" in input) {
    if (typeof input.games !== "boolean") errors.push("games: must be a boolean");
    else out.games = input.games;
  }
  if ("game" in input) {
    const g = input.game;
    if (g === null) out.game = null;
    else if (!isObj(g) || typeof g.id !== "string" || !/^[0-9a-f]{8}$/.test(g.id) || typeof g.phase !== "string" || !GAME_PHASES.includes(g.phase)) errors.push("game: unknown shape");
    else if (!Array.isArray(g.score) || g.score.length !== 2 || !g.score.every((n) => Number.isInteger(n) && (n as number) >= 0 && (n as number) <= 999)) errors.push("game.score: two numbers");
    else if (g.winner !== -1 && g.winner !== 0 && g.winner !== 1) errors.push("game.winner: -1, 0 or 1");
    else if (g.why !== null && (typeof g.why !== "string" || !/^[a-z]{1,12}$/.test(g.why))) errors.push("game.why: a short word or null");
    else out.game = { id: g.id, phase: g.phase, score: [g.score[0] as number, g.score[1] as number], winner: g.winner, why: g.why };
  }
  if ("simulated" in input) {
    if (typeof input.simulated !== "boolean") errors.push("simulated: must be a boolean");
    else out.simulated = input.simulated;
  }
  return errors.length ? { ok: false, errors } : { ok: true, value: out };
}
