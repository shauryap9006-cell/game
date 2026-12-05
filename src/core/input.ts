import { HotbarSlotId } from './types';

/**
 * Unified input controller combining:
 * - Keyboard (WASD Move, Shift Sprint, Space Jump/Updraft Boost, F/Left-Click Swing, Right-Click/Alt/C Dodge, E Interact, R Rest, B/I Inventory, Q Heal Tonic, 1-4 Hotbar, [ ] Cycle Blueprint, V Rotate Blueprint)
 * - Mouse look (Pointer Lock + fallback Left-Drag >6px orbit without misfiring clicks)
 * - Gamepad & Touch controls
 */
export interface InputFrame {
  moveX: number;
  moveZ: number;
  lookDeltaX: number;
  lookDeltaY: number;
  zoomDelta: number;
  sprint: boolean;
  jumpHeld: boolean;
  jumpJustPressed: boolean;
  crouchHeld: boolean;
  crouchJustPressed: boolean;
  interactJustPressed: boolean;
  attackJustPressed: boolean;
  secondaryJustPressed: boolean;
  restJustPressed: boolean;
  inventoryJustPressed: boolean;
  healJustPressed: boolean;
  rotateBuildJustPressed: boolean;
  buildPrevJustPressed: boolean;
  buildNextJustPressed: boolean;
  hotbarSlotJustPressed: HotbarSlotId | 0;
  photoJustPressed: boolean;
  pauseJustPressed: boolean;
  muteJustPressed: boolean;
  mapJustPressed: boolean;
  cycleHeroJustPressed: boolean;
  debugJustPressed: boolean;
  startJustPressed: boolean;
  photoUp: number;
}

export class InputManager {
  private readonly held = new Set<string>();
  private readonly edge = new Set<string>();
  private lookAccumX = 0;
  private lookAccumY = 0;
  private zoomAccum = 0;
  private dragging = false;
  private dragDistanceSq = 0;
  private lastPointerX = 0;
  private lastPointerY = 0;
  private leftAttackQueued = false;
  private rightActionQueued = false;
  private prevGamepadJump = false;
  private prevGamepadInteract = false;
  private prevGamepadCrouch = false;

  public touchMoveX = 0;
  public touchMoveZ = 0;
  public touchSprint = false;
  private touchJumpQueued = false;
  public touchJumpHeld = false;
  private touchInteractQueued = false;
  private touchAttackQueued = false;

  public pointerLocked = false;
  private canvas: HTMLCanvasElement | null = null;
  private onPointerLockChange?: (locked: boolean) => void;

  public readonly frame: InputFrame = {
    moveX: 0,
    moveZ: 0,
    lookDeltaX: 0,
    lookDeltaY: 0,
    zoomDelta: 0,
    sprint: false,
    jumpHeld: false,
    jumpJustPressed: false,
    crouchHeld: false,
    crouchJustPressed: false,
    interactJustPressed: false,
    attackJustPressed: false,
    secondaryJustPressed: false,
    restJustPressed: false,
    inventoryJustPressed: false,
    healJustPressed: false,
    rotateBuildJustPressed: false,
    buildPrevJustPressed: false,
    buildNextJustPressed: false,
    hotbarSlotJustPressed: 0,
    photoJustPressed: false,
    pauseJustPressed: false,
    muteJustPressed: false,
    mapJustPressed: false,
    cycleHeroJustPressed: false,
    debugJustPressed: false,
    startJustPressed: false,
    photoUp: 0,
  };

  public attach(canvas: HTMLCanvasElement, onPointerLockChange?: (locked: boolean) => void): void {
    this.canvas = canvas;
    this.onPointerLockChange = onPointerLockChange;

    window.addEventListener('keydown', this.handleKeyDown);
    window.addEventListener('keyup', this.handleKeyUp);
    window.addEventListener('blur', this.handleBlur);
    document.addEventListener('visibilitychange', this.handleVisibility);
    document.addEventListener('pointerlockchange', this.handlePointerLock);
    window.addEventListener('mousemove', this.handleMouseMove);
    canvas.addEventListener('mousedown', this.handleMouseDown);
    canvas.addEventListener('contextmenu', this.handleContextMenu);
    window.addEventListener('mouseup', this.handleMouseUp);
    canvas.addEventListener('wheel', this.handleWheel, { passive: true });
  }

  public detach(): void {
    window.removeEventListener('keydown', this.handleKeyDown);
    window.removeEventListener('keyup', this.handleKeyUp);
    window.removeEventListener('blur', this.handleBlur);
    document.removeEventListener('visibilitychange', this.handleVisibility);
    document.removeEventListener('pointerlockchange', this.handlePointerLock);
    window.removeEventListener('mousemove', this.handleMouseMove);
    this.canvas?.removeEventListener('mousedown', this.handleMouseDown);
    this.canvas?.removeEventListener('contextmenu', this.handleContextMenu);
    window.removeEventListener('mouseup', this.handleMouseUp);
    this.canvas?.removeEventListener('wheel', this.handleWheel);
    this.canvas = null;
  }

  public clearAll(): void {
    this.held.clear();
    this.edge.clear();
    this.dragging = false;
    this.dragDistanceSq = 0;
    this.lookAccumX = 0;
    this.lookAccumY = 0;
    this.zoomAccum = 0;
    this.leftAttackQueued = false;
    this.rightActionQueued = false;
    this.touchMoveX = 0;
    this.touchMoveZ = 0;
    this.touchJumpHeld = false;
    this.touchJumpQueued = false;
    this.touchInteractQueued = false;
    this.touchAttackQueued = false;
  }

  public requestPointerLock(): void {
    if (!this.canvas) return;
    try {
      const result = this.canvas.requestPointerLock?.() as unknown as Promise<void> | undefined;
      if (result && typeof result.catch === 'function') {
        result.catch(() => {});
      }
    } catch {
      // Headless fallback
    }
  }

  public exitPointerLock(): void {
    try {
      if (document.pointerLockElement) {
        document.exitPointerLock?.();
      }
    } catch {
      // Ignore
    }
  }

  public addTouchLook(dx: number, dy: number): void {
    this.lookAccumX += dx;
    this.lookAccumY += dy;
  }

  public triggerTouchJump(held: boolean): void {
    if (held && !this.touchJumpHeld) {
      this.touchJumpQueued = true;
    }
    this.touchJumpHeld = held;
  }

  public triggerTouchInteract(): void {
    this.touchInteractQueued = true;
  }

  public triggerTouchAttack(): void {
    this.touchAttackQueued = true;
  }

  public poll(): InputFrame {
    const f = this.frame;

    let mx = 0;
    let mz = 0;
    if (this.held.has('KeyD') || this.held.has('ArrowRight')) mx += 1;
    if (this.held.has('KeyA') || this.held.has('ArrowLeft')) mx -= 1;
    if (this.held.has('KeyW') || this.held.has('ArrowUp')) mz += 1;
    if (this.held.has('KeyS') || this.held.has('ArrowDown')) mz -= 1;

    let gpSprint = false;
    let gpJumpHeld = false;
    let gpJumpEdge = false;
    let gpInteractEdge = false;
    let gpCrouchHeld = false;
    let gpCrouchEdge = false;

    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    const pad = pads?.[0];
    if (pad) {
      const deadzone = 0.16;
      const lx = Math.abs(pad.axes[0] ?? 0) > deadzone ? pad.axes[0] : 0;
      const ly = Math.abs(pad.axes[1] ?? 0) > deadzone ? pad.axes[1] : 0;
      const rx = Math.abs(pad.axes[2] ?? 0) > deadzone ? pad.axes[2] : 0;
      const ry = Math.abs(pad.axes[3] ?? 0) > deadzone ? pad.axes[3] : 0;

      if (Math.abs(lx) > 0 || Math.abs(ly) > 0) {
        mx += lx;
        mz -= ly;
      }
      this.lookAccumX += rx * 14;
      this.lookAccumY += ry * 10;

      gpJumpHeld = Boolean(pad.buttons[0]?.pressed);
      gpCrouchHeld = Boolean(pad.buttons[1]?.pressed);
      const gpInteractHeld = Boolean(pad.buttons[2]?.pressed);
      gpSprint = Boolean(pad.buttons[5]?.pressed || pad.buttons[10]?.pressed || Math.hypot(lx, ly) > 0.88);

      gpJumpEdge = gpJumpHeld && !this.prevGamepadJump;
      gpCrouchEdge = gpCrouchHeld && !this.prevGamepadCrouch;
      gpInteractEdge = gpInteractHeld && !this.prevGamepadInteract;

      this.prevGamepadJump = gpJumpHeld;
      this.prevGamepadCrouch = gpCrouchHeld;
      this.prevGamepadInteract = gpInteractHeld;
    }

    mx += this.touchMoveX;
    mz += this.touchMoveZ;

    const len = Math.hypot(mx, mz);
    if (len > 1) {
      mx /= len;
      mz /= len;
    }

    f.moveX = mx;
    f.moveZ = mz;
    f.lookDeltaX = this.lookAccumX;
    f.lookDeltaY = this.lookAccumY;
    f.zoomDelta = this.zoomAccum;
    f.sprint = this.held.has('ShiftLeft') || this.held.has('ShiftRight') || gpSprint || this.touchSprint;
    f.jumpHeld = this.held.has('Space') || gpJumpHeld || this.touchJumpHeld;
    f.jumpJustPressed = this.edge.has('Space') || gpJumpEdge || this.touchJumpQueued;
    f.crouchHeld = this.held.has('KeyC') || this.held.has('ControlLeft') || this.held.has('AltLeft') || gpCrouchHeld;
    f.crouchJustPressed =
      this.edge.has('KeyC') ||
      this.edge.has('ControlLeft') ||
      this.edge.has('AltLeft') ||
      this.rightActionQueued ||
      gpCrouchEdge;
    f.interactJustPressed = this.edge.has('KeyE') || gpInteractEdge || this.touchInteractQueued;
    f.attackJustPressed = this.edge.has('KeyF') || this.leftAttackQueued || this.touchAttackQueued;
    f.secondaryJustPressed = this.rightActionQueued || this.edge.has('AltLeft');
    f.restJustPressed = this.edge.has('KeyR');
    f.inventoryJustPressed = this.edge.has('KeyB') || this.edge.has('KeyI');
    f.healJustPressed = this.edge.has('KeyQ');
    f.rotateBuildJustPressed = this.edge.has('KeyV') || this.rightActionQueued;
    f.buildPrevJustPressed = this.edge.has('BracketLeft');
    f.buildNextJustPressed = this.edge.has('BracketRight');
    f.hotbarSlotJustPressed = this.edge.has('Digit1')
      ? 1
      : this.edge.has('Digit2')
        ? 2
        : this.edge.has('Digit3')
          ? 3
          : this.edge.has('Digit4')
            ? 4
            : 0;
    f.photoJustPressed = this.edge.has('KeyP');
    f.pauseJustPressed = this.edge.has('Escape');
    f.muteJustPressed = this.edge.has('KeyM');
    f.mapJustPressed = this.edge.has('Tab') || this.edge.has('KeyG');
    f.cycleHeroJustPressed = this.edge.has('KeyH');
    f.debugJustPressed = this.edge.has('Backquote');
    f.startJustPressed = this.edge.has('Enter') || this.edge.has('Space');

    let photoUp = 0;
    if (this.held.has('KeyE') || this.held.has('Space')) photoUp += 1;
    if (this.held.has('KeyQ') || this.held.has('ControlLeft')) photoUp -= 1;
    f.photoUp = photoUp;

    this.edge.clear();
    this.lookAccumX = 0;
    this.lookAccumY = 0;
    this.zoomAccum = 0;
    this.leftAttackQueued = false;
    this.rightActionQueued = false;
    this.touchJumpQueued = false;
    this.touchInteractQueued = false;
    this.touchAttackQueued = false;

    return f;
  }

  private handleKeyDown = (e: KeyboardEvent): void => {
    const target = e.target as HTMLElement | null;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')) {
      return;
    }
    if ((e.code === 'Enter' || e.code === 'Space') && document.querySelector('[role="dialog"]')) {
      return;
    }
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) {
      e.preventDefault();
    }
    if (
      e.code === 'Tab' &&
      (document.body.dataset.state === 'playing' || document.querySelector('[data-testid="world-map-modal"]'))
    ) {
      e.preventDefault();
    }
    if (!this.held.has(e.code)) {
      this.edge.add(e.code);
    }
    this.held.add(e.code);
  };

  private handleKeyUp = (e: KeyboardEvent): void => {
    this.held.delete(e.code);
  };

  private handleBlur = (): void => {
    this.clearAll();
  };

  private handleVisibility = (): void => {
    if (document.hidden) {
      this.clearAll();
    }
  };

  private handlePointerLock = (): void => {
    this.pointerLocked = document.pointerLockElement === this.canvas;
    this.onPointerLockChange?.(this.pointerLocked);
  };

  private handleContextMenu = (e: MouseEvent): void => {
    e.preventDefault();
  };

  private handleMouseDown = (e: MouseEvent): void => {
    if (e.button === 2) {
      this.rightActionQueued = true;
      return;
    }
    if (e.button === 0) {
      if (this.pointerLocked) {
        this.leftAttackQueued = true;
      } else {
        this.dragging = true;
        this.dragDistanceSq = 0;
        this.lastPointerX = e.clientX;
        this.lastPointerY = e.clientY;
      }
    }
  };

  private handleMouseUp = (e: MouseEvent): void => {
    if (e.button === 0 && this.dragging) {
      // Non-pointer-lock click (< 6px mouse movement) triggers tool swing instead of just camera drag
      if (!this.pointerLocked && this.dragDistanceSq < 36) {
        this.leftAttackQueued = true;
      }
      this.dragging = false;
      this.dragDistanceSq = 0;
    }
  };

  private handleMouseMove = (e: MouseEvent): void => {
    if (this.pointerLocked) {
      this.lookAccumX += e.movementX;
      this.lookAccumY += e.movementY;
    } else if (this.dragging) {
      const dx = e.clientX - this.lastPointerX;
      const dy = e.clientY - this.lastPointerY;
      this.dragDistanceSq += dx * dx + dy * dy;
      this.lookAccumX += dx;
      this.lookAccumY += dy;
      this.lastPointerX = e.clientX;
      this.lastPointerY = e.clientY;
    }
  };

  private handleWheel = (e: WheelEvent): void => {
    this.zoomAccum += Math.sign(e.deltaY);
  };
}
