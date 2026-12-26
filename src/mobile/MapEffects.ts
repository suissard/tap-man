import type { MapPainter } from './gadgetPainter.ts';
import { drawStar } from './ghostPainter.ts';

/** Plafond de particules : au-delà, les plus anciennes disparaissent. */
export const MAX_PARTICLES = 160;
const MAX_FRAME_SECONDS = 0.05;

interface Particle {
  x: number;
  z: number;
  vx: number;
  vz: number;
  age: number;
  life: number;
  size: number;
  color: string;
  star: boolean;
}

interface Ring {
  x: number;
  z: number;
  age: number;
  life: number;
  /** Rayon final en mètres. */
  radius: number;
  color: string;
}

interface Label {
  x: number;
  z: number;
  age: number;
  text: string;
  color: string;
  size: number;
}

const LABEL_SECONDS = 0.95;

/** Éclats, ondes, textes flottants et secousses de la carte. Purement décoratif. */
export class MapEffects {
  private particles: Particle[] = [];
  private rings: Ring[] = [];
  private labels: Label[] = [];
  private shakePx = 0;
  private lastMs: number | null = null;
  private readonly reducedMotion: boolean;

  constructor(reducedMotion = false) {
    this.reducedMotion = reducedMotion;
  }

  get particleCount(): number {
    return this.particles.length;
  }

  clear(): void {
    this.particles = [];
    this.rings = [];
    this.labels = [];
    this.shakePx = 0;
  }

  burst(x: number, z: number, colors: readonly string[], count: number, speed = 5, star = false): void {
    if (this.reducedMotion) return;
    for (let i = 0; i < count; i += 1) {
      const angle = (i / count) * Math.PI * 2 + Math.random() * 0.6;
      const v = speed * (0.45 + Math.random() * 0.75);
      this.particles.push({
        x,
        z,
        vx: Math.cos(angle) * v,
        vz: Math.sin(angle) * v,
        age: 0,
        life: 0.35 + Math.random() * 0.35,
        size: 0.16 + Math.random() * 0.16,
        color: colors[i % colors.length] ?? '#ffffff',
        star,
      });
    }
    if (this.particles.length > MAX_PARTICLES) {
      this.particles.splice(0, this.particles.length - MAX_PARTICLES);
    }
  }

  ring(x: number, z: number, color: string, radius: number, life = 0.45): void {
    this.rings.push({ x, z, age: 0, life, radius, color });
  }

  label(x: number, z: number, text: string, color: string, size = 16): void {
    this.labels.push({ x, z, age: 0, text, color, size });
  }

  shake(px: number): void {
    if (!this.reducedMotion) this.shakePx = Math.max(this.shakePx, px);
  }

  /** Fait vieillir les effets et renvoie le décalage de secousse (px) de cette image. */
  step(nowMs: number): { dx: number; dy: number } {
    const dt = this.lastMs === null
      ? 0
      : Math.max(0, Math.min(MAX_FRAME_SECONDS, (nowMs - this.lastMs) / 1000));
    this.lastMs = nowMs;

    const drag = Math.exp(-4 * dt);
    for (const p of this.particles) {
      p.age += dt;
      p.x += p.vx * dt;
      p.z += p.vz * dt;
      p.vx *= drag;
      p.vz *= drag;
    }
    for (const r of this.rings) r.age += dt;
    for (const l of this.labels) l.age += dt;
    this.particles = this.particles.filter((p) => p.age < p.life);
    this.rings = this.rings.filter((r) => r.age < r.life);
    this.labels = this.labels.filter((l) => l.age < LABEL_SECONDS);

    this.shakePx *= Math.exp(-9 * dt);
    if (this.shakePx < 0.2) this.shakePx = 0;
    return {
      dx: this.shakePx * Math.sin(nowMs * 0.09),
      dy: this.shakePx * Math.cos(nowMs * 0.113),
    };
  }

  draw(p: MapPainter): void {
    const { ctx, scale } = p;
    ctx.save();
    for (const r of this.rings) {
      const t = r.age / r.life;
      const { sx, sy } = p.toScreen(r.x, r.z);
      ctx.globalAlpha = 1 - t;
      ctx.beginPath();
      ctx.arc(sx, sy, r.radius * scale * (1 - (1 - t) ** 3), 0, Math.PI * 2);
      ctx.strokeStyle = r.color;
      ctx.lineWidth = 1 + 5 * (1 - t);
      ctx.stroke();
    }
    for (const part of this.particles) {
      const t = part.age / part.life;
      const { sx, sy } = p.toScreen(part.x, part.z);
      const size = part.size * scale * (1 - t * 0.7);
      ctx.globalAlpha = 1 - t * t;
      if (part.star) {
        drawStar(ctx, sx, sy, size * 2, part.color, part.age * 9);
      } else {
        ctx.beginPath();
        ctx.arc(sx, sy, size, 0, Math.PI * 2);
        ctx.fillStyle = part.color;
        ctx.fill();
      }
    }
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    for (const l of this.labels) {
      const t = l.age / LABEL_SECONDS;
      const { sx, sy } = p.toScreen(l.x, l.z);
      // Rebond d'entrée, puis montée et disparition.
      const pop = t < 0.15 ? 0.5 + (t / 0.15) * 0.75 : 1 + 0.25 * Math.max(0, 1 - (t - 0.15) / 0.15);
      ctx.globalAlpha = t < 0.6 ? 1 : 1 - (t - 0.6) / 0.4;
      ctx.font = `900 ${Math.round(l.size * pop)}px system-ui, sans-serif`;
      const y = sy - 14 - t * 26;
      ctx.lineWidth = 5;
      ctx.strokeStyle = 'rgba(7, 6, 26, 0.9)';
      ctx.strokeText(l.text, sx, y);
      ctx.fillStyle = l.color;
      ctx.fillText(l.text, sx, y);
    }
    ctx.restore();
  }
}
