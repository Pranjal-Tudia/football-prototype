/**
 * Independent 3D ball physics. No rendering code lives here.
 * Axes: X = pitch length, Y = up, Z = pitch width.
 * Units: metres, seconds, radians.
 */

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface BallState {
  pos: Vec3;
  vel: Vec3;
  spin: Vec3; // angular velocity in rad/s (world axes)
}

export interface NetHit {
  side: 1 | -1;
  point: Vec3;
  speed: number;
}

export interface BallEvents {
  goal: 1 | -1 | null;
  netHits: NetHit[];
}

/** Regulation pitch and goal dimensions (metres). */
export const PITCH = {
  halfLength: 52.5,
  halfWidth: 34,
  goalHalfWidth: 3.66,
  goalHeight: 2.44,
  goalDepth: 2.0,
  postRadius: 0.06,
  wallX: 58, // soft barrier behind the goal lines, keeps the ball in play
  wallZ: 38, // soft barrier behind the touchlines
} as const;

/** Ball tuning constants (FIFA size 5 ball). */
export const BALL = {
  radius: 0.11,
  gravity: 9.81,
  drag: 0.0115, // air drag coefficient: a = -drag * |v| * v
  magnus: 0.007, // Magnus coefficient: a = magnus * (spin x vel)
  spinDecay: 0.045, // spin loss per second in the air
  bounce: 0.55, // restitution against the grass
  friction: 0.4, // ground friction coefficient
  rollDecel: 0.35, // rolling resistance for a ball on the grass (m/s^2)
  postBounce: 0.62, // restitution against posts and crossbar
  netBounce: 0.12, // restitution of the nets
  wallBounce: 0.35, // restitution of the soft stadium barrier
  maxTouchDv: 16, // largest speed change one dribble touch can apply (m/s)
} as const;

export function createBall(): BallState {
  return {
    pos: { x: 0, y: BALL.radius, z: 0 },
    vel: { x: 0, y: 0, z: 0 },
    spin: { x: 0, y: 0, z: 0 },
  };
}

export function resetBall(ball: BallState): void {
  ball.pos.x = 0;
  ball.pos.y = BALL.radius;
  ball.pos.z = 0;
  ball.vel.x = 0;
  ball.vel.y = 0;
  ball.vel.z = 0;
  ball.spin.x = 0;
  ball.spin.y = 0;
  ball.spin.z = 0;
}

/**
 * A clean strike: set the velocity directly, apply side spin around the Y axis
 * and optional topspin (rad/s). Topspin tilts the spin axis so Magnus pushes
 * the ball down for a dipping shot.
 */
export function kickBall(
  ball: BallState,
  vx: number,
  vy: number,
  vz: number,
  spinY: number,
  topspin = 0,
): void {
  ball.vel.x = vx;
  ball.vel.y = vy;
  ball.vel.z = vz;
  let sx = 0;
  let sz = 0;
  const len = Math.hypot(vx, vz);
  if (topspin !== 0 && len > 1e-6) {
    // Spin axis along (dz, 0, -dx): Magnus acceleration points down.
    sx = (topspin * vz) / len;
    sz = (-topspin * vx) / len;
  }
  ball.spin.x = sx;
  ball.spin.y = spinY;
  ball.spin.z = sz;
}

/** Add a horizontal velocity change to the ball (a foot touch on the ball). */
export function applyBallDv(ball: BallState, dvx: number, dvz: number): void {
  ball.vel.x += dvx;
  ball.vel.z += dvz;
}

/**
 * A dribble touch: change the horizontal velocity to hit a target speed
 * along the push direction. The change is limited so a touch is never a glue.
 */
export function applyTouch(
  ball: BallState,
  dirX: number,
  dirZ: number,
  speed: number,
  maxDv: number = BALL.maxTouchDv,
): void {
  let dvx = dirX * speed - ball.vel.x;
  let dvz = dirZ * speed - ball.vel.z;
  const dv = Math.hypot(dvx, dvz);
  if (dv > maxDv) {
    const k = maxDv / dv;
    dvx *= k;
    dvz *= k;
  }
  applyBallDv(ball, dvx, dvz);
}

/** Advance the ball by one fixed physics step. */
export function stepBall(ball: BallState, dt: number): BallEvents {
  const events: BallEvents = { goal: null, netHits: [] };
  const { pos, vel, spin } = ball;
  const r = BALL.radius;

  // 1. Forces: gravity, air drag and Magnus (spin x velocity).
  vel.y -= BALL.gravity * dt;

  const speed = Math.hypot(vel.x, vel.y, vel.z);
  if (speed > 1e-6) {
    const dragK = BALL.drag * speed * dt;
    vel.x -= vel.x * dragK;
    vel.y -= vel.y * dragK;
    vel.z -= vel.z * dragK;
  }

  // Magnus acceleration: a = k * (w x v)
  const mx = spin.y * vel.z - spin.z * vel.y;
  const my = spin.z * vel.x - spin.x * vel.z;
  const mz = spin.x * vel.y - spin.y * vel.x;
  vel.x += BALL.magnus * mx * dt;
  vel.y += BALL.magnus * my * dt;
  vel.z += BALL.magnus * mz * dt;

  // Spin slowly decays while the ball is in the air.
  const spinDecay = Math.max(0, 1 - BALL.spinDecay * dt);
  spin.x *= spinDecay;
  spin.y *= spinDecay;
  spin.z *= spinDecay;

  // 2. Integrate position.
  pos.x += vel.x * dt;
  pos.y += vel.y * dt;
  pos.z += vel.z * dt;

  // 3. Ground contact: bounce, friction and rolling.
  if (pos.y <= r) resolveGround(ball, dt);

  // 4. Frame (posts, crossbar) and net collisions.
  if (Math.abs(pos.x) > PITCH.halfLength - 2.5) resolveGoalFrame(ball);
  resolveGoalNet(ball, events);

  // 5. Goal: the whole ball is over the line, under the bar, between the posts.
  if (events.goal === null && pos.y < PITCH.goalHeight && Math.abs(pos.z) < PITCH.goalHalfWidth) {
    if (pos.x > PITCH.halfLength + r) events.goal = 1;
    else if (pos.x < -(PITCH.halfLength + r)) events.goal = -1;
  }

  // 6. Soft stadium barrier so the ball stays in play.
  resolveWalls(ball);

  return events;
}

function resolveGround(ball: BallState, dt: number): void {
  const { pos, vel, spin } = ball;
  const r = BALL.radius;
  pos.y = r;

  if (vel.y < -0.8) {
    // Bounce: reverse the normal velocity, then let friction reduce the contact slip.
    const jn = -(1 + BALL.bounce) * vel.y;
    vel.y += jn;

    // Velocity of the contact point on the ground: v + w x (0, -r, 0)
    const slipX = vel.x + r * spin.z;
    const slipZ = vel.z - r * spin.x;
    const slip = Math.hypot(slipX, slipZ);
    if (slip > 1e-4) {
      const dv = Math.min(slip, BALL.friction * jn);
      const dvx = (-slipX / slip) * dv;
      const dvz = (-slipZ / slip) * dv;
      vel.x += dvx;
      vel.z += dvz;
      // Angular impulse from the same friction, for a solid sphere: dw = (3 / 2r) * (0,-r,0) x dv
      const k = 3 / (2 * r);
      spin.x += -k * dvz;
      spin.z += k * dvx;
    }
  } else {
    // Rolling or resting on the grass.
    vel.y = 0;
    const sp = Math.hypot(vel.x, vel.z);
    if (sp > 1e-4) {
      const k = Math.max(0, sp - BALL.rollDecel * dt) / sp;
      vel.x *= k;
      vel.z *= k;
    } else {
      vel.x = 0;
      vel.z = 0;
    }
    // Rolling without slipping: w = (y_hat x v) / r = (vz / r, 0, -vx / r)
    spin.x = vel.z / r;
    spin.z = -vel.x / r;
    spin.y *= Math.max(0, 1 - 3 * dt); // side spin scrubs off on the grass
  }
}

/** Sphere against a frame tube: closest point on the tube axis is given. */
function collideWithTube(
  ball: BallState,
  px: number,
  py: number,
  pz: number,
  tubeRadius: number,
  restitution: number,
): void {
  const { pos, vel } = ball;
  const dx = pos.x - px;
  const dy = pos.y - py;
  const dz = pos.z - pz;
  const minD = BALL.radius + tubeRadius;
  const d2 = dx * dx + dy * dy + dz * dz;
  if (d2 >= minD * minD || d2 < 1e-12) return;

  const d = Math.sqrt(d2);
  const nx = dx / d;
  const ny = dy / d;
  const nz = dz / d;

  // Push the ball out of the tube.
  pos.x = px + nx * minD;
  pos.y = py + ny * minD;
  pos.z = pz + nz * minD;

  // Reflect the velocity component into the tube.
  const vn = vel.x * nx + vel.y * ny + vel.z * nz;
  if (vn < 0) {
    const j = -(1 + restitution) * vn;
    vel.x += j * nx;
    vel.y += j * ny;
    vel.z += j * nz;
  }
}

function resolveGoalFrame(ball: BallState): void {
  const { halfLength: L, goalHalfWidth: gw, goalHeight: gh, postRadius: pr } = PITCH;
  const { pos } = ball;
  const side = pos.x >= 0 ? 1 : -1;
  const gx = side * L;

  // Two vertical posts: closest point on each post axis.
  for (const sz of [-1, 1]) {
    const py = clamp(pos.y, 0, gh);
    collideWithTube(ball, gx, py, sz * gw, pr, BALL.postBounce);
  }

  // Crossbar: runs along Z between the posts.
  const cz = clamp(pos.z, -gw, gw);
  collideWithTube(ball, gx, gh, cz, pr, BALL.postBounce);
}

function resolveGoalNet(ball: BallState, events: BallEvents): void {
  const { halfLength: L, goalHalfWidth: gw, goalHeight: gh, goalDepth: depth } = PITCH;
  const { pos, vel, spin } = ball;
  const r = BALL.radius;
  const side: 1 | -1 = pos.x >= 0 ? 1 : -1;
  const sx = side * pos.x; // how far past the centre toward this goal

  // The goal "box" behind the line that holds the nets.
  if (sx <= L || sx >= L + depth || Math.abs(pos.z) >= gw || pos.y >= gh + r) return;

  if (pos.y >= gh) {
    // Ball on top of the goal: bounce off the roof net from above.
    if (vel.y < 0) {
      pos.y = gh + r;
      recordNetHit(events, side, pos, vel);
      vel.y = -vel.y * BALL.netBounce;
      vel.x *= 0.5;
      vel.z *= 0.5;
    }
    return;
  }

  // Back net.
  const backX = L + depth - r;
  if (sx > backX) {
    pos.x = side * backX;
    if (side * vel.x > 0) {
      recordNetHit(events, side, pos, vel);
      vel.x = -vel.x * BALL.netBounce;
      vel.y *= 0.4;
      vel.z *= 0.4;
      spin.x *= 0.3;
      spin.y *= 0.3;
      spin.z *= 0.3;
    }
  }

  // Side nets.
  const zMax = gw - r;
  if (pos.z > zMax) {
    pos.z = zMax;
    if (vel.z > 0) {
      recordNetHit(events, side, pos, vel);
      vel.z = -vel.z * BALL.netBounce;
      vel.x *= 0.5;
    }
  } else if (pos.z < -zMax) {
    pos.z = -zMax;
    if (vel.z < 0) {
      recordNetHit(events, side, pos, vel);
      vel.z = -vel.z * BALL.netBounce;
      vel.x *= 0.5;
    }
  }

  // Roof net from below.
  const yMax = gh - r;
  if (pos.y > yMax) {
    pos.y = yMax;
    if (vel.y > 0) {
      recordNetHit(events, side, pos, vel);
      vel.y = -vel.y * BALL.netBounce;
      vel.x *= 0.6;
      vel.z *= 0.6;
    }
  }
}

function recordNetHit(events: BallEvents, side: 1 | -1, pos: Vec3, vel: Vec3): void {
  const speed = Math.hypot(vel.x, vel.y, vel.z);
  if (speed > 0.8) {
    events.netHits.push({ side, point: { x: pos.x, y: pos.y, z: pos.z }, speed });
  }
}

function resolveWalls(ball: BallState): void {
  const { pos, vel } = ball;
  const r = BALL.radius;

  const limX = PITCH.wallX - r;
  if (pos.x > limX) {
    pos.x = limX;
    if (vel.x > 0) vel.x = -vel.x * BALL.wallBounce;
  } else if (pos.x < -limX) {
    pos.x = -limX;
    if (vel.x < 0) vel.x = -vel.x * BALL.wallBounce;
  }

  const limZ = PITCH.wallZ - r;
  if (pos.z > limZ) {
    pos.z = limZ;
    if (vel.z > 0) vel.z = -vel.z * BALL.wallBounce;
  } else if (pos.z < -limZ) {
    pos.z = -limZ;
    if (vel.z < 0) vel.z = -vel.z * BALL.wallBounce;
  }
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}
