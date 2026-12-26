/**
 * Procedural articulated footballer rig (Phase 2.5 realism update).
 * Built from simple primitives in a joint hierarchy:
 *   pelvis -> torso -> shoulders -> elbows -> hands, head / hair
 *   pelvis -> hips -> knees -> ankles -> boots
 * Legs use a small two-link IK in the sagittal plane so the feet stay on the
 * grass when the body crouches (Low-CoG Magician) or bounces in a stride.
 * Animation is driven only by physics state: ground speed, facing turn rate,
 * the kick timer set on dribble taps / shot releases, and stumble / spin.
 */

import * as THREE from "three";
import type { PlayerId } from "../data/players";

/** Minimal physics state needed by the rig (player and defender both fit). */
export interface RigState {
  x: number;
  z: number;
  vx: number;
  vz: number;
  facing: number;
  kickTimer?: number;
  kickDuration?: number;
  kickFoot?: 0 | 1;
  stumbleTimer?: number;
  spinTimer?: number;
}

export interface PlayerRig {
  group: THREE.Group;
  /** Advance the pose from physics state. Call once per rendered frame. */
  update(state: RigState, dt: number): void;
  dispose(): void;
}

// Base proportions for a 184 cm / 80 kg player (metres, before body scaling).
const BASE_HEIGHT = 175;
const HIP_Y = 0.94;
const THIGH = 0.44; // hip pivot to knee pivot
const CALF = 0.50; // knee pivot to sole
const MAX_REACH = THIGH + CALF - 0.004;

interface Opts {
  lowCog: number; // 0 = upright Power Striker, 1 = low-crouch Magician
  strideLength: number;
}

export function createPlayerRig(id: PlayerId): PlayerRig {
  const heightScale = id.heightCm / BASE_HEIGHT;
  const widthScale = clamp(Math.sqrt(id.weightKg / 80), 0.88, 1.14);
  const lowCog = clamp((0.58 - id.centerOfGravity) / 0.16, 0, 1);
  const opts: Opts = { lowCog, strideLength: id.strideLength };

  // --- Materials ---
  const kit = new THREE.MeshStandardMaterial({ color: id.kitColor, roughness: 0.72 });
  const trim = new THREE.MeshStandardMaterial({ color: 0xf4f6fb, roughness: 0.7 });
  const shorts = new THREE.MeshStandardMaterial({ color: 0xf2f3f6, roughness: 0.78 });
  const skin = new THREE.MeshStandardMaterial({ color: id.skinColor, roughness: 0.72 });
  const hair = new THREE.MeshStandardMaterial({ color: id.hairColor, roughness: 0.92 });
  const sock = new THREE.MeshStandardMaterial({ color: 0xf2f3f6, roughness: 0.85 });
  const boot = new THREE.MeshStandardMaterial({ color: 0x14171d, roughness: 0.45, metalness: 0.1 });
  const bootAccent = new THREE.MeshStandardMaterial({ color: id.kitColor, roughness: 0.4 });
  const materials = [kit, trim, shorts, skin, hair, sock, boot, bootAccent];
  const geos: THREE.BufferGeometry[] = [];

  const add = (parent: THREE.Object3D, geo: THREE.BufferGeometry, mat: THREE.Material): THREE.Mesh => {
    geos.push(geo);
    const m = new THREE.Mesh(geo, mat);
    m.castShadow = true;
    parent.add(m);
    return m;
  };

  // --- Hierarchy ---
  const group = new THREE.Group();
  const body = new THREE.Group();
  body.scale.set(heightScale * widthScale, heightScale, heightScale * widthScale);
  group.add(body);

  const pelvis = new THREE.Group();
  pelvis.position.y = HIP_Y;
  body.add(pelvis);

  // Shorts / hips
  const shortsMesh = add(pelvis, new THREE.CylinderGeometry(0.205, 0.215, 0.26, 14), shorts);
  shortsMesh.position.y = -0.03;
  shortsMesh.scale.z = 0.72;

  // Torso (waist joint)
  const torso = new THREE.Group();
  torso.position.y = 0.06;
  pelvis.add(torso);

  const chest = add(torso, new THREE.CylinderGeometry(0.235, 0.175, 0.52, 14), kit);
  chest.position.y = 0.26;
  chest.scale.z = 0.62;
  // Rounded shoulder caps
  for (const sx of [-1, 1]) {
    const cap = add(torso, new THREE.SphereGeometry(0.088, 12, 8), kit);
    cap.position.set(sx * 0.225, 0.445, 0);
    cap.scale.set(1, 0.9, 0.85);
  }
  // Collar
  const collar = add(torso, new THREE.TorusGeometry(0.075, 0.016, 6, 14), trim);
  collar.position.set(0, 0.52, 0.005);
  collar.rotation.x = Math.PI / 2;
  collar.scale.set(1, 0.8, 1);

  // Head
  const headJoint = new THREE.Group();
  headJoint.position.y = 0.50;
  torso.add(headJoint);
  const neck = add(headJoint, new THREE.CylinderGeometry(0.05, 0.062, 0.12, 10), skin);
  neck.position.y = 0.04;
  const head = new THREE.Group();
  head.position.y = 0.16;
  headJoint.add(head);
  const skull = add(head, new THREE.SphereGeometry(0.125, 16, 12), skin);
  skull.scale.set(0.92, 1.08, 0.98);
  // Small nose to show facing direction
  const nose = add(head, new THREE.ConeGeometry(0.022, 0.055, 6), skin);
  nose.position.set(0, -0.005, 0.118);
  nose.rotation.x = Math.PI / 2;
  // Hair by style
  if (id.hairStyle === "curly") {
    const cap = add(head, new THREE.SphereGeometry(0.148, 12, 9, 0, Math.PI * 2, 0, Math.PI * 0.62), hair);
    cap.position.set(0, 0.022, -0.008);
    cap.scale.set(1.04, 1.0, 1.05);
  } else if (id.hairStyle === "buzz") {
    const cap = add(head, new THREE.SphereGeometry(0.129, 14, 8, 0, Math.PI * 2, 0, Math.PI * 0.52), hair);
    cap.position.set(0, 0.008, 0);
  } else {
    const cap = add(head, new THREE.SphereGeometry(0.134, 14, 9, 0, Math.PI * 2, 0, Math.PI * 0.58), hair);
    cap.position.set(0, 0.012, -0.006);
    cap.rotation.x = -0.12;
  }

  // --- Arms ---
  const makeArm = (side: -1 | 1): { shoulder: THREE.Group; elbow: THREE.Group } => {
    const shoulder = new THREE.Group();
    shoulder.position.set(side * 0.255, 0.44, 0);
    torso.add(shoulder);
    // Short sleeve
    const sleeve = add(shoulder, new THREE.CylinderGeometry(0.068, 0.06, 0.16, 10), kit);
    sleeve.position.y = -0.075;
    // Upper arm skin
    const upper = add(shoulder, new THREE.CapsuleGeometry(0.048, 0.18, 4, 10), skin);
    upper.position.y = -0.17;
    const elbow = new THREE.Group();
    elbow.position.y = -0.27;
    shoulder.add(elbow);
    const forearm = add(elbow, new THREE.CapsuleGeometry(0.043, 0.19, 4, 10), skin);
    forearm.position.y = -0.115;
    const wrist = add(elbow, new THREE.CylinderGeometry(0.05, 0.05, 0.05, 10), trim);
    wrist.position.y = -0.215;
    const hand = add(elbow, new THREE.SphereGeometry(0.052, 10, 8), skin);
    hand.position.y = -0.265;
    hand.scale.set(0.9, 1.1, 0.8);
    return { shoulder, elbow };
  };
  const armL = makeArm(-1);
  const armR = makeArm(1);

  // --- Legs ---
  const makeLeg = (side: -1 | 1): { hip: THREE.Group; knee: THREE.Group; ankle: THREE.Group } => {
    const hip = new THREE.Group();
    hip.position.set(side * 0.105, -0.02, 0);
    pelvis.add(hip);
    // Shorts leg
    const shortLeg = add(hip, new THREE.CylinderGeometry(0.1, 0.092, 0.21, 12), shorts);
    shortLeg.position.y = -0.09;
    // Thigh skin
    const thigh = add(hip, new THREE.CapsuleGeometry(0.076, 0.27, 4, 12), skin);
    thigh.position.y = -0.215;

    const knee = new THREE.Group();
    knee.position.y = -THIGH;
    hip.add(knee);
    // Shin / sock
    const shin = add(knee, new THREE.CapsuleGeometry(0.06, 0.29, 4, 12), sock);
    shin.position.y = -0.2;
    // Sock band in kit colour
    const band = add(knee, new THREE.CylinderGeometry(0.066, 0.066, 0.05, 12), kit);
    band.position.y = -0.11;
    // Ankle + boot
    const ankle = new THREE.Group();
    ankle.position.y = -0.4;
    knee.add(ankle);
    const cleat = add(ankle, new THREE.BoxGeometry(0.108, 0.09, 0.27), boot);
    cleat.position.set(0, -0.05, 0.062);
    // Toe cap accent + studs
    const toe = add(ankle, new THREE.BoxGeometry(0.112, 0.03, 0.075), bootAccent);
    toe.position.set(0, -0.082, 0.15);
    const heel = add(ankle, new THREE.CylinderGeometry(0.045, 0.05, 0.07, 8), bootAccent);
    heel.position.set(0, -0.05, -0.04);
    heel.scale.z = 0.7;
    // Sole plate
    const sole = add(ankle, new THREE.BoxGeometry(0.1, 0.02, 0.28), boot);
    sole.position.set(0, -0.096, 0.062);
    return { hip, knee, ankle };
  };
  const legL = makeLeg(-1);
  const legR = makeLeg(1);

  // --- Animation state ---
  let phase = 0;
  let prevFacing = NaN;
  let time = 0;
  let lean = 0;
  let sideLean = 0;

  const solveLeg = (
    leg: { hip: THREE.Group; knee: THREE.Group; ankle: THREE.Group },
    footZ: number,
    footLift: number,
    hipY: number,
  ): void => {
    const y = Math.max(0.2, hipY - footLift);
    const d = Math.min(Math.hypot(footZ, y), MAX_REACH);
    const base = Math.atan2(footZ, y); // forward angle from straight down
    const cosA = clamp((THIGH * THIGH + d * d - CALF * CALF) / (2 * THIGH * d), -1, 1);
    const thighFwd = base + Math.acos(cosA);
    const cosK = clamp((THIGH * THIGH + CALF * CALF - d * d) / (2 * THIGH * CALF), -1, 1);
    const kneeBend = Math.PI - Math.acos(cosK);
    leg.hip.rotation.x = -thighFwd;
    leg.knee.rotation.x = kneeBend;
    // Keep the boot closer to flat than the shin so it reads as a foot, not a stick.
    leg.ankle.rotation.x = -(leg.hip.rotation.x + leg.knee.rotation.x) * 0.72;
  };

  const update = (s: RigState, dt: number): void => {
    time += dt;
    group.position.set(s.x, 0, s.z);
    group.rotation.y = s.facing;

    const kickTimer = s.kickTimer ?? 0;
    const kickDuration = s.kickDuration ?? 0;
    const kickFoot: 0 | 1 = s.kickFoot ?? 1;
    const stumbleTimer = s.stumbleTimer ?? 0;
    const spinTimer = s.spinTimer ?? 0;

    // Facing turn rate (rad/s) drives the lean into turns.
    let turnRate = 0;
    if (!Number.isNaN(prevFacing) && dt > 1e-5) {
      let df = s.facing - prevFacing;
      df = Math.atan2(Math.sin(df), Math.cos(df));
      turnRate = df / dt;
      // Smooth the turn rate a little against physics-step jumps.
      turnRate = clamp(turnRate, -12, 12);
    }
    prevFacing = s.facing;

    const speed = Math.hypot(s.vx, s.vz);
    const fx = Math.sin(s.facing);
    const fz = Math.cos(s.facing);
    const fwd = s.vx * fx + s.vz * fz;
    const moving = speed > 0.2;
    const moveSign = fwd < -0.4 ? -1 : 1;
    const runAmp = clamp(speed / 8.4, 0, 1);
    const strideLen = opts.strideLength;

    // Stride cycle synced to actual ground speed (shorter stride = faster cadence).
    if (moving) phase += moveSign * speed * (3.72 / strideLen) * dt;
    const p = phase;

    // Foot targets: ground-contact stride with lifted swing phase.
    const strideA = moving ? clamp(speed * 0.062 * (strideLen / 2.2), 0.03, 0.62) : 0;
    const liftH = 0.05 + 0.17 * runAmp;
    const idleFwd = moving ? 0 : (1 - runAmp) * 0.045;
    const footOf = (offset: number, side: number): { z: number; lift: number } => {
      const ph = p + offset;
      if (!moving) return { z: side * idleFwd, lift: 0 };
      return {
        z: strideA * Math.sin(ph),
        lift: liftH * Math.pow(Math.max(0, Math.cos(ph)), 1.25),
      };
    };
    let footL = footOf(0, -1);
    let footR = footOf(Math.PI, 1);

    // Kick swing: driven by the physics kick timer (dribble tap or shot).
    let kickWeight = 0;
    if (kickTimer > 0 && kickDuration > 0) {
      const prog = clamp(1 - kickTimer / kickDuration, 0, 1);
      kickWeight = Math.pow(Math.sin(Math.min(1, prog) * Math.PI), 0.42);
      const wind = 0.2;
      let kz: number;
      let kl: number;
      if (prog < wind) {
        // Back-swing: the kicking foot pulls behind the hip.
        const t = prog / wind;
        kz = -0.36 * t;
        kl = 0.06 + 0.02 * t;
      } else {
        // Forward swing low to the ball, then a rising follow-through.
        const t = (prog - wind) / (1 - wind);
        if (t < 0.55) {
          const u = t / 0.55;
          kz = -0.36 + 0.68 * u; // -0.36 -> +0.32 at contact
          kl = 0.08 + 0.1 * u; // stays low through the strike
        } else {
          const u = (t - 0.55) / 0.45;
          const e = 1 - (1 - u) * (1 - u);
          kz = 0.32 + 0.44 * e; // follow-through to +0.76
          kl = 0.18 + 0.4 * Math.sin(u * Math.PI * 0.85);
        }
      }
      if (kickFoot === 1) {
        footR = { z: lerp(footR.z, kz, kickWeight), lift: lerp(footR.lift, kl, kickWeight) };
      } else {
        footL = { z: lerp(footL.z, kz, kickWeight), lift: lerp(footL.lift, kl, kickWeight) };
      }
    }

    // Body height: distinct low crouch for the Magician, plus a little run bounce.
    const baseCrouch = 0.024 + 0.082 * opts.lowCog;
    const stumble = stumbleTimer > 0 ? clamp(stumbleTimer * 3, 0, 1) : 0;
    const bounce = moving
      ? 0.022 * runAmp * Math.abs(Math.sin(p))
      : 0.006 + 0.005 * Math.sin(time * 2.2);
    const hipY = HIP_Y - baseCrouch - (moving ? bounce : 0) - stumble * 0.055;
    pelvis.position.y = hipY;

    solveLeg(legL, footL.z, footL.lift, hipY);
    solveLeg(legR, footR.z, footR.lift, hipY);

    // Torso: forward lean (sprint, crouch), lateral lean into turns, kick twist.
    const sprintLean = 0.045 * runAmp + 0.13 * runAmp * runAmp;
    const kickLean = 0.17 * kickWeight;
    const stumbleLean = -0.16 * stumble;
    const targetLean = 0.05 + 0.14 * opts.lowCog + sprintLean + kickLean + stumbleLean;
    lean += (targetLean - lean) * (1 - Math.exp(-8 * dt));

    const targetSide = clamp(-turnRate * (0.04 + 0.035 * runAmp), -0.4, 0.4);
    sideLean += (targetSide - sideLean) * (1 - Math.exp(-7 * dt));
    const wobble = stumble * Math.sin(time * 21) * 0.14;
    torso.rotation.x = lean;
    torso.rotation.z = sideLean + wobble;
    torso.rotation.y = -kickWeight * (kickFoot === 1 ? 1 : -1) * 0.24 + clamp(turnRate * 0.022, -0.14, 0.14);

    // Head stays more upright and looks along the run direction.
    head.rotation.x = -lean * 0.62;
    head.rotation.z = -(sideLean + wobble) * 0.5;
    head.rotation.y = -torso.rotation.y * 0.65;

    // --- Arms ---
    const spinW = spinTimer > 0 ? clamp(spinTimer * 5, 0, 1) : 0;
    const swingAmp = 0.2 + 0.86 * runAmp;
    const armSwingL = Math.sin(p) * swingAmp * (moving ? 1 : 0.0) + Math.sin(time * 1.7) * 0.035;
    const armSwingR = -Math.sin(p) * swingAmp * (moving ? 1 : 0.0) - Math.sin(time * 1.7 + 0.4) * 0.035;

    const splay = (0.11 + 0.27 * opts.lowCog + 0.07 * runAmp + 0.5 * spinW) * widthScale;
    armL.shoulder.rotation.z = -splay;
    armR.shoulder.rotation.z = splay;

    let shLX = armSwingL + 0.03;
    let shRX = armSwingR + 0.03;
    // Counter-swing the arms on a kick: the opposite arm drives forward.
    if (kickFoot === 1) {
      shLX -= 0.8 * kickWeight;
      shRX += 0.45 * kickWeight;
    } else {
      shRX -= 0.8 * kickWeight;
      shLX += 0.45 * kickWeight;
    }
    // Stumble: arms fly out for balance.
    if (stumble > 0.01) {
      armL.shoulder.rotation.z -= 0.35 * stumble;
      armR.shoulder.rotation.z += 0.35 * stumble;
    }
    armL.shoulder.rotation.x = shLX;
    armR.shoulder.rotation.x = shRX;

    const elbowBase = 0.28 + 0.3 * opts.lowCog + 0.72 * runAmp;
    const elbowL =
      lerp(elbowBase + 0.3 * runAmp * Math.max(0, -Math.sin(p)), 0.18, spinW) + 0.35 * kickWeight;
    const elbowR =
      lerp(elbowBase + 0.3 * runAmp * Math.max(0, Math.sin(p)), 0.18, spinW) + 0.2 * kickWeight;
    armL.elbow.rotation.x = -elbowL;
    armR.elbow.rotation.x = -elbowR;
  };

  const dispose = (): void => {
    for (const g of geos) g.dispose();
    for (const m of materials) m.dispose();
  };

  return { group, update, dispose };
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}
