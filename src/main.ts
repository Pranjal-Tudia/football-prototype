/**
 * Entry point: fixed 60 Hz physics loop, render loop and HUD.
 * Physics lives in src/physics, data in src/data, rendering in src/render,
 * input in src/input.
 */

import "./style.css";
import { applyBallDv, createBall, kickBall, resetBall, stepBall } from "./physics/ball";
import {
  createPlayer,
  paramsForId,
  resetPlayer,
  triggerKick,
  updatePlayer,
  type BallAction,
  type PlayerParams,
} from "./physics/player";
import { createDefender, resetDefender, updateDefender } from "./physics/duel";
import {
  SKILL_LABEL,
  canStartSkill,
  createSkillState,
  createStamina,
  interruptSkill,
  pickSkillMove,
  resetStamina,
  skillSpeedScale,
  startSkill,
  staminaSpeedFactor,
  staminaTouchError,
  updateSkill,
  updateStamina,
} from "./physics/skills";
import { DEFENDER_ID, PLAYER_IDS, type PlayerId } from "./data/players";
import { createWorld } from "./render/scene";
import { BroadcastCamera } from "./render/camera";
import { Controls } from "./input/controls";
import { TouchControls } from "./input/touchControls";

// ---------------------------------------------------------------------------
// Tuning
// ---------------------------------------------------------------------------

const FIXED_DT = 1 / 60;
const MAX_STEPS_PER_FRAME = 5;

const CHARGE_TIME = 1.1; // seconds of holding Space for full power
const STUNNING_WINDUP = 1.75; // stunning shots take 75% longer to wind up
const MIN_SHOT_SPEED = 15; // m/s at a light tap
const MAX_SHOT_SPEED = 31; // m/s at full power
const MAX_CURVE_SPIN = 36; // side spin in rad/s at full curve (before the curl attribute)
const SHOOT_REACH = 2.8; // metres from the player to the ball
const GOAL_PAUSE = 2.4; // seconds before the players and ball reset after a goal

// ---------------------------------------------------------------------------
// Setup
// ---------------------------------------------------------------------------

const canvas = document.getElementById("game") as HTMLCanvasElement;
const world = createWorld(canvas);
const camera = new BroadcastCamera(window.innerWidth / window.innerHeight);
const touch = new TouchControls();
const controls = new Controls(window, touch);

const ball = createBall();
const player = createPlayer();
const defender = createDefender();
const skill = createSkillState();
resetBall(ball);
resetPlayer(player);
resetDefender(defender);

// HUD elements
const elSpeed = document.getElementById("speed") as HTMLElement;
const elGoals = document.getElementById("goals") as HTMLElement;
const elPlayer = document.getElementById("player") as HTMLElement;
const elPower = document.getElementById("power") as HTMLElement;
const elPowerLabel = document.getElementById("power-label") as HTMLElement;
const elPowerFill = document.getElementById("power-fill") as HTMLElement;
const elCurve = document.getElementById("curve") as HTMLElement;
const elStaminaFill = document.getElementById("stamina-fill") as HTMLElement;
const elBanner = document.getElementById("banner") as HTMLElement;
const elToast = document.getElementById("toast") as HTMLElement;

// ---------------------------------------------------------------------------
// Game state
// ---------------------------------------------------------------------------

interface ShotRequest {
  power: number;
  curve: number;
  finesse: boolean;
  stunning: boolean;
}

let charge = 0; // 0..1 shot power while Space is held
let charging = false;
let pendingShot: ShotRequest | null = null; // buffered shot release (150 ms)
let goals = 0;
let goalSide: 0 | 1 | -1 = 0; // goal being celebrated (0 = no celebration)
let goalTimer = 0;
let toastTimer = 0;
let dustTimer = 0; // sprint turf spray interval
let cutCooldown = 0; // sudden-cut dust cooldown

let activeIndex = 0;
let activeId: PlayerId = PLAYER_IDS[0];
let params: PlayerParams = paramsForId(activeId);
let stamina = createStamina(activeId);
const defenderId = DEFENDER_ID;
const defenderStamina = createStamina(defenderId);
world.setPlayerId(activeId);
showPlayerName();

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function showPlayerName(): void {
  elPlayer.textContent = `${activeIndex + 1} · ${activeId.archetype}`;
}

function resetPositions(): void {
  resetBall(ball);
  resetPlayer(player);
  resetDefender(defender);
  resetStamina(stamina, activeId);
  resetStamina(defenderStamina, defenderId);
  skill.active = null;
  skill.cooldown = 0;
  skill.t = 0;
  skill.step = 0;
  charge = 0;
  charging = false;
  pendingShot = null;
  dustTimer = 0;
  cutCooldown = 0;
  controls.consumeShootBuffer();
  controls.consumeSkillBuffer();
}

function switchPlayer(index: number): void {
  if (index === activeIndex) return;
  activeIndex = index;
  activeId = PLAYER_IDS[index];
  params = paramsForId(activeId);
  stamina = createStamina(activeId);
  skill.active = null;
  skill.cooldown = 0;
  charging = false;
  charge = 0;
  pendingShot = null;
  controls.consumeShootBuffer();
  player.spinTimer = 0;
  world.setPlayerId(activeId);
  showPlayerName();
  showToast(`${activeId.name} · ${activeId.archetype}`);
}

/** Apply a dribble touch. Tired players make slightly less accurate taps. */
function applyAction(action: BallAction, error: number): void {
  let dvx = action.dvx;
  let dvz = action.dvz;
  if (action.kind === "tap" && error > 0.01) {
    const ang = (Math.random() - 0.5) * 0.3 * error;
    const c = Math.cos(ang);
    const s = Math.sin(ang);
    const k = 1 + (Math.random() - 0.5) * 0.16 * error;
    const rx = (dvx * c - dvz * s) * k;
    const rz = (dvx * s + dvz * c) * k;
    dvx = rx;
    dvz = rz;
  }
  applyBallDv(ball, dvx, dvz);
}

/**
 * Try to strike the ball. Returns false when the ball is out of reach so the
 * buffered shot can wait for up to 150 ms.
 */
function tryShoot(req: ShotRequest, aimX: number, aimZ: number): boolean {
  const dist = Math.hypot(ball.pos.x - player.x, ball.pos.z - player.z);
  if (dist > SHOOT_REACH || ball.pos.y > 1.3) return false;

  // Aim where the player is steering, or where the body faces when standing still.
  let ax: number;
  let az: number;
  const aimLen = Math.hypot(aimX, aimZ);
  if (aimLen > 0.2) {
    ax = aimX / aimLen;
    az = aimZ / aimLen;
  } else {
    ax = Math.sin(player.facing);
    az = Math.cos(player.facing);
  }

  const attrs = activeId.attributes;
  let speed = MIN_SHOT_SPEED + (MAX_SHOT_SPEED - MIN_SHOT_SPEED) * req.power;
  speed *= 0.94 + Math.max(0, attrs.shotPower - 70) * 0.006;
  speed *= 0.86 + 0.14 * stamina.value;
  let loftDeg = 7 + 8 * req.power;
  let spinY = -req.curve * MAX_CURVE_SPIN * (0.7 + (attrs.curl / 99) * 0.3);
  let topspin = 0;

  if (req.stunning) {
    // Stunning shot: longer wind-up (handled by the charge rate), higher velocity and dip.
    speed *= 1.17;
    loftDeg = 6 + 5 * req.power;
    spinY *= 0.45;
    const knuckle = activeId.skillTraits.includes("Knuckleball") ? 0.4 : 1;
    topspin = (22 + 12 * req.power) * knuckle;
  } else if (req.finesse) {
    // Finesse shot: tighter placement, more curl, slightly less speed.
    speed *= 0.9;
    loftDeg += 4;
    const finesseTrait = activeId.skillTraits.includes("Finesse Shot") ? 1.05 : 1;
    spinY *= 1.15 * finesseTrait;
  }

  const loft = (loftDeg * Math.PI) / 180;
  const ground = speed * Math.cos(loft);
  kickBall(ball, ax * ground, speed * Math.sin(loft), az * ground, spinY, topspin);

  // Visible kicking swing, turf spray and camera punch on the strike.
  const foot: 0 | 1 = activeId.preferredFoot === "Left" ? 0 : 1;
  triggerKick(player, foot, 0.34 + 0.08 * req.power);
  world.spawnDust("shot", ball.pos.x, ball.pos.z, ax, az, req.power);
  camera.punch(req.power);
  return true;
}

function showToast(text: string): void {
  elToast.textContent = text;
  elToast.classList.add("show");
  toastTimer = 1.4;
}

// ---------------------------------------------------------------------------
// Simulation (fixed 60 Hz step)
// ---------------------------------------------------------------------------

function stepSim(dt: number): void {
  const input = controls.poll(dt);

  if (input.playerSwitch !== null) switchPlayer(input.playerSwitch);

  if (input.resetPressed) {
    goalSide = 0;
    goalTimer = 0;
    elBanner.classList.remove("show");
    resetPositions();
  }

  if (goalSide !== 0) {
    // Goal celebration: the players wait, the ball settles in the net.
    goalTimer -= dt;
    if (goalTimer <= 0) {
      goalSide = 0;
      elBanner.classList.remove("show");
      resetPositions();
    }
  } else {
    const moving = Math.hypot(input.moveX, input.moveZ) > 0.08;

    // Super Cancel: drop the shot charge and hand manual control back at once.
    if (input.superCancel && charging) {
      charging = false;
      charge = 0;
      pendingShot = null;
      controls.consumeShootBuffer();
    }

    // Skill moves: a buffered press starts one when the player is free.
    if (input.skillBuffered && !charging && canStartSkill(skill, stamina)) {
      const name = pickSkillMove(moving, input.curveHeld);
      startSkill(skill, player, name, stamina, input.moveX, input.moveZ, activeId);
      controls.consumeSkillBuffer();
      showToast(SKILL_LABEL[name]);
    }

    // Stamina drains on sprint and skills.
    updateStamina(stamina, dt, input.sprint && moving, skill.active !== null, activeId);
    const skillActions = updateSkill(skill, player, ball, dt);

    // Player movement and unattached dribbling.
    const speedScale = staminaSpeedFactor(stamina) * skillSpeedScale(skill);
    const prevVx = player.vx;
    const prevVz = player.vz;
    const action = updatePlayer(
      player,
      {
        x: input.moveX,
        z: input.moveZ,
        sprint: input.sprint,
        canControl: !charging && skill.active === null,
        speedScale,
      },
      dt,
      ball,
      params,
    );
    if (action) applyAction(action, staminaTouchError(stamina));
    for (const a of skillActions) applyBallDv(ball, a.dvx, a.dvz);
    if (skillActions.length > 0) {
      triggerKick(player, activeId.preferredFoot === "Left" ? 0 : 1, 0.26);
    }

    // Turf dust: sprint strides and sudden cuts.
    const spd = Math.hypot(player.vx, player.vz);
    const prevSpd = Math.hypot(prevVx, prevVz);
    dustTimer -= dt;
    cutCooldown -= dt;
    if (input.sprint && spd > 5.5) {
      if (dustTimer <= 0) {
        dustTimer = 0.07;
        const bx = player.x - Math.sin(player.facing) * 0.3;
        const bz = player.z - Math.cos(player.facing) * 0.3;
        world.spawnDust("sprint", bx, bz, -player.vx / spd, -player.vz / spd, spd / 8.5);
      }
    }
    if (prevSpd > 3.0 && spd > 3.5 && cutCooldown <= 0) {
      const dot = (prevVx * player.vx + prevVz * player.vz) / (prevSpd * spd);
      if (dot < 0.45) {
        cutCooldown = 0.26;
        world.spawnDust("cut", player.x, player.z, -player.vx / spd, -player.vz / spd, 0.7);
      }
    }

    // Shooting: hold to charge, release to kick.
    if (skill.active === null && !input.superCancel) {
      if (input.shootDown) {
        charging = true;
        const windup = input.stunning ? STUNNING_WINDUP : 1;
        charge = Math.min(1, charge + dt / (CHARGE_TIME * windup));
      } else if (input.shootReleased && charging) {
        pendingShot = {
          power: charge,
          curve: input.curve,
          finesse: input.finesse,
          stunning: input.stunning,
        };
        charging = false;
        charge = 0;
      }
    } else if (charging) {
      charging = false;
      charge = 0;
    }

    // Buffered shot: retry for up to 150 ms while the ball is out of reach.
    if (pendingShot) {
      if (!input.shootBuffered) {
        showToast("Move closer to the ball to shoot");
        pendingShot = null;
      } else if (tryShoot(pendingShot, input.moveX, input.moveZ)) {
        pendingShot = null;
        controls.consumeShootBuffer();
      }
    }

    // AI training defender and duels.
    const defRunning = Math.hypot(defender.vx, defender.vz) > 6.2;
    updateStamina(defenderStamina, dt, defRunning, false, defenderId);
    const duel = updateDefender(
      defender,
      player,
      ball,
      defenderId,
      params,
      dt,
      staminaSpeedFactor(defenderStamina),
    );
    if (duel.type === "dispossessed") {
      interruptSkill(skill);
      ball.vel.x = duel.vx;
      ball.vel.y = 0.9;
      ball.vel.z = duel.vz;
      ball.spin.x = 0;
      ball.spin.y = 0;
      ball.spin.z = 0;
      charging = false;
      charge = 0;
      pendingShot = null;
      showToast("Tackled! The ball is loose");
    } else if (duel.type === "stumble") {
      interruptSkill(skill);
      applyBallDv(ball, duel.vx, duel.vz);
      showToast("Stumbled!");
    } else if (duel.type === "shield") {
      showToast("Shielded!");
    }
  }

  // Ball physics: always runs, so the ball settles in the net during a celebration.
  const events = stepBall(ball, dt);
  for (const hit of events.netHits) world.triggerNet(hit.side, hit.point, hit.speed);

  if (events.goal !== null && goalSide === 0) {
    goals += 1;
    goalSide = events.goal;
    goalTimer = GOAL_PAUSE;
    charge = 0;
    charging = false;
    pendingShot = null;
    elBanner.textContent = "GOAL!";
    elBanner.classList.add("show");
  }
}

// ---------------------------------------------------------------------------
// Render loop
// ---------------------------------------------------------------------------

function updateHud(frameDt: number): void {
  const kmh = Math.round(Math.hypot(player.vx, player.vz) * 3.6);
  elSpeed.textContent = `${kmh} km/h`;
  elGoals.textContent = `Goals: ${goals}`;
  elStaminaFill.style.width = `${Math.round(stamina.value * 100)}%`;
  elStaminaFill.classList.toggle("low", stamina.value < 0.25);

  // Power bar, shot type and curve readout.
  if (charging) {
    elPower.classList.add("show");
    elPowerFill.style.width = `${Math.round(charge * 100)}%`;
    elPowerLabel.textContent = controls.stunningHeld
      ? "STUNNING SHOT"
      : controls.finesseHeld
        ? "FINESSE SHOT"
        : "SHOT POWER";
    const c = controls.curveDisplay;
    if (Math.abs(c) < 0.05) {
      elCurve.textContent = "Curve: straight";
    } else if (c > 0) {
      elCurve.textContent = `Curve: right ${Math.round(c * 100)}% ▶`;
    } else {
      elCurve.textContent = `◀ Curve: left ${Math.round(-c * 100)}%`;
    }
  } else {
    elPower.classList.remove("show");
  }

  if (toastTimer > 0) {
    toastTimer -= frameDt;
    if (toastTimer <= 0) elToast.classList.remove("show");
  }
}

function onResize(): void {
  const w = window.innerWidth;
  const h = window.innerHeight;
  world.resize(w, h);
  camera.resize(w / h);
}

window.addEventListener("resize", onResize);
onResize();

camera.snap(ball, player);
world.syncBall(ball, 0);
world.syncPlayer(player, 0);
world.syncDefender(defender, 0);

let lastTime = performance.now();
let accumulator = 0;

function frame(now: number): void {
  const frameDt = Math.min((now - lastTime) / 1000, 0.1);
  lastTime = now;
  accumulator += frameDt;

  let steps = 0;
  while (accumulator >= FIXED_DT && steps < MAX_STEPS_PER_FRAME) {
    stepSim(FIXED_DT);
    accumulator -= FIXED_DT;
    steps++;
  }
  if (steps === MAX_STEPS_PER_FRAME) accumulator = 0; // do not build up a backlog

  // Rendering uses the latest physics state.
  world.syncBall(ball, frameDt);
  world.syncPlayer(player, frameDt);
  world.syncDefender(defender, frameDt);
  world.update(frameDt);
  camera.update(ball, player, frameDt);
  world.render(camera.camera);
  updateHud(frameDt);

  requestAnimationFrame(frame);
}

requestAnimationFrame(frame);
