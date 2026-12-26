/**
 * Rendering: sky dome, floodlit stadium with an instanced crowd, LED ad
 * boards, corner flags, floodlight towers, goals with animated nets, dust
 * particles, an articulated player rig, and a physically rotating ball.
 * This file only shows physics state; it never changes it.
 */

import * as THREE from "three";
import { BALL, PITCH, type BallState } from "../physics/ball";
import type { PlayerState } from "../physics/player";
import type { DefenderState } from "../physics/duel";
import { DEFENDER_ID, PLAYER_IDS, type PlayerId } from "../data/players";
import { createPlayerRig, type PlayerRig } from "./playerRig";

export type DustKind = "shot" | "sprint" | "cut";

export interface World {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  /** Copy ball physics state into the meshes (and spin the ball physically). */
  syncBall(ball: BallState, dt: number): void;
  /** Copy player physics state into the articulated rig. */
  syncPlayer(player: PlayerState, dt: number): void;
  /** Copy the AI defender state into the articulated rig. */
  syncDefender(defender: DefenderState, dt: number): void;
  /** Rebuild the player rig for a new player ID (biometrics, kit, look). */
  setPlayerId(id: PlayerId): void;
  /** Kick up turf dust: hard shots, sprint strides, sudden cuts. */
  spawnDust(kind: DustKind, x: number, z: number, dirX: number, dirZ: number, power: number): void;
  /** Start a net reaction after the ball hits a net. */
  triggerNet(side: 1 | -1, point: { x: number; y: number; z: number }, speed: number): void;
  /** Animate crowd, flags, LED boards, dust and nets. Call once per frame. */
  update(dt: number): void;
  render(camera: THREE.Camera): void;
  resize(width: number, height: number): void;
}

const STAND_ROWS = 6;
const ROW_DEPTH = 2.5;
const ROW_RISE = 0.9;
const STAND_GAP = 5;

// ---------------------------------------------------------------------------
// World setup
// ---------------------------------------------------------------------------

export function createWorld(canvas: HTMLCanvasElement): World {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x8fb8dd);
  scene.fog = new THREE.Fog(0xc6d6e4, 80, 310);

  const anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());

  addSky(scene);
  addLights(scene);
  addGround(scene, anisotropy);
  addStands(scene);
  const crowd = addCrowd(scene);
  const ledTexture = addLedBoards(scene, anisotropy);
  const flags = addCornerFlags(scene);
  addFloodlights(scene);
  const nets = addGoals(scene, anisotropy);
  const dust = createDust(scene);

  const blobTexture = makeBlobTexture();

  // --- Ball: classic 12-pentagon football panel texture ---
  const ballMesh = new THREE.Mesh(
    new THREE.SphereGeometry(BALL.radius, 32, 24),
    new THREE.MeshStandardMaterial({ map: makeBallTexture(anisotropy), roughness: 0.42, metalness: 0 }),
  );
  ballMesh.castShadow = true;
  scene.add(ballMesh);

  const ballShadow = makeBlobShadow(blobTexture, 0.62);
  scene.add(ballShadow);

  // --- Player (articulated rig rebuilt on player ID switch) ---
  let playerId: PlayerId = PLAYER_IDS[0];
  let playerRig: PlayerRig = createPlayerRig(playerId);
  scene.add(playerRig.group);

  const playerShadow = makeBlobShadow(blobTexture, 0.5);
  playerShadow.scale.set(1.7, 1.7, 1.7);
  scene.add(playerShadow);

  // --- AI training defender ---
  const defenderRig = createPlayerRig(DEFENDER_ID);
  scene.add(defenderRig.group);

  const defenderShadow = makeBlobShadow(blobTexture, 0.5);
  defenderShadow.scale.set(1.75, 1.75, 1.75);
  scene.add(defenderShadow);

  // --- Faint trail for curled or high-power shots in flight ---
  const TRAIL_N = 28;
  const trailPositions = new Float32Array(TRAIL_N * 3);
  const trailColors = new Float32Array(TRAIL_N * 3);
  const trailGeo = new THREE.BufferGeometry();
  trailGeo.setAttribute("position", new THREE.BufferAttribute(trailPositions, 3));
  trailGeo.setAttribute("color", new THREE.BufferAttribute(trailColors, 3));
  const trail = new THREE.Line(
    trailGeo,
    new THREE.LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.7,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    }),
  );
  trail.frustumCulled = false;
  trail.visible = false;
  scene.add(trail);
  let trailHeat = 0;

  const spinAxis = new THREE.Vector3();
  const spinQuat = new THREE.Quaternion();

  const placeShadow = (shadow: THREE.Mesh, x: number, z: number): void => {
    shadow.position.set(x, 0.02, z);
  };

  let elapsed = 0;

  const world: World = {
    renderer,
    scene,

    syncBall(ball, dt) {
      ballMesh.position.set(ball.pos.x, ball.pos.y, ball.pos.z);

      // Physical angular velocity: the physics spin vector, plus the rolling
      // constraint (v = w x r) whenever the ball is on the grass. The classic
      // panel texture then makes topspin and side-spin curve easy to see.
      let wx = ball.spin.x;
      let wy = ball.spin.y;
      let wz = ball.spin.z;
      if (ball.pos.y <= BALL.radius + 0.025) {
        if (Math.hypot(ball.vel.x, ball.vel.z) > 0.02) {
          wx = ball.vel.z / BALL.radius;
          wz = -ball.vel.x / BALL.radius;
        } else {
          wx = 0;
          wz = 0;
        }
      }
      const w = Math.hypot(wx, wy, wz);
      if (w > 0.02 && dt > 0) {
        spinAxis.set(wx / w, wy / w, wz / w);
        spinQuat.setFromAxisAngle(spinAxis, w * dt);
        ballMesh.quaternion.premultiply(spinQuat);
      }

      // Contact shadow: stays on the grass under the ball, shrinks and fades with height.
      const height = Math.max(0, ball.pos.y - BALL.radius);
      const k = Math.min(height / 4, 1);
      ballShadow.position.set(ball.pos.x, 0.022, ball.pos.z);
      const s = BALL.radius * 5.6 * (1 - 0.55 * k);
      ballShadow.scale.set(s, s, s);
      (ballShadow.material as THREE.MeshBasicMaterial).opacity = 0.65 * (1 - 0.65 * k);

      // Faint trail: shown for curled or high-power shots in flight.
      const speed = Math.hypot(ball.vel.x, ball.vel.y, ball.vel.z);
      const curl = Math.abs(ball.spin.y);
      const heat =
        Math.max(clamp01((curl - 8) / 20), clamp01((speed - 21) / 10)) *
        clamp01((ball.pos.y - 0.15) / 0.3) *
        clamp01((speed - 12) / 6);
      if (heat > 0.12) {
        if (!trail.visible) {
          for (let i = 0; i < TRAIL_N; i++) {
            trailPositions[i * 3] = ball.pos.x;
            trailPositions[i * 3 + 1] = ball.pos.y;
            trailPositions[i * 3 + 2] = ball.pos.z;
          }
        }
        trailPositions.copyWithin(3, 0, (TRAIL_N - 1) * 3);
        trailPositions[0] = ball.pos.x;
        trailPositions[1] = ball.pos.y;
        trailPositions[2] = ball.pos.z;
        trailHeat = Math.max(trailHeat * 0.6, heat);
      } else {
        trailHeat *= Math.exp(-6 * dt);
      }
      if (trailHeat > 0.02) {
        trail.visible = true;
        for (let i = 0; i < TRAIL_N; i++) {
          const f = Math.pow(1 - i / (TRAIL_N - 1), 1.6) * trailHeat;
          trailColors[i * 3] = f;
          trailColors[i * 3 + 1] = f * 0.92;
          trailColors[i * 3 + 2] = f * 0.68;
        }
        (trailGeo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
        (trailGeo.attributes.color as THREE.BufferAttribute).needsUpdate = true;
      } else {
        trail.visible = false;
      }
    },

    syncPlayer(player, dt) {
      playerRig.update(player, dt);
      placeShadow(playerShadow, player.x, player.z);
    },

    syncDefender(defender, dt) {
      defenderRig.update(defender, dt);
      placeShadow(defenderShadow, defender.x, defender.z);
    },

    setPlayerId(id) {
      if (id.id === playerId.id) return;
      scene.remove(playerRig.group);
      playerRig.dispose();
      playerId = id;
      playerRig = createPlayerRig(id);
      scene.add(playerRig.group);
      const s = 1.7 * (0.75 + 0.25 * (id.heightCm / 184));
      playerShadow.scale.set(s, s, s);
    },

    spawnDust(kind, x, z, dirX, dirZ, power) {
      dust.spawn(kind, x, z, dirX, dirZ, power);
    },

    triggerNet(side, point, speed) {
      const rig = nets.find((n) => n.side === side);
      if (!rig) return;
      rig.active = true;
      rig.t = 0;
      rig.amp = THREE.MathUtils.clamp(speed * 0.035, 0.1, 0.45);
      rig.hitY = point.y;
      rig.hitZ = point.z;
    },

    update(dt) {
      elapsed += dt;
      crowd.time.value = elapsed;
      ledTexture.offset.x = (ledTexture.offset.x - dt * 0.045) % 1;
      for (let i = 0; i < flags.length; i++) {
        const f = flags[i];
        const ph = i * 1.7;
        f.pivot.rotation.y = f.baseYaw + Math.sin(elapsed * 2.2 + ph) * 0.4;
        f.pivot.rotation.z = Math.sin(elapsed * 3.1 + ph * 1.3) * 0.13;
        f.root.rotation.x = Math.sin(elapsed * 1.6 + ph) * 0.026;
        f.root.rotation.z = Math.cos(elapsed * 1.9 + ph * 0.7) * 0.026;
      }
      for (const rig of nets) updateNetRig(rig, dt);
      dust.update(dt);
    },

    render(camera) {
      renderer.render(scene, camera);
    },

    resize(width, height) {
      renderer.setSize(width, height, false);
    },
  };

  return world;
}

// ---------------------------------------------------------------------------
// Sky, lighting, ground
// ---------------------------------------------------------------------------

function addSky(scene: THREE.Scene): void {
  const sunDir = new THREE.Vector3(35, 70, 40).normalize();
  const material = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      topColor: { value: new THREE.Color(0x1d4c97) },
      midColor: { value: new THREE.Color(0x79aee2) },
      horizonColor: { value: new THREE.Color(0xf6d8b6) },
      sunColor: { value: new THREE.Color(0xffe0a2) },
      sunDir: { value: sunDir },
    },
    vertexShader: `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform vec3 topColor;
      uniform vec3 midColor;
      uniform vec3 horizonColor;
      uniform vec3 sunColor;
      uniform vec3 sunDir;
      varying vec3 vDir;
      void main() {
        vec3 d = normalize(vDir);
        float h = clamp(d.y, -1.0, 1.0);
        vec3 col = mix(horizonColor, midColor, smoothstep(0.0, 0.24, h));
        col = mix(col, topColor, smoothstep(0.2, 0.82, h));
        float s = max(dot(d, normalize(sunDir)), 0.0);
        col += sunColor * (pow(s, 260.0) * 1.8 + pow(s, 10.0) * 0.32);
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
  const dome = new THREE.Mesh(new THREE.SphereGeometry(380, 32, 16), material);
  dome.frustumCulled = false;
  scene.add(dome);
}

function addLights(scene: THREE.Scene): void {
  scene.add(new THREE.HemisphereLight(0xdbe9ff, 0x4a6b3a, 0.95));

  // Warm late-afternoon sunlight from the sky dome's sun direction.
  const sun = new THREE.DirectionalLight(0xfff0d6, 2.5);
  sun.position.set(35, 70, 40);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  const cam = sun.shadow.camera;
  cam.left = -66;
  cam.right = 66;
  cam.top = 46;
  cam.bottom = -46;
  cam.near = 10;
  cam.far = 180;
  sun.shadow.bias = -0.0004;
  scene.add(sun);
  scene.add(sun.target);
}

function addGround(scene: THREE.Scene, anisotropy: number): void {
  const pitchLength = PITCH.halfLength * 2;
  const pitchWidth = PITCH.halfWidth * 2;

  const pitch = new THREE.Mesh(
    new THREE.PlaneGeometry(pitchLength, pitchWidth),
    new THREE.MeshStandardMaterial({ map: makePitchTexture(anisotropy), roughness: 0.95, metalness: 0 }),
  );
  pitch.rotation.x = -Math.PI / 2;
  pitch.receiveShadow = true;
  scene.add(pitch);

  const surround = new THREE.Mesh(
    new THREE.PlaneGeometry(280, 220),
    new THREE.MeshStandardMaterial({ color: 0x2f6b30, roughness: 1, metalness: 0 }),
  );
  surround.rotation.x = -Math.PI / 2;
  surround.position.y = -0.03;
  surround.receiveShadow = true;
  scene.add(surround);
}

// ---------------------------------------------------------------------------
// Stands and instanced crowd
// ---------------------------------------------------------------------------

/** One stand: stepped rows of seats, a front board, side walls, back wall and an optional roof. */
function buildStand(length: number, rows: number, withRoof: boolean): THREE.Group {
  const group = new THREE.Group();
  const rowDepth = ROW_DEPTH;
  const rowRise = ROW_RISE;

  const seatMats = [
    new THREE.MeshStandardMaterial({ color: 0x2d4f73, roughness: 0.9 }),
    new THREE.MeshStandardMaterial({ color: 0x25415f, roughness: 0.9 }),
  ];
  const boardMat = new THREE.MeshStandardMaterial({ color: 0xe8edf2, roughness: 0.7 });
  const wallMat = new THREE.MeshStandardMaterial({ color: 0x1c2e44, roughness: 0.9 });
  const roofMat = new THREE.MeshStandardMaterial({ color: 0x7f8b99, roughness: 0.85 });

  const addBox = (w: number, h: number, d: number, x: number, y: number, z: number, mat: THREE.Material): void => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    mesh.position.set(x, y, z);
    group.add(mesh);
  };

  // Front board on the touchline side.
  addBox(length, 1.1, 0.25, 0, 0.55, -0.15, boardMat);

  // Stepped seating rows (local +Z goes away from the pitch).
  for (let i = 0; i < rows; i++) {
    const h = (i + 1) * rowRise;
    addBox(length, h, rowDepth, 0, h / 2, i * rowDepth + rowDepth / 2, seatMats[i % 2]);
  }

  const depth = rows * rowDepth;
  const topY = rows * rowRise;

  // Back wall and side walls.
  const wallHeight = withRoof ? topY + 3 : topY + 2;
  addBox(length, topY + 2, 0.4, 0, (topY + 2) / 2, depth + 0.2, wallMat);
  addBox(0.4, wallHeight, depth, -length / 2, wallHeight / 2, depth / 2, wallMat);
  addBox(0.4, wallHeight, depth, length / 2, wallHeight / 2, depth / 2, wallMat);

  // Roof (left off the camera-side stand so it never blocks the view).
  if (withRoof) {
    addBox(length + 1, 0.35, depth + 2.5, 0, topY + 3.2, depth / 2 - 0.3, roofMat);
  }

  return group;
}

interface StandDef {
  cx: number;
  cz: number;
  yaw: number;
  length: number;
}

const STAND_DEFS: StandDef[] = [
  { cx: 0, cz: PITCH.halfWidth + STAND_GAP, yaw: 0, length: 118 },
  { cx: 0, cz: -(PITCH.halfWidth + STAND_GAP), yaw: Math.PI, length: 118 },
  { cx: PITCH.wallX + 1, cz: 0, yaw: Math.PI / 2, length: 88 },
  { cx: -(PITCH.wallX + 1), cz: 0, yaw: -Math.PI / 2, length: 88 },
];

function addStands(scene: THREE.Scene): void {
  const sideNear = buildStand(118, STAND_ROWS, false);
  sideNear.position.set(0, 0, PITCH.halfWidth + STAND_GAP);
  scene.add(sideNear);

  const sideFar = buildStand(118, STAND_ROWS, true);
  sideFar.position.set(0, 0, -(PITCH.halfWidth + STAND_GAP));
  sideFar.rotation.y = Math.PI;
  scene.add(sideFar);

  const endRight = buildStand(88, STAND_ROWS, true);
  endRight.position.set(PITCH.wallX + 1, 0, 0);
  endRight.rotation.y = Math.PI / 2;
  scene.add(endRight);

  const endLeft = buildStand(88, STAND_ROWS, true);
  endLeft.position.set(-(PITCH.wallX + 1), 0, 0);
  endLeft.rotation.y = -Math.PI / 2;
  scene.add(endLeft);
}

const SHIRT_COLORS = [
  0xe63946, 0xffffff, 0xf1f3f5, 0xf4f4f4, 0x2b6cd4, 0x1d3557, 0xffd166, 0xff8c42, 0x8b5cf6, 0x2a9d8f,
  0x6c757d, 0x15171c, 0x3ddc84, 0xf28ab2, 0x9a6b4f, 0x00b4d8, 0xc1121f, 0xfdfcdc,
];
const SKIN_TONES = [0xf1c27d, 0xe0ac69, 0xc68642, 0x8d5524, 0x5c3a21, 0xffdbac, 0x6b4423];

/**
 * Instanced 3D spectators in the stands: one instanced body mesh and one
 * instanced head mesh, with per-instance shirt and skin colours. Bounce and
 * stadium-wave motion run in the vertex shader, so the CPU cost is zero.
 */
function addCrowd(scene: THREE.Scene): { time: { value: number } } {
  const time = { value: 0 };

  const px: number[] = [];
  const py: number[] = [];
  const pz: number[] = [];
  const rot: number[] = [];
  const sh: number[] = [];
  const sw: number[] = [];
  const shirt: THREE.Color[] = [];
  const skins: THREE.Color[] = [];
  const aPhase: number[] = [];
  const aSpeed: number[] = [];
  const aAmp: number[] = [];
  const aTheta: number[] = [];

  for (const st of STAND_DEFS) {
    const cos = Math.cos(st.yaw);
    const sin = Math.sin(st.yaw);
    const usable = st.length - 3.2;
    const spacing = 0.92;
    for (let r = 0; r < STAND_ROWS; r++) {
      const seatZ = r * ROW_DEPTH + 1.55;
      const seatY = (r + 1) * ROW_RISE + 0.02;
      for (let x = -usable / 2; x <= usable / 2; x += spacing) {
        if (Math.random() > 0.8) continue;
        const lx = x + (Math.random() - 0.5) * 0.22;
        const lz = seatZ + (Math.random() - 0.5) * 0.35;
        const wx = st.cx + lx * cos + lz * sin;
        const wz = st.cz - lx * sin + lz * cos;
        px.push(wx);
        py.push(seatY);
        pz.push(wz);
        rot.push(st.yaw + (Math.random() - 0.5) * 0.3);
        sh.push(0.9 + Math.random() * 0.2);
        sw.push(0.88 + Math.random() * 0.24);
        shirt.push(new THREE.Color(SHIRT_COLORS[(Math.random() * SHIRT_COLORS.length) | 0]));
        skins.push(new THREE.Color(SKIN_TONES[(Math.random() * SKIN_TONES.length) | 0]));
        aPhase.push(Math.random() * Math.PI * 2);
        aSpeed.push(2.0 + Math.random() * 2.4);
        aAmp.push(0.014 + Math.random() * 0.042);
        aTheta.push(Math.atan2(wz, wx));
      }
    }
  }

  const count = shirt.length;
  const fPhase = new Float32Array(aPhase);
  const fSpeed = new Float32Array(aSpeed);
  const fAmp = new Float32Array(aAmp);
  const fTheta = new Float32Array(aTheta);

  const attach = (geo: THREE.BufferGeometry): void => {
    geo.setAttribute("aPhase", new THREE.InstancedBufferAttribute(fPhase, 1));
    geo.setAttribute("aSpeed", new THREE.InstancedBufferAttribute(fSpeed, 1));
    geo.setAttribute("aAmp", new THREE.InstancedBufferAttribute(fAmp, 1));
    geo.setAttribute("aTheta", new THREE.InstancedBufferAttribute(fTheta, 1));
  };

  const makeMaterial = (): THREE.MeshLambertMaterial => {
    const mat = new THREE.MeshLambertMaterial({ color: 0xffffff });
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uTime = time;
      shader.vertexShader = shader.vertexShader
        .replace(
          "#include <common>",
          `#include <common>
          uniform float uTime;
          attribute float aPhase;
          attribute float aSpeed;
          attribute float aAmp;
          attribute float aTheta;`,
        )
        .replace(
          "#include <begin_vertex>",
          `#include <begin_vertex>
          float crowdBounce = sin(uTime * aSpeed + aPhase) * aAmp;
          float crowdWaveSeat = max(0.0, sin(uTime * 1.5 - aTheta * 5.0));
          float crowdWave = pow(crowdWaveSeat, 6.0) * 0.22;
          transformed.y += crowdBounce + crowdWave;
          transformed.x += sin(uTime * 1.25 + aPhase * 1.9) * aAmp * 0.7;`,
        );
    };
    mat.customProgramCacheKey = () => "stadium-crowd";
    return mat;
  };

  const bodyGeo = new THREE.BoxGeometry(0.42, 0.66, 0.26);
  bodyGeo.translate(0, 0.73, 0);
  attach(bodyGeo);
  const headGeo = new THREE.SphereGeometry(0.145, 8, 6);
  headGeo.translate(0, 1.18, 0);
  attach(headGeo);

  const bodyMesh = new THREE.InstancedMesh(bodyGeo, makeMaterial(), count);
  const headMesh = new THREE.InstancedMesh(headGeo, makeMaterial(), count);
  bodyMesh.frustumCulled = false;
  headMesh.frustumCulled = false;

  const dummy = new THREE.Object3D();
  for (let i = 0; i < count; i++) {
    dummy.position.set(px[i], py[i], pz[i]);
    dummy.rotation.set(0, rot[i], 0);
    dummy.scale.set(sw[i], sh[i], sw[i]);
    dummy.updateMatrix();
    bodyMesh.setMatrixAt(i, dummy.matrix);
    headMesh.setMatrixAt(i, dummy.matrix);
    bodyMesh.setColorAt(i, shirt[i]);
    headMesh.setColorAt(i, skins[i]);
  }
  bodyMesh.instanceMatrix.needsUpdate = true;
  headMesh.instanceMatrix.needsUpdate = true;
  if (bodyMesh.instanceColor) bodyMesh.instanceColor.needsUpdate = true;
  if (headMesh.instanceColor) headMesh.instanceColor.needsUpdate = true;

  scene.add(bodyMesh, headMesh);
  return { time };
}

// ---------------------------------------------------------------------------
// LED perimeter boards, corner flags, floodlight towers
// ---------------------------------------------------------------------------

function addLedBoards(scene: THREE.Scene, anisotropy: number): THREE.CanvasTexture {
  const tex = makeLedTexture(anisotropy);
  const mat = new THREE.MeshBasicMaterial({ map: tex, toneMapped: false, side: THREE.DoubleSide });
  const frameMat = new THREE.MeshStandardMaterial({ color: 0x11151d, roughness: 0.6 });

  const addBoard = (
    width: number,
    x: number,
    z: number,
    rotY: number,
    nx: number,
    nz: number,
  ): void => {
    const geo = new THREE.PlaneGeometry(width, 0.95);
    const uv = geo.attributes.uv as THREE.BufferAttribute;
    for (let i = 0; i < uv.count; i++) uv.setX(i, uv.getX(i) * (width / 22));
    uv.needsUpdate = true;
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(x + nx * 0.07, 0.5, z + nz * 0.07);
    mesh.rotation.y = rotY;
    scene.add(mesh);

    const housing = new THREE.Mesh(new THREE.BoxGeometry(width + 0.35, 1.1, 0.14), frameMat);
    housing.position.set(x, 0.55, z);
    housing.rotation.y = rotY;
    scene.add(housing);
  };

  const zSide = PITCH.halfWidth + 4.3;
  addBoard(104, 0, zSide, Math.PI, 0, -1); // near touchline, faces the pitch
  addBoard(104, 0, -zSide, 0, 0, 1); // far touchline
  const xEnd = PITCH.halfLength + 3.9;
  addBoard(68, xEnd, 0, -Math.PI / 2, -1, 0); // right goal end
  addBoard(68, -xEnd, 0, Math.PI / 2, 1, 0); // left goal end

  return tex;
}

function makeLedTexture(anisotropy: number): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 1024;
  canvas.height = 64;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#060b14";
  ctx.fillRect(0, 0, 1024, 64);

  const ads: Array<{ text: string; bg: string; fg: string }> = [
    { text: "TURF+", bg: "#0f7a3d", fg: "#f4ffe9" },
    { text: "KICKOFF 26", bg: "#e63946", fg: "#ffffff" },
    { text: "VELOCITY", bg: "#121826", fg: "#ffd23f" },
    { text: "PRO CUP", bg: "#1d4ed8", fg: "#ffffff" },
  ];
  const block = 256;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (let i = 0; i < ads.length; i++) {
    const x = i * block;
    ctx.fillStyle = ads[i].bg;
    ctx.fillRect(x + 4, 5, block - 8, 54);
    // Small LED block accents on the ends of each panel.
    ctx.fillStyle = ads[i].fg;
    ctx.globalAlpha = 0.35;
    ctx.fillRect(x + 14, 14, 6, 36);
    ctx.fillRect(x + block - 20, 14, 6, 36);
    ctx.globalAlpha = 1;
    ctx.font = "700 34px system-ui, Arial, sans-serif";
    ctx.fillStyle = ads[i].fg;
    ctx.fillText(ads[i].text, x + block / 2, 33);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = anisotropy;
  return tex;
}

interface FlagRig {
  root: THREE.Group;
  pivot: THREE.Group;
  baseYaw: number;
}

function addCornerFlags(scene: THREE.Scene): FlagRig[] {
  const poleMat = new THREE.MeshStandardMaterial({ color: 0xf2f4f7, roughness: 0.45, metalness: 0.1 });
  const flagMat = new THREE.MeshStandardMaterial({
    color: 0xffd23f,
    roughness: 0.65,
    side: THREE.DoubleSide,
    emissive: 0x3a2a00,
  });
  const stripeMat = new THREE.MeshStandardMaterial({
    color: 0xe63946,
    roughness: 0.65,
    side: THREE.DoubleSide,
    emissive: 0x2a0808,
  });

  const rigs: FlagRig[] = [];
  const L = PITCH.halfLength;
  const W = PITCH.halfWidth;
  const corners: Array<[number, number]> = [
    [L, W],
    [L, -W],
    [-L, W],
    [-L, -W],
  ];

  for (const [x, z] of corners) {
    const root = new THREE.Group();
    root.position.set(x, 0, z);

    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.032, 1.52, 8), poleMat);
    pole.position.y = 0.76;
    pole.castShadow = true;
    root.add(pole);

    const pivot = new THREE.Group();
    pivot.position.y = 1.44;
    root.add(pivot);

    // Triangular referee flag extending along local +X, cloth in the XY plane.
    const cloth = new THREE.BufferGeometry();
    cloth.setAttribute("position", new THREE.Float32BufferAttribute([0, 0.0, 0, 0, -0.32, 0, 0.44, -0.16, 0], 3));
    cloth.setIndex([0, 1, 2]);
    cloth.computeVertexNormals();
    const flag = new THREE.Mesh(cloth, flagMat);
    flag.castShadow = true;
    pivot.add(flag);

    // Thin red centre stripe for a classic linesman flag look.
    const stripe = new THREE.BufferGeometry();
    stripe.setAttribute("position", new THREE.Float32BufferAttribute([0, -0.05, 0.004, 0, -0.27, 0.004, 0.36, -0.16, 0.004], 3));
    stripe.setIndex([0, 1, 2]);
    stripe.computeVertexNormals();
    pivot.add(new THREE.Mesh(stripe, stripeMat));

    const baseYaw = Math.atan2(z, -x);
    pivot.rotation.y = baseYaw;
    scene.add(root);
    rigs.push({ root, pivot, baseYaw });
  }
  return rigs;
}

function addFloodlights(scene: THREE.Scene): void {
  const mastMat = new THREE.MeshStandardMaterial({ color: 0x343d4a, roughness: 0.6, metalness: 0.4 });
  const housingMat = new THREE.MeshStandardMaterial({ color: 0x1a2029, roughness: 0.55, metalness: 0.35 });
  const lampMat = new THREE.MeshBasicMaterial({ color: 0xfff1cf, toneMapped: false });
  const glowMat = new THREE.SpriteMaterial({
    map: makeGlowTexture(),
    color: 0xffedc4,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    opacity: 0.8,
    toneMapped: false,
  });

  const towers: Array<[number, number]> = [
    [66, 50],
    [66, -50],
    [-66, 50],
    [-66, -50],
  ];

  for (const [x, z] of towers) {
    const tower = new THREE.Group();
    tower.position.set(x, 0, z);

    const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 1.15, 32, 8), mastMat);
    mast.position.y = 16;
    tower.add(mast);

    // Lattice collar details near the head.
    for (const cy of [23.5, 27.5, 31]) {
      const ring = new THREE.Mesh(new THREE.CylinderGeometry(0.95, 0.95, 0.28, 8), mastMat);
      ring.position.y = cy;
      tower.add(ring);
    }

    const yaw = Math.atan2(-x, -z);
    const headYaw = new THREE.Group();
    headYaw.position.set(0, 33, 0);
    headYaw.rotation.y = yaw;
    tower.add(headYaw);

    const headPitch = new THREE.Group();
    headPitch.rotation.x = 0.34; // tilt down toward the pitch
    headYaw.add(headPitch);

    const housing = new THREE.Mesh(new THREE.BoxGeometry(10, 4.6, 0.8), housingMat);
    headPitch.add(housing);

    for (let r = 0; r < 2; r++) {
      for (let c = 0; c < 4; c++) {
        const lamp = new THREE.Mesh(new THREE.BoxGeometry(2.05, 1.55, 0.18), lampMat);
        lamp.position.set((c - 1.5) * 2.32, r === 0 ? 1.02 : -1.02, 0.47);
        headPitch.add(lamp);
      }
    }

    const glow = new THREE.Sprite(glowMat);
    glow.scale.set(26, 17, 1);
    glow.position.set(0, 0, 1.6);
    headPitch.add(glow);

    scene.add(tower);
  }
}

// ---------------------------------------------------------------------------
// Goals and nets
// ---------------------------------------------------------------------------

interface NetRig {
  mesh: THREE.Mesh;
  geo: THREE.PlaneGeometry;
  base: Float32Array;
  width: number;
  height: number;
  side: 1 | -1;
  active: boolean;
  t: number;
  amp: number;
  hitY: number;
  hitZ: number;
}

function addGoals(scene: THREE.Scene, anisotropy: number): NetRig[] {
  const rigs: NetRig[] = [];
  for (const side of [1, -1] as const) {
    buildGoal(scene, side, anisotropy, rigs);
  }
  return rigs;
}

function buildGoal(scene: THREE.Scene, side: 1 | -1, anisotropy: number, rigs: NetRig[]): void {
  const { halfLength: L, goalHalfWidth: gw, goalHeight: gh, goalDepth: depth, postRadius: pr } = PITCH;
  const frameMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.35, metalness: 0.1 });
  const gx = side * L;
  const backX = side * (L + depth);

  const addTube = (
    x: number,
    y: number,
    z: number,
    length: number,
    radius: number,
    axis: "x" | "y" | "z",
    castShadow: boolean,
  ): void => {
    const mesh = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, length, 12), frameMat);
    if (axis === "z") mesh.rotation.x = Math.PI / 2;
    if (axis === "x") mesh.rotation.z = Math.PI / 2;
    mesh.position.set(x, y, z);
    mesh.castShadow = castShadow;
    scene.add(mesh);
  };

  // Front frame on the goal line: two posts and the crossbar.
  addTube(gx, gh / 2, gw, gh, pr, "y", true);
  addTube(gx, gh / 2, -gw, gh, pr, "y", true);
  addTube(gx, gh, 0, gw * 2 + pr * 2, pr, "z", true);

  // Lighter back frame, roof bars and ground bars.
  const thin = pr * 0.6;
  addTube(backX, gh / 2, gw, gh, thin, "y", false);
  addTube(backX, gh / 2, -gw, gh, thin, "y", false);
  addTube(backX, gh, 0, gw * 2, thin, "z", false);
  addTube((gx + backX) / 2, gh, gw, depth, thin, "x", false);
  addTube((gx + backX) / 2, gh, -gw, depth, thin, "x", false);
  addTube((gx + backX) / 2, 0.03, gw, depth, thin, "x", false);
  addTube((gx + backX) / 2, 0.03, -gw, depth, thin, "x", false);

  // Static side nets.
  const sideNetMat = new THREE.MeshBasicMaterial({
    map: makeNetTexture(3.5, 3.5, anisotropy),
    transparent: true,
    opacity: 0.9,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  for (const sz of [-1, 1]) {
    const net = new THREE.Mesh(new THREE.PlaneGeometry(depth, gh), sideNetMat);
    net.position.set(side * (L + depth / 2), gh / 2, sz * gw);
    scene.add(net);
  }

  // Static roof net.
  const roofNet = new THREE.Mesh(
    new THREE.PlaneGeometry(depth, gw * 2),
    new THREE.MeshBasicMaterial({
      map: makeNetTexture(3.5, 11, anisotropy),
      transparent: true,
      opacity: 0.9,
      side: THREE.DoubleSide,
      depthWrite: false,
    }),
  );
  roofNet.rotation.x = -Math.PI / 2;
  roofNet.position.set(side * (L + depth / 2), gh, 0);
  scene.add(roofNet);

  // Animated back net.
  const width = gw * 2;
  const geo = new THREE.PlaneGeometry(width, gh, 18, 8);
  const base = (geo.attributes.position.array as Float32Array).slice();
  const mesh = new THREE.Mesh(
    geo,
    new THREE.MeshBasicMaterial({
      map: makeNetTexture(11, 3.5, anisotropy),
      transparent: true,
      opacity: 0.9,
      side: THREE.DoubleSide,
      depthWrite: false,
    }),
  );
  // After rotation.y = PI/2: local X maps to world -Z, local Z maps to world +X.
  mesh.position.set(side * (L + depth), gh / 2, 0);
  mesh.rotation.y = Math.PI / 2;
  scene.add(mesh);

  rigs.push({
    mesh,
    geo,
    base,
    width,
    height: gh,
    side,
    active: false,
    t: 0,
    amp: 0,
    hitY: gh / 2,
    hitZ: 0,
  });
}

function updateNetRig(rig: NetRig, dt: number): void {
  if (!rig.active) return;

  rig.t += dt;
  const finished = rig.t > 2.2;
  const env = finished ? 0 : Math.exp(-5 * rig.t) * Math.cos(14 * rig.t);

  const attr = rig.geo.attributes.position as THREE.BufferAttribute;
  const hw = rig.width / 2;
  const hh = rig.height / 2;

  for (let i = 0; i < attr.count; i++) {
    const lx = rig.base[i * 3];
    const ly = rig.base[i * 3 + 1];
    if (finished) {
      attr.setZ(i, rig.base[i * 3 + 2]);
      continue;
    }
    // World z of the hit point is -lx, so the local offset is lx + hitZ.
    const dz = lx + rig.hitZ;
    const dy = ly + hh - rig.hitY;
    const focus = Math.exp(-(dz * dz) / (2 * 1.3 * 1.3) - (dy * dy) / (2 * 0.8 * 0.8));
    // Keep the edges tied to the frame.
    const fx = Math.cos((lx / hw) * Math.PI * 0.5);
    const fy = Math.cos((ly / hh) * Math.PI * 0.5);
    const shape = Math.max(0, fx * fy) * (0.35 + 0.65 * focus);
    attr.setZ(i, rig.side * rig.amp * env * shape);
  }
  attr.needsUpdate = true;

  if (finished) rig.active = false;
}

// ---------------------------------------------------------------------------
// Turf dust particles
// ---------------------------------------------------------------------------

interface DustSystem {
  spawn(kind: DustKind, x: number, z: number, dirX: number, dirZ: number, power: number): void;
  update(dt: number): void;
}

function createDust(scene: THREE.Scene): DustSystem {
  const MAX = 280;
  const positions = new Float32Array(MAX * 3);
  const colors = new Float32Array(MAX * 4);
  for (let i = 0; i < MAX; i++) positions[i * 3 + 1] = -50;

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geo.setAttribute("color", new THREE.BufferAttribute(colors, 4));
  const mat = new THREE.PointsMaterial({
    size: 0.16,
    map: makeDustTexture(),
    vertexColors: true,
    transparent: true,
    depthWrite: false,
    sizeAttenuation: true,
  });
  const points = new THREE.Points(geo, mat);
  points.frustumCulled = false;
  scene.add(points);

  const vx = new Float32Array(MAX);
  const vy = new Float32Array(MAX);
  const vz = new Float32Array(MAX);
  const px = new Float32Array(MAX);
  const py = new Float32Array(MAX);
  const pz = new Float32Array(MAX);
  const life = new Float32Array(MAX);
  const maxLife = new Float32Array(MAX);
  const cr = new Float32Array(MAX);
  const cg = new Float32Array(MAX);
  const cb = new Float32Array(MAX);
  const ca = new Float32Array(MAX);
  let cursor = 0;

  const spawn = (kind: DustKind, x: number, z: number, dirX: number, dirZ: number, power: number): void => {
    const p = clamp(power, 0, 1.4);
    let count: number;
    let sMin: number;
    let sMax: number;
    let uMin: number;
    let uMax: number;
    let spread: number;
    let alpha: number;
    if (kind === "shot") {
      count = 9 + Math.round(p * 11);
      sMin = 1.4 + p * 1.5;
      sMax = 3.0 + p * 4.2;
      uMin = 0.8;
      uMax = 1.5 + p * 2.4;
      spread = 0.95;
      alpha = 0.55;
    } else if (kind === "sprint") {
      count = 2;
      sMin = 0.5;
      sMax = 1.6;
      uMin = 0.5;
      uMax = 1.1;
      spread = 0.75;
      alpha = 0.32;
    } else {
      count = 9;
      sMin = 1.2;
      sMax = 3.1;
      uMin = 0.6;
      uMax = 1.5;
      spread = 1.5;
      alpha = 0.45;
    }
    const anyDir = Math.hypot(dirX, dirZ) > 1e-4;
    const baseAng = anyDir ? Math.atan2(dirZ, dirX) : Math.random() * Math.PI * 2;
    for (let n = 0; n < count; n++) {
      const i = cursor;
      cursor = (cursor + 1) % MAX;
      const ang = baseAng + (Math.random() - 0.5) * 2 * spread;
      const sp = sMin + Math.random() * (sMax - sMin);
      px[i] = x + (Math.random() - 0.5) * 0.34;
      py[i] = 0.03 + Math.random() * 0.06;
      pz[i] = z + (Math.random() - 0.5) * 0.34;
      vx[i] = Math.cos(ang) * sp;
      vz[i] = Math.sin(ang) * sp;
      vy[i] = uMin + Math.random() * (uMax - uMin);
      maxLife[i] = 0.32 + Math.random() * 0.42;
      life[i] = maxLife[i];
      const grass = Math.random() < 0.62;
      const tone = 0.85 + Math.random() * 0.3;
      if (grass) {
        cr[i] = 0.42 * tone;
        cg[i] = 0.62 * tone;
        cb[i] = 0.26 * tone;
      } else {
        cr[i] = 0.6 * tone;
        cg[i] = 0.5 * tone;
        cb[i] = 0.34 * tone;
      }
      ca[i] = alpha * (0.7 + Math.random() * 0.3);
    }
  };

  const update = (dt: number): void => {
    let touched = false;
    const drag = Math.exp(-1.7 * dt);
    for (let i = 0; i < MAX; i++) {
      if (life[i] <= 0) continue;
      touched = true;
      vy[i] -= 6.5 * dt;
      vx[i] *= drag;
      vz[i] *= drag;
      px[i] += vx[i] * dt;
      py[i] += vy[i] * dt;
      pz[i] += vz[i] * dt;
      if (py[i] < 0.025) {
        py[i] = 0.025;
        vy[i] *= -0.25;
        vx[i] *= 0.55;
        vz[i] *= 0.55;
      }
      life[i] -= dt;
      const k = Math.max(0, life[i] / maxLife[i]);
      positions[i * 3] = px[i];
      positions[i * 3 + 1] = life[i] > 0 ? py[i] : -50;
      positions[i * 3 + 2] = pz[i];
      const fade = Math.pow(k, 0.85);
      colors[i * 4] = cr[i] * fade;
      colors[i * 4 + 1] = cg[i] * fade;
      colors[i * 4 + 2] = cb[i] * fade;
      colors[i * 4 + 3] = ca[i] * fade;
    }
    if (touched) {
      (geo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
      (geo.attributes.color as THREE.BufferAttribute).needsUpdate = true;
    }
  };

  return { spawn, update };
}

// ---------------------------------------------------------------------------
// Procedural textures
// ---------------------------------------------------------------------------

function makePitchTexture(anisotropy: number): THREE.CanvasTexture {
  const PPM = 16; // pixels per metre
  const L = PITCH.halfLength;
  const Wd = PITCH.halfWidth;
  const W = L * 2 * PPM;
  const H = Wd * 2 * PPM;

  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d")!;

  const toX = (x: number): number => (x + L) * PPM;
  const toY = (z: number): number => (z + Wd) * PPM;

  // Grass stripes across the pitch length.
  const stripes = 20;
  const stripeW = W / stripes;
  for (let i = 0; i < stripes; i++) {
    ctx.fillStyle = i % 2 === 0 ? "#3e8e41" : "#357c3a";
    ctx.fillRect(i * stripeW, 0, stripeW + 1, H);
  }

  // White markings.
  ctx.strokeStyle = "rgba(255,255,255,0.95)";
  ctx.fillStyle = "rgba(255,255,255,0.95)";
  const lw = 0.12 * PPM;
  ctx.lineWidth = lw;

  // Boundary line (inset by half a line width) and halfway line.
  ctx.strokeRect(toX(-L) + lw / 2, toY(-Wd) + lw / 2, W - lw, H - lw);
  ctx.beginPath();
  ctx.moveTo(toX(0), toY(-Wd) + lw);
  ctx.lineTo(toX(0), toY(Wd) - lw);
  ctx.stroke();

  // Centre circle and centre spot.
  ctx.beginPath();
  ctx.arc(toX(0), toY(0), 9.15 * PPM, 0, Math.PI * 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(toX(0), toY(0), 0.25 * PPM, 0, Math.PI * 2);
  ctx.fill();

  const paDepth = 16.5;
  const paHalf = 20.16;
  const gaDepth = 5.5;
  const gaHalf = 9.16;

  for (const side of [-1, 1]) {
    const goalX = side * L;

    // Penalty area and goal area.
    const paX0 = Math.min(toX(goalX), toX(goalX - side * paDepth));
    ctx.strokeRect(paX0, toY(-paHalf), paDepth * PPM, paHalf * 2 * PPM);
    const gaX0 = Math.min(toX(goalX), toX(goalX - side * gaDepth));
    ctx.strokeRect(gaX0, toY(-gaHalf), gaDepth * PPM, gaHalf * 2 * PPM);

    // Penalty spot (11 m from the goal line) and the arc outside the box.
    const spotX = goalX - side * 11;
    ctx.beginPath();
    ctx.arc(toX(spotX), toY(0), 0.22 * PPM, 0, Math.PI * 2);
    ctx.fill();

    const paLeft = goalX - side * paDepth; // x of the penalty area's outer edge
    const arcCos = Math.abs(spotX - paLeft) / 9.15;
    const a = Math.acos(Math.min(1, arcCos));
    ctx.beginPath();
    if (side === 1) ctx.arc(toX(spotX), toY(0), 9.15 * PPM, Math.PI - a, Math.PI + a);
    else ctx.arc(toX(spotX), toY(0), 9.15 * PPM, -a, a);
    ctx.stroke();

    // Corner arcs (1 m radius).
    for (const sz of [-1, 1]) {
      const ax = side > 0 ? Math.PI : 0;
      const az = sz > 0 ? -Math.PI / 2 : Math.PI / 2;
      ctx.beginPath();
      ctx.arc(toX(goalX), toY(sz * Wd), 1 * PPM, Math.min(ax, az), Math.max(ax, az));
      ctx.stroke();
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = anisotropy;
  return tex;
}

/**
 * Classic football panel texture: 12 black pentagons at the vertices of an
 * icosahedron (a truncated icosahedron layout) on a white ball, with soft
 * seam rings around each pentagon. Equirectangular mapping around the sphere.
 */
function makeBallTexture(anisotropy: number): THREE.CanvasTexture {
  const W = 1024;
  const H = 512;
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d")!;

  // White leather base with a very light vertical shade for depth.
  const g = ctx.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, "#ffffff");
  g.addColorStop(0.5, "#f4f5f3");
  g.addColorStop(1, "#eceeeb");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);

  const phi = (1 + Math.sqrt(5)) / 2;
  const verts: Array<[number, number, number]> = [
    [0, 1, phi], [0, -1, phi], [0, 1, -phi], [0, -1, -phi],
    [1, phi, 0], [-1, phi, 0], [1, -phi, 0], [-1, -phi, 0],
    [phi, 0, 1], [-phi, 0, 1], [phi, 0, -1], [-phi, 0, -1],
  ];

  // Pentagon centre radius in canvas pixels (vertical direction).
  const R = 50;

  // Soft seam rings (hint of the white hexagon panels).
  ctx.lineWidth = 4;
  ctx.strokeStyle = "rgba(70, 78, 90, 0.30)";
  for (const v of verts) {
    const len = Math.hypot(v[0], v[1], v[2]);
    const nx = v[0] / len, ny = v[1] / len, nz = v[2] / len;
    const theta = Math.acos(clamp(ny, -1, 1));
    const sinT = Math.max(0.2, Math.sin(theta));
    const px = (0.5 + Math.atan2(nz, nx) / (Math.PI * 2)) * W;
    const py = (theta / Math.PI) * H;
    for (const dx of [-W, 0, W]) {
      ctx.beginPath();
      ctx.ellipse(px + dx, py, (R * 1.72) / sinT, R * 1.72, 0, 0, Math.PI * 2);
      ctx.stroke();
    }
  }

  // Classic black pentagons.
  ctx.fillStyle = "#15171c";
  ctx.strokeStyle = "#0b0c10";
  ctx.lineWidth = 3;
  for (let vi = 0; vi < verts.length; vi++) {
    const v = verts[vi];
    const len = Math.hypot(v[0], v[1], v[2]);
    const ny = v[1] / len;
    const nz = v[2] / len;
    const nx = v[0] / len;
    const theta = Math.acos(clamp(ny, -1, 1));
    const sinT = Math.max(0.2, Math.sin(theta));
    const px = (0.5 + Math.atan2(nz, nx) / (Math.PI * 2)) * W;
    const py = (theta / Math.PI) * H;
    const rx = R / sinT;
    const rot = vi * 0.7;
    for (const dx of [-W, 0, W]) {
      ctx.beginPath();
      for (let k = 0; k < 5; k++) {
        const a = rot + (k / 5) * Math.PI * 2;
        const ex = px + dx + Math.cos(a) * rx;
        const ey = py + Math.sin(a) * R;
        if (k === 0) ctx.moveTo(ex, ey);
        else ctx.lineTo(ex, ey);
      }
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = anisotropy;
  tex.wrapS = THREE.RepeatWrapping;
  return tex;
}

function makeNetTexture(repeatX: number, repeatY: number, anisotropy: number): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext("2d")!;
  ctx.clearRect(0, 0, 128, 128);

  ctx.strokeStyle = "rgba(245,245,245,0.85)";
  ctx.lineWidth = 3;
  const step = 16;
  for (let i = 0; i <= 128; i += step) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i, 128);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, i);
    ctx.lineTo(128, i);
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = anisotropy;
  return tex;
}

function makeGlowTexture(): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext("2d")!;
  const g = ctx.createRadialGradient(64, 64, 2, 64, 64, 64);
  g.addColorStop(0, "rgba(255,255,255,1)");
  g.addColorStop(0.25, "rgba(255,244,214,0.75)");
  g.addColorStop(0.6, "rgba(255,230,180,0.22)");
  g.addColorStop(1, "rgba(255,220,160,0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function makeDustTexture(): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext("2d")!;
  const g = ctx.createRadialGradient(32, 32, 1, 32, 32, 31);
  g.addColorStop(0, "rgba(255,255,255,0.95)");
  g.addColorStop(0.45, "rgba(255,255,255,0.55)");
  g.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(canvas);
}

function makeBlobTexture(): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext("2d")!;
  const g = ctx.createRadialGradient(64, 64, 4, 64, 64, 62);
  g.addColorStop(0, "rgba(0,0,0,0.72)");
  g.addColorStop(0.45, "rgba(0,0,0,0.5)");
  g.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(canvas);
}

function makeBlobShadow(texture: THREE.Texture, opacity: number): THREE.Mesh {
  const mat = new THREE.MeshBasicMaterial({
    map: texture,
    transparent: true,
    opacity,
    depthWrite: false,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat);
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.y = 0.02;
  mesh.renderOrder = 2;
  return mesh;
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}
