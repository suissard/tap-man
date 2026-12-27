import { neutralControls, type ScreenControls, type ScreenDevice } from './screen.ts';

/** Course du manche, en pixels. */
const STICK_RADIUS = 46;
const STICK_DEADZONE = 0.14;
const DRAG_SENSITIVITY = 0.0055;
const CAMERA_YAW_SPEED = 2.6;
const CAMERA_PITCH_SPEED = 1.7;

/** Éléments tactiles, créés par `InGameDom`. */
export interface TouchElements {
  /** Surface qui reçoit tous les contacts, boutons compris. */
  layer: HTMLElement;
  moveStick: HTMLElement;
  cameraStick: HTMLElement;
  fireButton: HTMLElement;
  actionButton: HTMLElement;
  crouchButton: HTMLElement;
  talkButton: HTMLElement;
}

type Role = 'move' | 'camera' | 'look' | 'fire' | 'action' | 'crouch' | 'talk';

interface Contact {
  role: Role;
  startX: number;
  startY: number;
  x: number;
  y: number;
}

/** Position du manche (-1 à 1 par axe, `y` vers le haut), nulle dans la zone morte. */
export function stickVector(dx: number, dy: number): { x: number; y: number } {
  const length = Math.hypot(dx, dy);
  const amount = Math.min(1, length / STICK_RADIUS);
  if (amount <= STICK_DEADZONE) return { x: 0, y: 0 };
  const scale = (amount - STICK_DEADZONE) / (1 - STICK_DEADZONE) / length;
  return { x: dx * scale, y: dy === 0 ? 0 : -dy * scale };
}

/**
 * Écran tactile : manche gauche pour marcher, manche droit pour la caméra, boutons de tir,
 * d'action et d'accroupissement. Glisser ailleurs, ou depuis un bouton, vise finement.
 */
export class TouchDevice implements ScreenDevice {
  private readonly el: TouchElements;
  private readonly contacts = new Map<number, Contact>();
  private lookX = 0;
  private lookY = 0;
  private fireQueued = false;
  private actionQueued = false;
  private crouchQueued = false;

  private readonly onDownBound = (e: PointerEvent) => this.handleDown(e);
  private readonly onMoveBound = (e: PointerEvent) => this.handleMove(e);
  private readonly onEndBound = (e: PointerEvent) => this.handleEnd(e);
  private readonly onContextMenuBound = (e: Event) => e.preventDefault();
  private readonly onBlurBound = () => this.release();

  constructor(elements: TouchElements) {
    this.el = elements;
    const { layer } = elements;
    layer.addEventListener('pointerdown', this.onDownBound);
    layer.addEventListener('pointermove', this.onMoveBound);
    layer.addEventListener('pointerup', this.onEndBound);
    layer.addEventListener('pointercancel', this.onEndBound);
    layer.addEventListener('contextmenu', this.onContextMenuBound);
    window.addEventListener('blur', this.onBlurBound);
  }

  poll(dt: number): ScreenControls {
    const controls = neutralControls();
    const move = this.stick('move');
    const camera = this.stick('camera');
    controls.moveForward = move.y;
    controls.moveRight = move.x;
    controls.yawDelta = -this.lookX * DRAG_SENSITIVITY - camera.x * CAMERA_YAW_SPEED * dt;
    controls.pitchDelta = -this.lookY * DRAG_SENSITIVITY + camera.y * CAMERA_PITCH_SPEED * dt;
    controls.firePressed = this.fireQueued;
    controls.actionPressed = this.actionQueued;
    controls.actionHeld = this.find('action') !== undefined;
    controls.toggleCrouch = this.crouchQueued;
    controls.talkHeld = this.find('talk') !== undefined;

    this.lookX = 0;
    this.lookY = 0;
    this.fireQueued = false;
    this.actionQueued = false;
    this.crouchQueued = false;
    return controls;
  }

  release(): void {
    const roles = [...this.contacts.values()].map((contact) => contact.role);
    this.contacts.clear();
    for (const role of roles) this.render(role);
    this.lookX = 0;
    this.lookY = 0;
    this.fireQueued = false;
    this.actionQueued = false;
    this.crouchQueued = false;
  }

  dispose(): void {
    const { layer } = this.el;
    layer.removeEventListener('pointerdown', this.onDownBound);
    layer.removeEventListener('pointermove', this.onMoveBound);
    layer.removeEventListener('pointerup', this.onEndBound);
    layer.removeEventListener('pointercancel', this.onEndBound);
    layer.removeEventListener('contextmenu', this.onContextMenuBound);
    window.removeEventListener('blur', this.onBlurBound);
  }

  private find(role: Role): Contact | undefined {
    for (const contact of this.contacts.values()) if (contact.role === role) return contact;
    return undefined;
  }

  private stick(role: 'move' | 'camera'): { x: number; y: number } {
    const contact = this.find(role);
    return contact
      ? stickVector(contact.x - contact.startX, contact.y - contact.startY)
      : { x: 0, y: 0 };
  }

  private elementFor(role: Role): HTMLElement | null {
    const { el } = this;
    if (role === 'move') return el.moveStick;
    if (role === 'camera') return el.cameraStick;
    if (role === 'fire') return el.fireButton;
    if (role === 'action') return el.actionButton;
    if (role === 'crouch') return el.crouchButton;
    if (role === 'talk') return el.talkButton;
    return null;
  }

  private roleAt(target: EventTarget | null): Role {
    if (!(target instanceof Node)) return 'look';
    const roles: Role[] = ['move', 'camera', 'fire', 'action', 'crouch', 'talk'];
    return roles.find((role) => this.elementFor(role)?.contains(target)) ?? 'look';
  }

  private handleDown(e: PointerEvent): void {
    // Évite la souris émulée, le zoom et la sélection de texte.
    e.preventDefault();
    const role = this.roleAt(e.target);
    if (role !== 'look' && this.find(role)) return;
    const contact: Contact = {
      role,
      startX: e.clientX,
      startY: e.clientY,
      x: e.clientX,
      y: e.clientY,
    };
    this.contacts.set(e.pointerId, contact);
    try {
      this.el.layer.setPointerCapture?.(e.pointerId);
    } catch {
      // Contact déjà terminé : rien à capturer.
    }
    if (role === 'fire') this.fireQueued = true;
    if (role === 'action') this.actionQueued = true;
    if (role === 'crouch') this.crouchQueued = true;
    this.render(role);
  }

  private handleMove(e: PointerEvent): void {
    const contact = this.contacts.get(e.pointerId);
    if (!contact) return;
    if (contact.role !== 'move' && contact.role !== 'camera') {
      this.lookX += e.clientX - contact.x;
      this.lookY += e.clientY - contact.y;
    }
    contact.x = e.clientX;
    contact.y = e.clientY;
    this.render(contact.role);
  }

  private handleEnd(e: PointerEvent): void {
    const contact = this.contacts.get(e.pointerId);
    if (!contact) return;
    this.contacts.delete(e.pointerId);
    this.render(contact.role);
  }

  /** Enfonce le bouton ou déplace le manche à l'écran. */
  private render(role: Role): void {
    const element = this.elementFor(role);
    if (!element) return;
    const contact = this.find(role);
    element.classList.toggle('pressed', contact !== undefined);
    if (role !== 'move' && role !== 'camera') return;
    const dx = contact ? contact.x - contact.startX : 0;
    const dy = contact ? contact.y - contact.startY : 0;
    const scale = Math.min(1, STICK_RADIUS / Math.max(1, Math.hypot(dx, dy)));
    element.style.setProperty('--stick-x', `${(dx * scale).toFixed(1)}px`);
    element.style.setProperty('--stick-y', `${(dy * scale).toFixed(1)}px`);
  }
}
