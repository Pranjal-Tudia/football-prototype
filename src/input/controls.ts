/**
 * Keyboard and Gamepad API input.
 * Keyboard: WASD / Arrows move, Shift sprint, Space shoot (hold to charge),
 * Q / E curve left / right, F finesse, V stunning shot, C super cancel,
 * Tab / X skill move, 1 / 2 switch player ID, R reset.
 * Gamepad: left stick move, RB / RT sprint, A shoot, X / B curve,
 * Y stunning, LB finesse, LT super cancel, R3 skill, Start reset,
 * D-pad up / down switch player ID.
 * Shot releases and skill presses are buffered for 150 ms.
 * Touch controls (src/input/touchControls.ts) are merged on top of keyboard
 * and gamepad input.
 */

import type { TouchControls } from "./touchControls";

export interface InputState {
  moveX: number; // +1 = right (screen), -1 = left
  moveZ: number; // +1 = down (toward camera), -1 = up
  sprint: boolean;
  shootDown: boolean;
  shootReleased: boolean; // true only on the step where the shoot button is let go
  shootBuffered: boolean; // a shot release is waiting (up to 150 ms) to be used
  curve: number; // -1 = full left curve, +1 = full right curve
  curveHeld: boolean; // Q or E held (selects the Marseille Turn)
  resetPressed: boolean; // true only on the step where reset is pressed
  finesse: boolean; // F: tighter curve + placement
  stunning: boolean; // V: longer wind-up, higher velocity + dip
  superCancel: boolean; // C: unlock manual control immediately
  skillBuffered: boolean; // a skill move press is waiting (up to 150 ms)
  playerSwitch: 0 | 1 | null; // 1 / 2 pressed this step
}

const CURVE_RATE = 2.2; // curve units added per second of holding Q / E
const STICK_DEADZONE = 0.18;
const TRIGGER_THRESHOLD = 0.5;
const BUFFER_TIME = 0.15; // 150 ms input buffer

export class Controls {
  private readonly keys = new Set<string>();
  private shootWasDown = false;
  private resetWasDown = false;
  private skillWasDown = false;
  private switch1WasDown = false;
  private switch2WasDown = false;
  private curveValue = 0;
  private shootBuffer = 0;
  private skillBuffer = 0;
  private finesseState = false;
  private stunningState = false;
  private readonly touch: TouchControls | null;

  constructor(target: Window = window, touch: TouchControls | null = null) {
    this.touch = touch;
    target.addEventListener("keydown", this.onKeyDown);
    target.addEventListener("keyup", this.onKeyUp);
    target.addEventListener("blur", this.onBlur);
  }

  poll(dt: number): InputState {
    const k = this.keys;
    const pad = getPrimaryGamepad();

    // Movement: keyboard plus left stick.
    let moveX = (k.has("KeyD") || k.has("ArrowRight") ? 1 : 0) - (k.has("KeyA") || k.has("ArrowLeft") ? 1 : 0);
    let moveZ = (k.has("KeyS") || k.has("ArrowDown") ? 1 : 0) - (k.has("KeyW") || k.has("ArrowUp") ? 1 : 0);

    let shootHeld = k.has("Space");
    let sprint = k.has("ShiftLeft") || k.has("ShiftRight");
    let curveLeft = k.has("KeyQ");
    let curveRight = k.has("KeyE");
    let resetHeld = k.has("KeyR");
    let finesse = k.has("KeyF");
    let stunning = k.has("KeyV");
    let superCancel = k.has("KeyC");
    let skillHeld = k.has("Tab") || k.has("KeyX");
    let switch1 = k.has("Digit1");
    let switch2 = k.has("Digit2");

    if (pad) {
      const sx = pad.axes[0] ?? 0;
      const sy = pad.axes[1] ?? 0;
      if (Math.abs(sx) > STICK_DEADZONE) moveX += sx;
      if (Math.abs(sy) > STICK_DEADZONE) moveZ += sy;

      const pressed = (i: number): boolean => pad.buttons[i]?.pressed ?? false;
      shootHeld = shootHeld || pressed(0); // A / Cross
      sprint = sprint || pressed(5) || pressed(7) || (pad.buttons[7]?.value ?? 0) > TRIGGER_THRESHOLD;
      curveRight = curveRight || pressed(1); // B / Circle
      curveLeft = curveLeft || pressed(2); // X / Square
      resetHeld = resetHeld || pressed(9); // Start
      stunning = stunning || pressed(3); // Y / Triangle
      finesse = finesse || pressed(4); // LB / L1
      superCancel = superCancel || pressed(6); // LT / L2
      skillHeld = skillHeld || pressed(10); // R3
      switch1 = switch1 || pressed(12); // D-pad up
      switch2 = switch2 || pressed(13); // D-pad down
    }

    // Touch controls (eFootball Mobile UI).
    let touchShoot = false;
    let touchCurve = 0;
    if (this.touch !== null) {
      const ts = this.touch.pollState();
      if (ts.moveX !== 0 || ts.moveZ !== 0) {
        moveX += ts.moveX;
        moveZ += ts.moveZ;
      }
      shootHeld = shootHeld || ts.shootDown;
      sprint = sprint || ts.sprint;
      touchShoot = ts.shootDown;
      touchCurve = ts.curve;
    }

    // Limit the movement vector to length 1.
    const len = Math.hypot(moveX, moveZ);
    if (len > 1) {
      moveX /= len;
      moveZ /= len;
    }

    const shootDown = shootHeld;
    const shootReleased = this.shootWasDown && !shootDown;
    if (shootReleased) this.shootBuffer = BUFFER_TIME;
    else this.shootBuffer = Math.max(0, this.shootBuffer - dt);
    this.shootWasDown = shootDown;

    // Skill moves fire on the press edge and stay buffered for 150 ms.
    const skillPressed = skillHeld && !this.skillWasDown;
    if (skillPressed) this.skillBuffer = BUFFER_TIME;
    else this.skillBuffer = Math.max(0, this.skillBuffer - dt);
    this.skillWasDown = skillHeld;
    if (this.touch !== null && this.touch.takeSkillPress()) this.skillBuffer = BUFFER_TIME;

    // Live player ID switch: Digit1 -> 0, Digit2 -> 1.
    let playerSwitch: 0 | 1 | null = null;
    const sw1Pressed = switch1 && !this.switch1WasDown;
    const sw2Pressed = switch2 && !this.switch2WasDown;
    this.switch1WasDown = switch1;
    this.switch2WasDown = switch2;
    if (sw1Pressed) playerSwitch = 0;
    else if (sw2Pressed) playerSwitch = 1;
    if (playerSwitch === null && this.touch !== null) {
      const sw = this.touch.takeSwitchPress();
      if (sw !== null) playerSwitch = sw;
    }

    const resetPressed = resetHeld && !this.resetWasDown;
    this.resetWasDown = resetHeld;

    // Curve while shooting: Q / E adds curve over time, touch drag sets it directly.
    if (shootDown) {
      if (touchShoot) {
        this.curveValue = clamp(touchCurve, -1, 1);
      } else {
        const dir = (curveRight ? 1 : 0) - (curveLeft ? 1 : 0);
        this.curveValue = clamp(this.curveValue + dir * CURVE_RATE * dt, -1, 1);
      }
    }
    const curve = this.curveValue;
    if (!shootDown) this.curveValue = 0;

    this.finesseState = finesse;
    this.stunningState = stunning;

    return {
      moveX,
      moveZ,
      sprint,
      shootDown,
      shootReleased,
      shootBuffered: this.shootBuffer > 0,
      curve,
      curveHeld: curveLeft || curveRight,
      resetPressed,
      finesse,
      stunning,
      superCancel,
      skillBuffered: this.skillBuffer > 0,
      playerSwitch,
    };
  }

  /** Curve value while a shot is charged (-1 left .. +1 right), for the HUD. */
  get curveDisplay(): number {
    return this.curveValue;
  }

  /** True while the finesse modifier (F) is held, for the HUD. */
  get finesseHeld(): boolean {
    return this.finesseState;
  }

  /** True while the stunning shot modifier (V) is held, for the HUD. */
  get stunningHeld(): boolean {
    return this.stunningState;
  }

  consumeShootBuffer(): void {
    this.shootBuffer = 0;
  }

  consumeSkillBuffer(): void {
    this.skillBuffer = 0;
  }

  dispose(): void {
    window.removeEventListener("keydown", this.onKeyDown);
    window.removeEventListener("keyup", this.onKeyUp);
    window.removeEventListener("blur", this.onBlur);
  }

  private readonly onKeyDown = (e: KeyboardEvent): void => {
    if (PREVENT_KEYS.has(e.code)) e.preventDefault();
    this.keys.add(e.code);
  };

  private readonly onKeyUp = (e: KeyboardEvent): void => {
    this.keys.delete(e.code);
  };

  private readonly onBlur = (): void => {
    this.keys.clear();
  };
}

const PREVENT_KEYS = new Set([
  "Space",
  "Tab",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
]);

function getPrimaryGamepad(): Gamepad | null {
  if (!navigator.getGamepads) return null;
  const pads = navigator.getGamepads();
  for (const pad of pads) {
    if (pad && pad.connected) return pad;
  }
  return null;
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}
