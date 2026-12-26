/**
 * Broadcast camera: lower and closer than before, with smooth velocity
 * look-ahead. When the player is dribbling near the ball, the camera moves
 * in and down for an intimate eFootball-style close view. Powerful shots add
 * a short FOV punch and a micro camera shake.
 */

import * as THREE from "three";
import type { BallState } from "../physics/ball";
import type { PlayerState } from "../physics/player";

const CAM = {
  fovWide: 36,
  fovClose: 33.5,
  height: 23, // metres above the grass (wide broadcast)
  back: 65, // metres behind the look-at point (in Z), wide broadcast
  closeHeight: 13.5, // when dribbling
  closeBack: 41,
  followRate: 3.2, // how fast the camera follows along X (1/s)
  lookZRate: 2.8, // how fast the camera tracks across the pitch width (1/s)
  closeRate: 2.4, // how fast the camera moves in / out of the close view (1/s)
  maxX: 44, // furthest camera position along the pitch
  lookZFactor: 0.8, // how far the look-at point moves across the pitch
  maxLookZ: 24,
  leadX: 0.58, // seconds of ball velocity used as forward look-ahead
  leadPlayer: 0.22, // seconds of player velocity look-ahead
  leadSmoothRate: 5.0, // how fast look-ahead velocity changes (1/s)
  closeNear: 2.0, // dribble distance where the close view is fully on (m)
  closeFar: 9.0, // distance where the close view is fully off (m)
  punchDecay: 5.5, // FOV punch decay rate (1/s)
  shakeDecay: 8.5, // camera shake decay rate (1/s)
} as const;

export class BroadcastCamera {
  readonly camera: THREE.PerspectiveCamera;
  private x = 0;
  private lookZ = 0;
  private close = 0; // 0 = wide broadcast, 1 = close dribble view
  private leadVx = 0; // smoothed look-ahead velocity
  private leadVz = 0;
  private punchFov = 0; // extra FOV from powerful shots (degrees)
  private shake = 0; // camera shake amplitude (metres)
  private time = 0;

  constructor(aspect: number) {
    this.camera = new THREE.PerspectiveCamera(CAM.fovWide, aspect, 0.1, 700);
    this.apply();
  }

  /** Power 0..1: small FOV punch and micro shake after a powerful shot. */
  punch(power: number): void {
    const p = clamp(power, 0, 1);
    this.punchFov = Math.max(this.punchFov, 1.2 + 2.8 * p);
    this.shake = Math.max(this.shake, 0.03 + 0.12 * p);
  }

  update(ball: BallState, player: PlayerState, dt: number): void {
    this.time += dt;
    const focusX = ball.pos.x * 0.7 + player.x * 0.3;
    const targetClose = this.closeTarget(ball, player);
    this.close += (targetClose - this.close) * (1 - Math.exp(-CAM.closeRate * dt));

    // Smooth velocity look-ahead (no jitter when the velocity changes quickly).
    const targetVx = ball.vel.x * CAM.leadX + player.vx * CAM.leadPlayer;
    const targetVz = ball.vel.z * CAM.leadX * 0.45 + player.vz * CAM.leadPlayer * 0.6;
    const velK = 1 - Math.exp(-CAM.leadSmoothRate * dt);
    this.leadVx += (targetVx - this.leadVx) * velK;
    this.leadVz += (targetVz - this.leadVz) * velK;

    const leadScale = 1 - 0.4 * this.close;
    const targetX = clamp(focusX + clamp(this.leadVx * leadScale, -9, 9), -CAM.maxX, CAM.maxX);

    const focusZ = ball.pos.z * 0.72 + player.z * 0.28;
    const targetLookZ = clamp(
      focusZ * CAM.lookZFactor + clamp(this.leadVz * leadScale, -4, 4),
      -CAM.maxLookZ,
      CAM.maxLookZ,
    );

    this.x += (targetX - this.x) * (1 - Math.exp(-CAM.followRate * dt));
    this.lookZ += (targetLookZ - this.lookZ) * (1 - Math.exp(-CAM.lookZRate * dt));

    this.punchFov *= Math.exp(-CAM.punchDecay * dt);
    if (this.punchFov < 0.01) this.punchFov = 0;
    this.shake *= Math.exp(-CAM.shakeDecay * dt);
    if (this.shake < 0.002) this.shake = 0;

    this.apply();
  }

  /** Jump straight to the ideal position (no smoothing). */
  snap(ball: BallState, player: PlayerState): void {
    this.x = clamp(ball.pos.x * 0.7 + player.x * 0.3, -CAM.maxX, CAM.maxX);
    this.lookZ = clamp(
      (ball.pos.z * 0.72 + player.z * 0.28) * CAM.lookZFactor,
      -CAM.maxLookZ,
      CAM.maxLookZ,
    );
    this.close = this.closeTarget(ball, player);
    this.leadVx = ball.vel.x * CAM.leadX + player.vx * CAM.leadPlayer;
    this.leadVz = 0;
    this.punchFov = 0;
    this.shake = 0;
    this.apply();
  }

  resize(aspect: number): void {
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
  }

  private closeTarget(ball: BallState, player: PlayerState): number {
    if (ball.pos.y > 1.2) return 0; // ball in the air: pull back out
    const dist = Math.hypot(ball.pos.x - player.x, ball.pos.z - player.z);
    return clamp((CAM.closeFar - dist) / (CAM.closeFar - CAM.closeNear), 0, 1);
  }

  private apply(): void {
    const height = CAM.height + (CAM.closeHeight - CAM.height) * this.close;
    const back = CAM.back + (CAM.closeBack - CAM.back) * this.close;
    const fov = CAM.fovWide + (CAM.fovClose - CAM.fovWide) * this.close + this.punchFov;

    // Micro shake: fast, small offsets in all three axes.
    const s = this.shake;
    const t = this.time;
    const sx = Math.sin(t * 73.0) * s;
    const sy = Math.cos(t * 91.0) * s * 0.8;
    const sz = Math.sin(t * 57.0 + 1.3) * s * 0.6;

    this.camera.position.set(this.x + sx, height + sy, this.lookZ + back + sz);
    this.camera.lookAt(this.x + sx * 0.35, 0.55 + sy * 0.35, this.lookZ);

    if (Math.abs(fov - this.camera.fov) > 0.001) {
      this.camera.fov = fov;
      this.camera.updateProjectionMatrix();
    }
  }
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}
