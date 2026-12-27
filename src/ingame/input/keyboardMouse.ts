import { neutralControls, type ScreenControls, type ScreenDevice } from './screen.ts';

const TURN_SPEED = 2.0;
const MOUSE_SENSITIVITY = 0.0028;

type Command = keyof Pick<
  ScreenControls,
  | 'firePressed'
  | 'toggleCrouch'
  | 'calibratePressed'
  | 'toggleAudioPressed'
  | 'comfortCyclePressed'
  | 'recenterPressed'
  | 'toggleHud3dPressed'
  | 'toggleSeatedPressed'
  | 'voiceMenuPressed'
>;

/** Commandes ponctuelles du clavier (`event.code` : indépendant de la disposition). */
const KEY_COMMANDS: Readonly<Record<string, Command>> = {
  KeyF: 'firePressed',
  KeyC: 'toggleCrouch',
  KeyK: 'calibratePressed',
  KeyN: 'toggleAudioPressed',
  KeyV: 'comfortCyclePressed',
  KeyR: 'recenterPressed',
  KeyH: 'toggleHud3dPressed',
  KeyM: 'toggleSeatedPressed',
  KeyP: 'voiceMenuPressed',
};

/**
 * Clavier et souris :
 * - `WASD` / `ZQSD` pour se déplacer, flèches en secours (←/→ pivotent) ;
 * - souris pour regarder (capturée au premier clic, ou glisser-cliquer si la capture est refusée) ;
 * - clic gauche (souris capturée) ou `F` pour tirer, clic droit ou `E` pour l'action ;
 * - `T` pour parler, `P` pour les réglages « Son et voix ».
 */
export class KeyboardMouseDevice implements ScreenDevice {
  private readonly targetEl: HTMLElement;
  private readonly keys = new Set<string>();
  private readonly queued = new Set<Command>();
  private actionQueued = false;
  private rightButtonDown = false;
  private yawDelta = 0;
  private pitchDelta = 0;
  private dragging = false;
  private lastX = 0;
  private lastY = 0;

  private readonly onKeyDownBound = (e: KeyboardEvent) => this.handleKeyDown(e);
  private readonly onKeyUpBound = (e: KeyboardEvent) => void this.keys.delete(e.code);
  private readonly onMouseMoveBound = (e: MouseEvent) => this.handleMouseMove(e);
  private readonly onMouseDownBound = (e: MouseEvent) => this.handleMouseDown(e);
  private readonly onMouseUpBound = (e: MouseEvent) => {
    if (e.button === 0) this.dragging = false;
    if (e.button === 2) this.rightButtonDown = false;
  };
  private readonly onContextMenuBound = (e: Event) => e.preventDefault();
  private readonly onBlurBound = () => this.release();

  constructor(targetEl: HTMLElement) {
    this.targetEl = targetEl;
    window.addEventListener('keydown', this.onKeyDownBound);
    window.addEventListener('keyup', this.onKeyUpBound);
    window.addEventListener('mousemove', this.onMouseMoveBound);
    window.addEventListener('mouseup', this.onMouseUpBound);
    window.addEventListener('blur', this.onBlurBound);
    // `mousedown` et non `pointerdown` : ce dernier n'est pas émis pour un second bouton
    // enfoncé, ce qui empêcherait de tirer pendant une action maintenue.
    this.targetEl.addEventListener('mousedown', this.onMouseDownBound);
    this.targetEl.addEventListener('contextmenu', this.onContextMenuBound);
  }

  poll(dt: number): ScreenControls {
    const axis = (plus: boolean, minus: boolean): number => Number(plus) - Number(minus);
    const { keys } = this;
    const controls = neutralControls();
    controls.moveForward = axis(
      keys.has('KeyW') || keys.has('ArrowUp'),
      keys.has('KeyS') || keys.has('ArrowDown'),
    );
    controls.moveRight = axis(keys.has('KeyD'), keys.has('KeyA'));
    controls.yawDelta =
      this.yawDelta + axis(keys.has('ArrowLeft'), keys.has('ArrowRight')) * TURN_SPEED * dt;
    controls.pitchDelta = this.pitchDelta;
    controls.actionPressed = this.actionQueued;
    controls.actionHeld = this.rightButtonDown || keys.has('KeyE');
    controls.talkHeld = keys.has('KeyT');
    for (const command of this.queued) controls[command] = true;

    this.yawDelta = 0;
    this.pitchDelta = 0;
    this.actionQueued = false;
    this.queued.clear();
    return controls;
  }

  release(): void {
    this.keys.clear();
    this.queued.clear();
    this.actionQueued = false;
    this.rightButtonDown = false;
    this.dragging = false;
  }

  capturePointer(): void {
    try {
      const res = this.targetEl.requestPointerLock?.() as unknown as Promise<void> | undefined;
      res?.catch?.(() => {});
    } catch {
      // Capture refusée : le glisser-cliquer prend le relais.
    }
  }

  dispose(): void {
    window.removeEventListener('keydown', this.onKeyDownBound);
    window.removeEventListener('keyup', this.onKeyUpBound);
    window.removeEventListener('mousemove', this.onMouseMoveBound);
    window.removeEventListener('mouseup', this.onMouseUpBound);
    window.removeEventListener('blur', this.onBlurBound);
    this.targetEl.removeEventListener('mousedown', this.onMouseDownBound);
    this.targetEl.removeEventListener('contextmenu', this.onContextMenuBound);
    if (this.isCaptured()) document.exitPointerLock?.();
  }

  private isCaptured(): boolean {
    return document.pointerLockElement === this.targetEl;
  }

  private handleKeyDown(e: KeyboardEvent): void {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
    const command = KEY_COMMANDS[e.code];
    if (command) {
      if (!e.repeat) this.queued.add(command);
      return;
    }
    if (e.code === 'KeyE' && !e.repeat) this.actionQueued = true;
    this.keys.add(e.code);
  }

  private handleMouseDown(e: MouseEvent): void {
    if (e.button === 2) {
      this.rightButtonDown = true;
      this.actionQueued = true;
      return;
    }
    if (e.button !== 0) return;
    // Le premier clic capture la souris ; les suivants tirent.
    if (this.isCaptured()) {
      this.queued.add('firePressed');
      return;
    }
    this.dragging = true;
    this.lastX = e.clientX;
    this.lastY = e.clientY;
    this.capturePointer();
  }

  private handleMouseMove(e: MouseEvent): void {
    let dx = e.movementX;
    let dy = e.movementY;
    if (!this.isCaptured()) {
      if (!this.dragging) return;
      dx = e.clientX - this.lastX;
      dy = e.clientY - this.lastY;
      this.lastX = e.clientX;
      this.lastY = e.clientY;
    }
    this.yawDelta -= dx * MOUSE_SENSITIVITY;
    this.pitchDelta -= dy * MOUSE_SENSITIVITY;
  }
}
