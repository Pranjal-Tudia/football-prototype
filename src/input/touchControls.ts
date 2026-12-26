/**
 * eFootball Mobile-style touch controls.
 * Left side: floating virtual analog joystick (appears where the thumb lands).
 * Right side: SHOOT (hold to charge, drag left / right for curve),
 * SPRINT (hold), SKILL (tap) and switch buttons 1 / 2.
 * The UI appears automatically on touch devices and can be toggled on PC
 * with the "Touch UI" button.
 */

export interface TouchState {
  moveX: number;
  moveZ: number;
  sprint: boolean;
  shootDown: boolean;
  curve: number; // -1 = left curve, +1 = right curve
}

const DEADZONE = 0.16;
const CURVE_DRAG_MIN = 46; // pixels of drag for full curve (on small screens)

export class TouchControls {
  private on = false;

  // Live state
  private moveX = 0;
  private moveZ = 0;
  private sprint = false;
  private shootDown = false;
  private curve = 0;

  // Latched presses (so quick taps are never missed between frames)
  private skillQueued = false;
  private switchQueued: 0 | 1 | null = null;

  // DOM
  private readonly root: HTMLDivElement;
  private readonly base: HTMLDivElement;
  private readonly knob: HTMLDivElement;
  private readonly btnShoot: HTMLButtonElement;
  private readonly btnSprint: HTMLButtonElement;
  private readonly btnSkill: HTMLButtonElement;
  private readonly btnSw1: HTMLButtonElement;
  private readonly btnSw2: HTMLButtonElement;
  private readonly toggle: HTMLButtonElement | null;

  // Pointers
  private joyId: number | null = null;
  private joyOx = 0;
  private joyOy = 0;
  private joyRadius = 52;
  private shootId: number | null = null;
  private shootStartX = 0;
  private sprintId: number | null = null;

  constructor() {
    this.root = document.createElement("div");
    this.root.id = "touch-ui";
    this.root.innerHTML = `
      <div class="joy-zone" id="joy-zone">
        <div class="joy-base" id="joy-base"><div class="joy-knob" id="joy-knob"></div></div>
      </div>
      <div class="touch-buttons">
        <button type="button" class="tbtn tbtn-sw" id="tbtn-sw1">1</button>
        <button type="button" class="tbtn tbtn-sw" id="tbtn-sw2">2</button>
        <button type="button" class="tbtn tbtn-skill" id="tbtn-skill">SKILL</button>
        <button type="button" class="tbtn tbtn-sprint" id="tbtn-sprint">SPRINT</button>
        <button type="button" class="tbtn tbtn-shoot" id="tbtn-shoot">SHOOT</button>
      </div>
    `;
    document.body.appendChild(this.root);

    const zone = this.root.querySelector("#joy-zone") as HTMLDivElement;
    this.base = this.root.querySelector("#joy-base") as HTMLDivElement;
    this.knob = this.root.querySelector("#joy-knob") as HTMLDivElement;
    this.btnShoot = this.root.querySelector("#tbtn-shoot") as HTMLButtonElement;
    this.btnSprint = this.root.querySelector("#tbtn-sprint") as HTMLButtonElement;
    this.btnSkill = this.root.querySelector("#tbtn-skill") as HTMLButtonElement;
    this.btnSw1 = this.root.querySelector("#tbtn-sw1") as HTMLButtonElement;
    this.btnSw2 = this.root.querySelector("#tbtn-sw2") as HTMLButtonElement;

    this.toggle = document.getElementById("touch-toggle") as HTMLButtonElement | null;
    if (this.toggle) {
      this.toggle.addEventListener("click", () => this.setEnabled(!this.on));
    }

    // --- Joystick ---
    zone.addEventListener("pointerdown", (e) => {
      if (!this.on || this.joyId !== null) return;
      e.preventDefault();
      this.joyId = e.pointerId;
      capture(zone, e.pointerId);
      this.joyOx = e.clientX;
      this.joyOy = e.clientY;
      this.joyRadius = Math.max(38, Math.min(58, Math.min(window.innerWidth, window.innerHeight) * 0.085));
      this.base.style.left = `${this.joyOx}px`;
      this.base.style.top = `${this.joyOy}px`;
      this.knob.style.transform = "translate(-50%, -50%)";
      this.base.classList.add("active");
    });
    zone.addEventListener("pointermove", (e) => {
      if (e.pointerId !== this.joyId) return;
      e.preventDefault();
      let dx = e.clientX - this.joyOx;
      let dy = e.clientY - this.joyOy;
      const len = Math.hypot(dx, dy);
      if (len > this.joyRadius) {
        dx *= this.joyRadius / len;
        dy *= this.joyRadius / len;
      }
      this.knob.style.transform = `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px))`;
      let nx = dx / this.joyRadius;
      let ny = dy / this.joyRadius;
      const mag = Math.hypot(nx, ny);
      if (mag < DEADZONE) {
        nx = 0;
        ny = 0;
      } else {
        // Rescale so the control reaches full speed just outside the deadzone.
        const k = (mag - DEADZONE) / (mag * (1 - DEADZONE));
        nx *= k;
        ny *= k;
      }
      this.moveX = nx;
      this.moveZ = ny;
    });
    const endJoy = (e: PointerEvent): void => {
      if (e.pointerId !== this.joyId) return;
      this.joyId = null;
      this.moveX = 0;
      this.moveZ = 0;
      this.base.classList.remove("active");
    };
    zone.addEventListener("pointerup", endJoy);
    zone.addEventListener("pointercancel", endJoy);
    zone.addEventListener("lostpointercapture", endJoy);

    // --- Shoot (hold to charge, drag left / right for curve) ---
    this.btnShoot.addEventListener("pointerdown", (e) => {
      if (!this.on || this.shootId !== null) return;
      e.preventDefault();
      this.shootId = e.pointerId;
      capture(this.btnShoot, e.pointerId);
      this.shootStartX = e.clientX;
      this.shootDown = true;
      this.curve = 0;
      this.btnShoot.classList.add("pressed");
    });
    this.btnShoot.addEventListener("pointermove", (e) => {
      if (e.pointerId !== this.shootId) return;
      const dragPx = Math.max(CURVE_DRAG_MIN, window.innerWidth * 0.07);
      this.curve = clamp((e.clientX - this.shootStartX) / dragPx, -1, 1);
    });
    const endShoot = (e: PointerEvent): void => {
      if (e.pointerId !== this.shootId) return;
      this.shootId = null;
      this.shootDown = false;
      this.curve = 0;
      this.btnShoot.classList.remove("pressed");
    };
    this.btnShoot.addEventListener("pointerup", endShoot);
    this.btnShoot.addEventListener("pointercancel", endShoot);
    this.btnShoot.addEventListener("lostpointercapture", endShoot);

    // --- Sprint (hold) ---
    this.btnSprint.addEventListener("pointerdown", (e) => {
      if (!this.on) return;
      e.preventDefault();
      this.sprintId = e.pointerId;
      capture(this.btnSprint, e.pointerId);
      this.sprint = true;
      this.btnSprint.classList.add("pressed");
    });
    const endSprint = (e: PointerEvent): void => {
      if (e.pointerId !== this.sprintId) return;
      this.sprintId = null;
      this.sprint = false;
      this.btnSprint.classList.remove("pressed");
    };
    this.btnSprint.addEventListener("pointerup", endSprint);
    this.btnSprint.addEventListener("pointercancel", endSprint);
    this.btnSprint.addEventListener("lostpointercapture", endSprint);

    // --- Skill (tap, latched) ---
    this.btnSkill.addEventListener("pointerdown", (e) => {
      if (!this.on) return;
      e.preventDefault();
      this.skillQueued = true;
      this.btnSkill.classList.add("pressed");
    });
    const releaseSkill = (): void => this.btnSkill.classList.remove("pressed");
    this.btnSkill.addEventListener("pointerup", releaseSkill);
    this.btnSkill.addEventListener("pointercancel", releaseSkill);

    // --- Switch player 1 / 2 (tap, latched) ---
    this.btnSw1.addEventListener("pointerdown", (e) => {
      if (!this.on) return;
      e.preventDefault();
      this.switchQueued = 0;
      this.btnSw1.classList.add("pressed");
    });
    this.btnSw2.addEventListener("pointerdown", (e) => {
      if (!this.on) return;
      e.preventDefault();
      this.switchQueued = 1;
      this.btnSw2.classList.add("pressed");
    });
    const releaseSwitch = (e: Event): void => {
      (e.currentTarget as HTMLElement).classList.remove("pressed");
    };
    for (const b of [this.btnSw1, this.btnSw2]) {
      b.addEventListener("pointerup", releaseSwitch);
      b.addEventListener("pointercancel", releaseSwitch);
    }

    // Stop the browser from scrolling / zooming while controls are used.
    this.root.addEventListener("contextmenu", (e) => e.preventDefault());

    // Show automatically on touch devices (coarse primary pointer).
    const mq = (q: string): boolean => (window.matchMedia ? window.matchMedia(q).matches : false);
    const touchDevice =
      mq("(pointer: coarse)") ||
      ((navigator.maxTouchPoints ?? 0) > 0 && mq("(hover: none)"));
    this.setEnabled(touchDevice);
  }

  get enabled(): boolean {
    return this.on;
  }

  setEnabled(value: boolean): void {
    this.on = value;
    this.root.classList.toggle("on", value);
    document.body.classList.toggle("touch-on", value);
    if (this.toggle) {
      this.toggle.textContent = value ? "Touch UI: On" : "Touch UI: Off";
      this.toggle.classList.toggle("on", value);
    }
    // Clear all held inputs when the UI goes away.
    this.moveX = 0;
    this.moveZ = 0;
    this.sprint = false;
    this.shootDown = false;
    this.curve = 0;
    this.skillQueued = false;
    this.switchQueued = null;
    this.joyId = null;
    this.shootId = null;
    this.sprintId = null;
    this.base.classList.remove("active");
    for (const b of [this.btnShoot, this.btnSprint, this.btnSkill, this.btnSw1, this.btnSw2]) {
      b.classList.remove("pressed");
    }
  }

  /** Current analog / button state (zeros when disabled). */
  pollState(): TouchState {
    if (!this.on) return { moveX: 0, moveZ: 0, sprint: false, shootDown: false, curve: 0 };
    return {
      moveX: this.moveX,
      moveZ: this.moveZ,
      sprint: this.sprint,
      shootDown: this.shootDown,
      curve: this.curve,
    };
  }

  /** True once after the skill button was tapped. */
  takeSkillPress(): boolean {
    if (!this.skillQueued) return false;
    this.skillQueued = false;
    return true;
  }

  /** 0 or 1 once after a switch button was tapped, else null. */
  takeSwitchPress(): 0 | 1 | null {
    const v = this.switchQueued;
    this.switchQueued = null;
    return v;
  }
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

/** Pointer capture can throw for inactive pointers; never let that break input. */
function capture(el: Element, pointerId: number): void {
  try {
    (el as HTMLElement).setPointerCapture(pointerId);
  } catch {
    // ignore: the event still works without capture
  }
}
