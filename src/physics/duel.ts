/**
 * AI training defender and shoulder-to-shoulder duels. No rendering code here.
 * The defender tracks the play, stays goal-side of the player and presses.
 * Duels use mass, speed, approach angle, Physical Contact and Balance.
 * Outcomes: shield (player keeps the ball), stumble (loose ball), clean
 * dispossession (defender knocks the ball away).
 */

import { PITCH, type BallState } from "./ball";
import { paramsForId, type PlayerParams, type PlayerState } from "./player";
import type { PlayerId } from "../data/players";

export interface DefenderState {
  x: number;
  z: number;
  vx: number;
  vz: number;
  facing: number;
  cooldown: number; // time until the next challenge
}

export type DuelOutcomeType = "none" | "shield" | "stumble" | "dispossessed";

export interface DuelOutcome {
  type: DuelOutcomeType;
  /** Dispossessed: new ball velocity (vx, vz). Stumble: small velocity change added to the ball. */
  vx: number;
  vz: number;
}

const CONTACT_RANGE = 1.0; // m, close enough to challenge
const BODY_RANGE = 0.72; // m, bodies start to overlap
const BOUND_X = 57.2;
const BOUND_Z = 37.2;

export function createDefender(): DefenderState {
  const d: DefenderState = { x: 0, z: 0, vx: 0, vz: 0, facing: Math.PI / 2, cooldown: 0 };
  resetDefender(d);
  return d;
}

export function resetDefender(d: DefenderState): void {
  d.x = -7;
  d.z = 0;
  d.vx = 0;
  d.vz = 0;
  d.facing = Math.PI / 2; // face the player and the ball
  d.cooldown = 0.6;
}

/** Advance the defender and resolve contact and challenges with the player. */
export function updateDefender(
  d: DefenderState,
  player: PlayerState,
  ball: BallState,
  id: PlayerId,
  playerParams: PlayerParams,
  dt: number,
  speedScale: number,
): DuelOutcome {
  const none: DuelOutcome = { type: "none", vx: 0, vz: 0 };
  const dp = paramsForId(id);
  d.cooldown = Math.max(0, d.cooldown - dt);

  // --- Press: stay goal-side of the player when the player has the ball ---
  const playerBallDist = Math.hypot(ball.pos.x - player.x, ball.pos.z - player.z);
  const playerHasBall = playerBallDist < 2.2 && ball.pos.y < 1.1;

  // The defender protects the -X goal (the one the player attacks first).
  const goalX = -PITCH.halfLength - ball.pos.x;
  const goalZ = -ball.pos.z;
  const goalLen = Math.hypot(goalX, goalZ) || 1;

  let tx: number;
  let tz: number;
  if (playerHasBall) {
    tx = player.x + (goalX / goalLen) * 0.95;
    tz = player.z + (goalZ / goalLen) * 0.95;
  } else {
    tx = ball.pos.x + (goalX / goalLen) * 0.4;
    tz = ball.pos.z + (goalZ / goalLen) * 0.4;
  }

  const toTx = tx - d.x;
  const toTz = tz - d.z;
  const tDist = Math.hypot(toTx, toTz);

  // Slow down near the target so the defender does not run past the ball.
  const arrive = Math.min(1, tDist / 1.6);
  const baseSpeed = (playerHasBall ? dp.sprintSpeed : dp.walkSpeed) * speedScale;
  const wantSpeed = baseSpeed * arrive;
  let wantVx = 0;
  let wantVz = 0;
  if (tDist > 1e-3) {
    wantVx = (toTx / tDist) * wantSpeed;
    wantVz = (toTz / tDist) * wantSpeed;
  }
  const accel = (playerHasBall ? dp.sprintAccel : dp.walkAccel) * dt;
  let dvx = wantVx - d.vx;
  let dvz = wantVz - d.vz;
  const dvLen = Math.hypot(dvx, dvz);
  if (dvLen > accel && dvLen > 1e-9) {
    dvx *= accel / dvLen;
    dvz *= accel / dvLen;
  }
  d.vx += dvx;
  d.vz += dvz;
  d.x += d.vx * dt;
  d.z += d.vz * dt;
  d.x = clamp(d.x, -BOUND_X, BOUND_X);
  d.z = clamp(d.z, -BOUND_Z, BOUND_Z);

  // Face the player when marking, otherwise face the direction of travel.
  const lookX = player.x - d.x;
  const lookZ = player.z - d.z;
  const lookDist = Math.hypot(lookX, lookZ);
  let targetFacing = d.facing;
  if (playerHasBall && lookDist > 0.2) targetFacing = Math.atan2(lookX, lookZ);
  else if (Math.hypot(d.vx, d.vz) > 0.4) targetFacing = Math.atan2(d.vx, d.vz);
  const diff = Math.atan2(Math.sin(targetFacing - d.facing), Math.cos(targetFacing - d.facing));
  const maxTurn = dp.turnRate * dt;
  d.facing += clamp(diff, -maxTurn, maxTurn);

  // --- Contact geometry ---
  let dxp = player.x - d.x;
  let dzp = player.z - d.z;
  let dist = Math.hypot(dxp, dzp);
  if (dist < 1e-3) {
    dxp = 1;
    dzp = 0;
    dist = 0.001;
  }
  const nx = dxp / dist;
  const nz = dzp / dist;

  // Physical overlap: push both apart according to mass.
  if (dist < BODY_RANGE) {
    const pShare = dp.mass / (dp.mass + playerParams.mass);
    const push = BODY_RANGE - dist;
    player.x += nx * push * pShare;
    player.z += nz * push * pShare;
    d.x -= nx * push * (1 - pShare);
    d.z -= nz * push * (1 - pShare);
    dist = BODY_RANGE;
  }

  // Shoulder-to-shoulder momentum exchange.
  const closing = Math.max(0, d.vx * nx + d.vz * nz - (player.vx * nx + player.vz * nz));
  if (dist < CONTACT_RANGE && closing > 0.3) {
    const resistance = 0.3 + playerParams.physical * 0.003 + playerParams.balance * 0.004;
    const pShare = dp.mass / (dp.mass + playerParams.mass);
    const impulse = closing * (1 - resistance) * pShare * 0.9;
    player.vx += nx * impulse;
    player.vz += nz * impulse;
    d.vx -= nx * impulse * 0.6;
    d.vz -= nz * impulse * 0.6;
  }

  // --- Challenge ---
  if (!playerHasBall || dist > CONTACT_RANGE || d.cooldown > 0 || player.stumbleTimer > 0.2) {
    return none;
  }

  const defenderClosing = Math.max(0, d.vx * nx + d.vz * nz);
  const pSpeed = Math.hypot(player.vx, player.vz);
  const playerAtDefender = pSpeed > 0.5 ? (player.vx * nx + player.vz * nz) / pSpeed : 0;

  // Shielding: the ball is on the far side of the player from the defender.
  const pbx = ball.pos.x - player.x;
  const pbz = ball.pos.z - player.z;
  const pbl = Math.hypot(pbx, pbz) || 1;
  const shieldDot = (pbx * nx + pbz * nz) / pbl;
  const facingAway = -(Math.sin(player.facing) * nx + Math.cos(player.facing) * nz);
  const shield = clamp(shieldDot * 0.6 + facingAway * 0.6, -1, 1);

  const rnd = (): number => Math.random() - 0.5;
  const attackScore =
    playerParams.balance * 0.5 +
    playerParams.physical * 0.35 +
    pSpeed * 5 +
    shield * 8 +
    rnd() * 16;
  const defendScore =
    dp.physical * 0.55 +
    dp.balance * 0.3 +
    defenderClosing * 8 +
    (playerAtDefender > 0.35 ? 5 : 0) +
    (shieldDot < 0 ? 3 : 0) +
    rnd() * 16;
  const score = attackScore - defendScore;

  if (score > 10) {
    // Shield: the player rides the challenge and keeps the ball.
    d.vx -= nx * 2.5;
    d.vz -= nz * 2.5;
    d.cooldown = 0.55;
    player.stumbleTimer = Math.max(player.stumbleTimer, 0.08);
    return { type: "shield", vx: 0, vz: 0 };
  }

  if (score < -6) {
    // Clean dispossession: the defender knocks the ball away from the player.
    const outAngle = Math.random() * Math.PI * 2;
    const mixX = (pbx / pbl) * 0.55 + (goalX / goalLen) * 0.3 + Math.cos(outAngle) * 0.15;
    const mixZ = (pbz / pbl) * 0.55 + (goalZ / goalLen) * 0.3 + Math.sin(outAngle) * 0.15;
    const ml = Math.hypot(mixX, mixZ) || 1;
    const clearSpeed = 5.5 + defenderClosing * 0.45 + rnd() * 1.5;
    d.cooldown = 0.9;
    player.stumbleTimer = 0.65 * (1.15 - playerParams.balance / 300);
    return { type: "dispossessed", vx: (mixX / ml) * clearSpeed, vz: (mixZ / ml) * clearSpeed };
  }

  // Stumble: shoulder contact knocks the player off balance and the ball runs loose.
  d.cooldown = 0.6;
  player.stumbleTimer = 0.45 * (1.15 - playerParams.balance / 300);
  const ang = Math.random() * Math.PI * 2;
  const mag = 1.2 + Math.random() * 1.4;
  return {
    type: "stumble",
    vx: Math.cos(ang) * mag - ball.vel.x * 0.25,
    vz: Math.sin(ang) * mag - ball.vel.z * 0.25,
  };
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}
