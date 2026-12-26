/**
 * Player ID data (Phase 2).
 * Plain data only: no rendering code and no physics code lives here.
 * All attributes are integers in the 40..99 range.
 */

export type PreferredFoot = "Left" | "Right";
export type HairStyle = "short" | "buzz" | "curly";

export interface PlayerAttributes {
  pace: number;
  acceleration: number;
  shotPower: number;
  finishing: number;
  curl: number;
  ballControl: number;
  balance: number;
  physicalContact: number;
  stamina: number;
  weakFootAccuracy: number;
}

export interface PlayerId {
  id: string;
  name: string;
  archetype: string;
  heightCm: number;
  weightKg: number;
  /** Normalised centre of gravity (0 = very low, 1 = very high). Lower is more stable. */
  centerOfGravity: number;
  /** Length of one full stride pair in metres. Longer = bigger knock-ons. */
  strideLength: number;
  preferredFoot: PreferredFoot;
  /** Weak foot usage, 1 (rarely) .. 4 (often). */
  weakFootUsage: number;
  /** Weak foot accuracy, 1 (poor) .. 4 (very good). */
  weakFootAcc: number;
  attributes: PlayerAttributes;
  playstyle: string;
  skillTraits: string[];
  /** Kit colour as a hex number, used by the renderer. */
  kitColor: number;
  /** Appearance for the articulated player rig. */
  skinColor: number;
  hairColor: number;
  hairStyle: HairStyle;
}

/** Archetype 1: tall, long stride, explosive shot power, knuckleball bias, strong contact. */
export const POWER_STRIKER: PlayerId = {
  id: "power-striker",
  name: "Viktor Krol",
  archetype: "Power Striker",
  heightCm: 190,
  weightKg: 88,
  centerOfGravity: 0.58,
  strideLength: 2.45,
  preferredFoot: "Right",
  weakFootUsage: 2,
  weakFootAcc: 2,
  attributes: {
    pace: 82,
    acceleration: 78,
    shotPower: 94,
    finishing: 88,
    curl: 68,
    ballControl: 76,
    balance: 74,
    physicalContact: 92,
    stamina: 84,
    weakFootAccuracy: 62,
  },
  playstyle: "Target Man · Power",
  skillTraits: ["Knuckleball", "Long Range Drive", "Aerial Threat"],
  kitColor: 0xe63946,
  skinColor: 0xf0c29a,
  hairColor: 0x3b2416,
  hairStyle: "short",
};

/** Archetype 2: compact, micro-touch control, ultra-tight turns, high balance, strong left-foot curl. */
export const LOW_COG_MAGICIAN: PlayerId = {
  id: "low-cog-magician",
  name: "Milo Varga",
  archetype: "Low-CoG Magician",
  heightCm: 166,
  weightKg: 63,
  centerOfGravity: 0.42,
  strideLength: 1.95,
  preferredFoot: "Left",
  weakFootUsage: 3,
  weakFootAcc: 3,
  attributes: {
    pace: 84,
    acceleration: 90,
    shotPower: 74,
    finishing: 80,
    curl: 93,
    ballControl: 95,
    balance: 94,
    physicalContact: 58,
    stamina: 80,
    weakFootAccuracy: 74,
  },
  playstyle: "Deep-Lying Playmaker · Magician",
  skillTraits: ["Finesse Shot", "Double Touch", "Marseille Turn", "Tight Possession"],
  kitColor: 0x8b5cf6,
  skinColor: 0xc98e63,
  hairColor: 0x15110f,
  hairStyle: "curly",
};

/** The two switchable star archetypes (keys 1 and 2). */
export const PLAYER_IDS: readonly PlayerId[] = [POWER_STRIKER, LOW_COG_MAGICIAN];

/** AI training defender profile. */
export const DEFENDER_ID: PlayerId = {
  id: "training-defender",
  name: "Training Defender",
  archetype: "Training Defender",
  heightCm: 184,
  weightKg: 80,
  centerOfGravity: 0.54,
  strideLength: 2.3,
  preferredFoot: "Right",
  weakFootUsage: 2,
  weakFootAcc: 2,
  attributes: {
    pace: 76,
    acceleration: 74,
    shotPower: 60,
    finishing: 55,
    curl: 55,
    ballControl: 68,
    balance: 76,
    physicalContact: 84,
    stamina: 82,
    weakFootAccuracy: 58,
  },
  playstyle: "Pressing Defender",
  skillTraits: ["Shoulder Charge"],
  kitColor: 0x2b6cd4,
  skinColor: 0x8d5a3b,
  hairColor: 0x101010,
  hairStyle: "buzz",
};
