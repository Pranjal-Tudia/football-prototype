/**
 * Stamina and skill moves. No rendering code lives here.
 * Stamina drains on sprint and skill moves. When tired, burst speed drops
 * slightly and dribble touches become less accurate.
 */

import type { BallState } from "./ball";
import type { PlayerState } from "./player";
import type { PlayerId } from "../data/players";

export const STAMINA = {
  sprintDrain: 0.085, // per second, before stamina attribute scaling
  skillDrain: 0.16, // per second while a skill move is active
  regen: 0.06, // per second when neither sprinting nor using a skill
  tiredAt: 0.35, // below this value burst speed starts to drop
  minSpeedFactor: 0.8,
} as const;

export interface StaminaState {
  value: number; // 0..max
}

function maxStamina(id: PlayerId): number {
  return 0.86 + id.attributes.stamina / 700;
}

export function createStamina(id: PlayerId): StaminaState {
  return { value: maxStamina(id) };
}

export function resetStamina(st: StaminaState, id: PlayerId): void {
  st.value = maxStamina(id);
}

export function updateStamina(
  st: StaminaState,
  dt: number,
  sprinting: boolean,
  skillActive: boolean,
  id: PlayerId,
): void {
  const scale = 1.35 - id.attributes.stamina / 100;
  if (sprinting) st.value -= STAMINA.sprintDrain * scale * dt;
  if (skillActive) st.value -= STAMINA.skillDrain * scale * dt;
  if (!sprinting && !skillActive) st.value += STAMINA.regen * dt;
  st.value = clamp(st.value, 0, maxStamina(id));
}

/** Burst speed and acceleration multiplier: 1 when fresh, down to 0.8 when empty. */
export function staminaSpeedFactor(st: StaminaState): number {
  const t = clamp(st.value / STAMINA.tiredAt, 0, 1);
  return STAMINA.minSpeedFactor + (1 - STAMINA.minSpeedFactor) * t;
}

/** 0 when fresh, up to 1 when empty. Scales dribble touch error. */
export function staminaTouchError(st: StaminaState): number {
  return clamp(1 - st.value / 0.4, 0, 1);
}

// ---------------------------------------------------------------------------
// Skill moves
// ---------------------------------------------------------------------------

export type SkillMoveName = "doubleTouch" | "marseilleTurn" | "fakeShot";

export const SKILL_LABEL: Record<SkillMoveName, string> = {
  doubleTouch: "Double Touch",
  marseilleTurn: "Marseille Turn",
  fakeShot: "Fake Shot",
};

export interface SkillAction {
  dvx: number;
  dvz: number;
}

export interface SkillState {
  active: SkillMoveName | null;
  t: number;
  duration: number;
  cooldown: number;
  dirX: number;
  dirZ: number;
  spinSign: number;
  step: number;
}

export function createSkillState(): SkillState {
  return {
    active: null,
    t: 0,
    duration: 0,
    cooldown: 0,
    dirX: 0,
    dirZ: 1,
    spinSign: 1,
    step: 0,
  };
}

export function interruptSkill(skill: SkillState): void {
  if (skill.active !== null) {
    skill.active = null;
    skill.cooldown = Math.max(skill.cooldown, 0.2);
  }
}

/** Standing still = Fake Shot, holding Q / E while moving = Marseille Turn, else Double Touch. */
export function pickSkillMove(moving: boolean, curveHeld: boolean): SkillMoveName {
  if (!moving) return "fakeShot";
  if (curveHeld) return "marseilleTurn";
  return "doubleTouch";
}

export function skillCost(id: PlayerId): number {
  return 0.07 * (1.4 - id.attributes.stamina / 100);
}

export function canStartSkill(skill: SkillState, stamina: StaminaState): boolean {
  return skill.active === null && skill.cooldown <= 0 && stamina.value >= 0.1;
}

export function startSkill(
  skill: SkillState,
  player: PlayerState,
  name: SkillMoveName,
  stamina: StaminaState,
  moveX: number,
  moveZ: number,
  id: PlayerId,
): void {
  stamina.value = Math.max(0, stamina.value - skillCost(id));
  skill.active = name;
  skill.t = 0;
  skill.step = 0;
  skill.duration = name === "doubleTouch" ? 0.5 : name === "marseilleTurn" ? 0.62 : 0.42;

  const inputLen = Math.hypot(moveX, moveZ);
  if (inputLen > 0.2) {
    skill.dirX = moveX / inputLen;
    skill.dirZ = moveZ / inputLen;
  } else {
    skill.dirX = Math.sin(player.facing);
    skill.dirZ = Math.cos(player.facing);
  }

  if (name === "marseilleTurn") {
    // Spin around the ball. The steering side picks the spin direction.
    const fx = Math.sin(player.facing);
    const fz = Math.cos(player.facing);
    const side = skill.dirX * fz - skill.dirZ * fx;
    skill.spinSign = side < 0 ? -1 : 1;
    player.spinRate = ((Math.PI * 2) / skill.duration) * skill.spinSign;
    player.spinTimer = skill.duration;
    player.speedBoost = 1.05;
    player.speedBoostTimer = skill.duration + 0.1;
  }
}

/** Speed multiplier from the active skill (bursts are added in updateSkill). */
export function skillSpeedScale(skill: SkillState): number {
  if (skill.active === "marseilleTurn") return 0.72;
  if (skill.active === "fakeShot") return skill.t < 0.18 ? 0.4 : 1;
  return 1;
}

/** Advance the active skill. Returns the ball touches it applies this step. */
export function updateSkill(
  skill: SkillState,
  player: PlayerState,
  ball: BallState,
  dt: number,
): SkillAction[] {
  skill.cooldown = Math.max(0, skill.cooldown - dt);
  const actions: SkillAction[] = [];
  if (skill.active === null) return actions;

  skill.t += dt;
  const fx = Math.sin(player.facing);
  const fz = Math.cos(player.facing);
  const rightX = -fz;
  const rightZ = fx;
  const pSpeed = Math.hypot(player.vx, player.vz);

  if (skill.active === "doubleTouch") {
    if (skill.step === 0 && skill.t >= 0.07) {
      // First touch: push the ball to the right-front.
      let dx = fx * 0.85 + rightX * 0.5;
      let dz = fz * 0.85 + rightZ * 0.5;
      const l = Math.hypot(dx, dz);
      actions.push(touchTo(ball, dx / l, dz / l, pSpeed * 0.8 + 1.0, 8));
      skill.step = 1;
    } else if (skill.step === 1 && skill.t >= 0.27) {
      // Second touch: cut it back to the left-front and burst away.
      let dx = fx * 0.9 - rightX * 0.45;
      let dz = fz * 0.9 - rightZ * 0.45;
      const l = Math.hypot(dx, dz);
      actions.push(touchTo(ball, dx / l, dz / l, pSpeed + 2.0, 10));
      player.speedBoost = 1.08;
      player.speedBoostTimer = 0.5;
      skill.step = 2;
    }
  } else if (skill.active === "marseilleTurn") {
    if (skill.step === 0 && skill.t >= 0.2) {
      // Knock the ball around the defender while the body spins.
      const a = skill.spinSign * 1.15;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      let dx = fx * ca + rightX * sa;
      let dz = fz * ca + rightZ * sa;
      const l = Math.hypot(dx, dz);
      actions.push(touchTo(ball, dx / l, dz / l, pSpeed * 0.15 + 1.4, 9));
      skill.step = 1;
    }
  } else {
    // Fake shot: stop the ball, then burst forward.
    if (skill.step === 0 && skill.t >= 0.02) {
      let dvx = -ball.vel.x * 0.9;
      let dvz = -ball.vel.z * 0.9;
      const mag = Math.hypot(dvx, dvz);
      if (mag > 9) {
        dvx *= 9 / mag;
        dvz *= 9 / mag;
      }
      actions.push({ dvx, dvz });
      skill.step = 1;
    } else if (skill.step === 1 && skill.t >= 0.22) {
      actions.push(touchTo(ball, fx, fz, 5.2, 9));
      player.speedBoost = 1.18;
      player.speedBoostTimer = 0.5;
      skill.step = 2;
    }
  }

  if (skill.t >= skill.duration) {
    skill.active = null;
    skill.cooldown = 0.28;
  }
  return actions;
}

function touchTo(
  ball: BallState,
  dirX: number,
  dirZ: number,
  speed: number,
  maxDv: number,
): SkillAction {
  let dvx = dirX * speed - ball.vel.x;
  let dvz = dirZ * speed - ball.vel.z;
  const mag = Math.hypot(dvx, dvz);
  if (mag > maxDv && mag > 1e-9) {
    dvx *= maxDv / mag;
    dvz *= maxDv / mag;
  }
  return { dvx, dvz };
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}
