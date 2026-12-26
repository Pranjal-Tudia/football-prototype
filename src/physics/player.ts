/**
 * Controllable player: momentum, acceleration, turning inertia, sprint and
 * unattached dribbling. No rendering code lives here.
 *
 * Dribbling pocket: the ball is never attached. Inside the control radius the
 * player matches the ball velocity with soft micro-touches so it sits in a
 * pocket ahead of the boots (0.55-0.85 m jog, 1.15-1.75 m sprint knock-on).
 * Firmer stride taps keep the ball in that band. When the player stops, soft
 * cushion touches damp the ball and hold it just ahead of the feet.
 */

import { BALL } from "./ball";
import type { PlayerId } from "../data/players";

export interface PlayerState {
  x: number;
  z: number;
  vx: number;
  vz: number;
  facing: number; // rotation around Y; forward = (sin(facing), cos(facing))
  strideTimer: number;
  stumbleTimer: number; // balance lost after a duel
  spinTimer: number; // Marseille Turn: forced spin time left
  spinRate: number;
  speedBoost: number; // burst multiplier (1 = none)
  speedBoostTimer: number;
  kickTimer: number; // time left in the kick swing animation
  kickDuration: number; // full duration of the current kick swing
  kickFoot: 0 | 1; // kicking foot: 0 = left, 1 = right
}

export interface PlayerInput {
  x: number;
  z: number;
  sprint: boolean;
  /** False while charging a shot, or during a skill move. */
  canControl: boolean;
  /** Extra speed multiplier (stamina, fake shot wind-up, ...). */
  speedScale?: number;
}

export interface BallLike {
  pos: { x: number; y: number; z: number };
  vel: { x: number; y: number; z: number };
}

/** A touch action for the ball: the horizontal velocity change it applies. */
export interface BallAction {
  kind: "tap" | "micro" | "cushion";
  dvx: number;
  dvz: number;
}

export interface PlayerParams {
  walkSpeed: number;
  sprintSpeed: number;
  walkAccel: number;
  sprintAccel: number;
  decel: number;
  turnRate: number;
  controlRadius: number;
  pocketJogMin: number;
  pocketJogMax: number;
  pocketSprintMin: number;
  pocketSprintMax: number;
  touchReach: number;
  touchLateral: number;
  strideMin: number;
  strideMax: number;
  strideLength: number;
  mass: number;
  physical: number;
  balance: number;
}

const MICRO_ACCEL = 52; // max ball acceleration from micro-touches (m/s^2)
const CUSHION_ACCEL = 42; // max ball deceleration while cushioning (m/s^2)
const POCKET_TAU = 0.07; // s, how quickly the ball closes on the pocket point
const CUSHION_TAU = 0.18; // s, same for the resting hold point
const CUSHION_POINT = 0.42; // m, hold point ahead of the boots when stopped

/** Build the physics parameters for a player ID. */
export function paramsForId(id: PlayerId): PlayerParams {
  const a = id.attributes;
  const walkSpeed = 6.2 + (a.pace - 70) * 0.03;
  const sprintSpeed = 8.7 + (a.pace - 70) * 0.035;
  const walkAccel = 18 + a.acceleration * 0.08;
  const turnRate = 9 + (190 - id.heightCm) * 0.045 + (a.balance - 70) * 0.05;
  const controlRadius = 1.2 + a.ballControl * 0.003;
  // Targets sit slightly below the visible band because the touch limits add a
  // small lag: the ball then rides inside 0.55-0.85 m (jog) and 1.15-1.75 m (sprint).
  const pocketJogMin = 0.44 - Math.max(0, a.ballControl - 75) * 0.0008;
  const pocketJogMax = 0.73 - Math.max(0, a.ballControl - 75) * 0.0022;
  const pocketSprintMin = clamp(1.05 + (id.strideLength - 2.0) * 0.25, 0.95, 1.3);
  const pocketSprintMax = clamp(
    1.25 + (id.strideLength - 1.9) * 0.35 + (a.pace - 70) * 0.008,
    pocketSprintMin + 0.1,
    1.6,
  );
  const strideMin = clamp(0.42 - id.strideLength * 0.07, 0.22, 0.34);

  return {
    walkSpeed,
    sprintSpeed,
    walkAccel,
    sprintAccel: walkAccel + 5,
    decel: 20,
    turnRate,
    controlRadius,
    pocketJogMin,
    pocketJogMax,
    pocketSprintMin,
    pocketSprintMax,
    touchReach: controlRadius + 0.15,
    touchLateral: 0.8,
    strideMin,
    strideMax: strideMin + 0.14,
    strideLength: id.strideLength,
    mass: id.weightKg,
    physical: a.physicalContact,
    balance: a.balance,
  };
}

export function createPlayer(): PlayerState {
  const player: PlayerState = {
    x: 0,
    z: 0,
    vx: 0,
    vz: 0,
    facing: -Math.PI / 2,
    strideTimer: 0,
    stumbleTimer: 0,
    spinTimer: 0,
    spinRate: 0,
    speedBoost: 1,
    speedBoostTimer: 0,
    kickTimer: 0,
    kickDuration: 0.24,
    kickFoot: 1,
  };
  resetPlayer(player);
  return player;
}

export function resetPlayer(player: PlayerState): void {
  player.x = 2.5;
  player.z = 0;
  player.vx = 0;
  player.vz = 0;
  player.facing = -Math.PI / 2; // face the ball and the left goal
  player.strideTimer = 0;
  player.stumbleTimer = 0;
  player.spinTimer = 0;
  player.spinRate = 0;
  player.speedBoost = 1;
  player.speedBoostTimer = 0;
  player.kickTimer = 0;
  player.kickDuration = 0.24;
  player.kickFoot = 1;
}

/** Start a visible kick swing (shot release or skill touch). */
export function triggerKick(player: PlayerState, foot: 0 | 1, duration = 0.34): void {
  player.kickFoot = foot;
  player.kickDuration = duration;
  player.kickTimer = Math.max(player.kickTimer, duration);
}

/**
 * Advance the player by one fixed step.
 * Returns a ball touch action if the player can control the ball this step.
 */
export function updatePlayer(
  player: PlayerState,
  input: PlayerInput,
  dt: number,
  ball: BallLike,
  params: PlayerParams,
): BallAction | null {
  // Limit the input vector to length 1 so diagonals are not faster.
  let ix = input.x;
  let iz = input.z;
  const inputLen = Math.hypot(ix, iz);
  if (inputLen > 1) {
    ix /= inputLen;
    iz /= inputLen;
  }
  const moving = inputLen > 0.08;

  if (player.stumbleTimer > 0) player.stumbleTimer = Math.max(0, player.stumbleTimer - dt);
  if (player.kickTimer > 0) player.kickTimer = Math.max(0, player.kickTimer - dt);
  const stumbling = player.stumbleTimer > 0;

  if (player.speedBoostTimer > 0) {
    player.speedBoostTimer -= dt;
    if (player.speedBoostTimer <= 0) {
      player.speedBoost = 1;
      player.speedBoostTimer = 0;
    }
  }

  const boost = player.speedBoostTimer > 0 ? player.speedBoost : 1;
  const scale = (input.speedScale ?? 1) * boost;
  const control = stumbling ? 0.3 : 1;

  // Momentum: velocity moves toward the wanted velocity at a limited rate.
  const maxSpeed = (input.sprint ? params.sprintSpeed : params.walkSpeed) * scale;
  const wantX = moving ? ix * maxSpeed * control : 0;
  const wantZ = moving ? iz * maxSpeed * control : 0;
  let dvx = wantX - player.vx;
  let dvz = wantZ - player.vz;
  const dvLen = Math.hypot(dvx, dvz);
  const accel = moving ? (input.sprint ? params.sprintAccel : params.walkAccel) * scale : params.decel;
  const maxDv = accel * dt;
  if (dvLen > maxDv) {
    const k = maxDv / dvLen;
    dvx *= k;
    dvz *= k;
  }
  player.vx += dvx;
  player.vz += dvz;

  player.x += player.vx * dt;
  player.z += player.vz * dt;
  clampToBounds(player);

  // Facing: the body turns toward travel at a limited rate (turning inertia).
  // A skill spin (Marseille Turn) or a stumble overrides the normal turn.
  const speed = Math.hypot(player.vx, player.vz);
  if (player.spinTimer > 0) {
    player.spinTimer = Math.max(0, player.spinTimer - dt);
    const f = player.facing + player.spinRate * dt;
    player.facing = Math.atan2(Math.sin(f), Math.cos(f));
  } else if (speed > 0.4) {
    const target = Math.atan2(player.vx, player.vz);
    const diff = Math.atan2(Math.sin(target - player.facing), Math.cos(target - player.facing));
    const maxTurn = params.turnRate * dt * (stumbling ? 0.25 : 1);
    player.facing += Math.max(-maxTurn, Math.min(maxTurn, diff));
  }

  // Dribbling pocket.
  player.strideTimer = Math.max(player.strideTimer - dt, -1);
  if (!input.canControl || ball.pos.y > 0.6) return null;

  const rx = ball.pos.x - player.x;
  const rz = ball.pos.z - player.z;
  const dist = Math.hypot(rx, rz);
  // Reach covers the whole sprint knock-on so the ball stays controllable through turns.
  const reach = Math.max(params.controlRadius, params.pocketSprintMax) + 0.7;
  if (dist > reach) return null;

  const fx = Math.sin(player.facing);
  const fz = Math.cos(player.facing);

  if (moving && speed > 0.35) {
    // Push direction blends the input direction with where the body faces.
    let px = ix * 0.85 + fx * 0.15;
    let pz = iz * 0.85 + fz * 0.15;
    const pl = Math.hypot(px, pz);
    if (pl < 1e-4) return null;
    px /= pl;
    pz /= pl;

    const sprintFrac = clamp(
      (speed - params.walkSpeed) / Math.max(0.1, params.sprintSpeed - params.walkSpeed),
      0,
      1,
    );
    const sprinting = input.sprint || sprintFrac > 0.08;
    const lead = sprinting
      ? lerp(params.pocketSprintMin, params.pocketSprintMax, sprintFrac)
      : lerp(params.pocketJogMin, params.pocketJogMax, clamp(speed / params.walkSpeed, 0, 1));

    const along = rx * px + rz * pz; // distance ahead along the push line
    const lateral = Math.abs(rx * -pz + rz * px);

    // Stride tap: a firmer knock-on that puts the ball back in the pocket band.
    if (
      player.strideTimer <= 0 &&
      !stumbling &&
      speed > 1.0 &&
      along > 0.1 &&
      along < params.touchReach &&
      lateral < params.touchLateral
    ) {
      const interval = clamp(0.9 / Math.max(speed, 1), params.strideMin, params.strideMax);
      const nextSpeed = Math.min(maxSpeed, speed + accel * interval);
      let pushSpeed = nextSpeed + (lead - along) / interval + 0.5 * BALL.rollDecel * interval;
      pushSpeed = clamp(pushSpeed, 0.5, params.sprintSpeed * scale + 3.5);
      player.strideTimer = interval;
      // Visible dribble touch: the striking foot swings forward.
      player.kickFoot = player.kickFoot === 0 ? 1 : 0;
      player.kickDuration = 0.24;
      player.kickTimer = 0.24;
      return limitedDv(
        px * pushSpeed - ball.vel.x,
        pz * pushSpeed - ball.vel.z,
        BALL.maxTouchDv,
        "tap",
      );
    }

    // Micro-touch velocity matching toward the pocket point ahead of the boots.
    const aheadX = player.x + px * lead;
    const aheadZ = player.z + pz * lead;
    const soft = along > 0.05 && lateral < params.touchLateral + 0.35 ? 1 : 0.4;
    const mdx = (player.vx + (aheadX - ball.pos.x) / POCKET_TAU - ball.vel.x) * soft;
    const mdz = (player.vz + (aheadZ - ball.pos.z) / POCKET_TAU - ball.vel.z) * soft;
    return limitedDv(mdx, mdz, MICRO_ACCEL * dt, "micro");
  }

  // Standing still: gently cushion the ball and hold it ahead of the boots.
  const holdX = player.x + fx * CUSHION_POINT;
  const holdZ = player.z + fz * CUSHION_POINT;
  const cdx = player.vx + (holdX - ball.pos.x) / CUSHION_TAU - ball.vel.x;
  const cdz = player.vz + (holdZ - ball.pos.z) / CUSHION_TAU - ball.vel.z;
  return limitedDv(cdx, cdz, CUSHION_ACCEL * dt, "cushion");
}

function limitedDv(dvx: number, dvz: number, maxDv: number, kind: BallAction["kind"]): BallAction {
  const mag = Math.hypot(dvx, dvz);
  if (mag > maxDv && mag > 1e-9) {
    const k = maxDv / mag;
    dvx *= k;
    dvz *= k;
  }
  return { kind, dvx, dvz };
}

function clampToBounds(player: PlayerState): void {
  const bx = 57.2;
  const bz = 37.2;
  if (player.x > bx) {
    player.x = bx;
    if (player.vx > 0) player.vx = 0;
  } else if (player.x < -bx) {
    player.x = -bx;
    if (player.vx < 0) player.vx = 0;
  }
  if (player.z > bz) {
    player.z = bz;
    if (player.vz > 0) player.vz = 0;
  } else if (player.z < -bz) {
    player.z = -bz;
    if (player.vz < 0) player.vz = 0;
  }
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}
