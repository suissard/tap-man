import { describe, expect, it } from 'vitest';
import { applyHostSnapshot, buildHostSnapshot } from '../src/net/protocol.ts';
import { createSimState, markVrConnected, markVrReady } from '../src/sim/engine.ts';
import type { FingerState } from '../src/sim/types.ts';
import {
  applyAuthoritativeWelcome,
  applyGameOverEvent,
  applyPeerDisconnected,
  applyPelletEvent,
  applySnapshotUpdate,
  createInitialVrHudState,
  deriveVrHudView,
  markLocalVrInactive,
  markLocalVrReadySent,
  type VrHudView,
} from '../src/ingame/hudState.ts';
import {
  FINGER_OFFSCREEN_THRESHOLD_DEG,
  HUD_CONE_MAX_DEG,
  HUD_DEFAULT_DISTANCE_M,
  HUD_MAX_FOLLOW_ALPHA,
  HUD_MIN_VISUAL_ANGLE_DEG,
  computeFingerAlert,
  computeFollowAlpha,
  computeHudPanelMetrics,
  computeXrHudSignature,
  deriveXrHudRenderData,
  drawXrHudCanvas,
  formatLivesReadout,
  type XrHudCanvasContext,
  type XrHudRenderData,
} from '../src/ingame/xrHudModel.ts';

function makeFinger(overrides: Partial<FingerState> = {}): FingerState {
  return {
    phase: 'active',
    x: 0,
    z: 0,
    telegraphElapsed: 0,
    overheatRemaining: 0,
    energy: 100,
    ...overrides,
  };
}

function makeHudData(overrides: Partial<XrHudRenderData> = {}): XrHudRenderData {
  return {
    lives: 2,
    maxLives: 3,
    pelletsCollected: 5,
    pelletsTotal: 20,
    exitUnlocked: false,
    statusLabel: 'En cours',
    statusTone: 'ok',
    crouching: false,
    fingerAlert: null,
    networkLabel: 'Connecté · 18 ms',
    comfortLevelLabel: 'Confort : Moyen',
    ...overrides,
  };
}

interface RecordedCanvas {
  ctx: XrHudCanvasContext;
  texts: string[];
  strokes: string[];
  fills: string[];
  clearCount: number;
  rotations: number[];
}

function makeMockCanvasContext(): RecordedCanvas {
  const texts: string[] = [];
  const strokes: string[] = [];
  const fills: string[] = [];
  const rotations: number[] = [];
  let clearCount = 0;

  const ctx: XrHudCanvasContext = {
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    font: '16px sans-serif',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    clearRect: () => {
      clearCount += 1;
    },
    fillRect: () => {},
    beginPath: () => {},
    moveTo: () => {},
    lineTo: () => {},
    quadraticCurveTo: () => {},
    bezierCurveTo: () => {},
    arc: () => {},
    closePath: () => {},
    fill: () => {
      if (typeof ctx.fillStyle === 'string') fills.push(ctx.fillStyle);
    },
    stroke: () => {
      if (typeof ctx.strokeStyle === 'string') strokes.push(ctx.strokeStyle);
    },
    fillText: (text: string) => {
      texts.push(text);
    },
    save: () => {},
    restore: () => {},
    translate: () => {},
    rotate: (angle: number) => {
      rotations.push(angle);
    },
  };

  return {
    ctx,
    texts,
    strokes,
    fills,
    rotations,
    get clearCount() {
      return clearCount;
    },
  };
}

describe('Dimensionnement et lissage du HUD 3D', () => {
  it('garantit un angle visuel >= 1° et une hauteur >= 2,8 cm à 1,6 m dans le cône ±12°', () => {
    const m = computeHudPanelMetrics(HUD_DEFAULT_DISTANCE_M);

    expect(m.distanceMeters).toBe(1.6);
    expect(m.withinCone).toBe(true);
    expect(m.horizontalHalfAngleDeg).toBeLessThanOrEqual(HUD_CONE_MAX_DEG);
    expect(m.topEdgeDeg).toBeLessThan(0);
    expect(m.bottomEdgeDeg).toBeGreaterThanOrEqual(-HUD_CONE_MAX_DEG);
    expect(m.pitchDeg).toBeCloseTo(-7.8, 1);

    // Seuil théorique à 1,6 m ≈ 2,79 cm pour 1° d'angle visuel.
    expect(m.minGlyphHeightMeters).toBeCloseTo(0.0279, 3);
    expect(m.primaryGlyphHeightMeters).toBeGreaterThan(0.028);
    expect(m.primaryVisualAngleDeg).toBeGreaterThan(HUD_MIN_VISUAL_ANGLE_DEG);
    expect(m.secondaryGlyphHeightMeters).toBeGreaterThan(0.028);
    expect(m.secondaryVisualAngleDeg).toBeGreaterThan(HUD_MIN_VISUAL_ANGLE_DEG);
  });

  it('maintient des glyphes > 1° quelle que soit la distance nominale choisie', () => {
    for (const distance of [0.8, 1.2, 1.6, 2.0, 2.5]) {
      const m = computeHudPanelMetrics(distance);
      expect(m.withinCone).toBe(true);
      expect(m.primaryGlyphHeightMeters).toBeGreaterThan(m.minGlyphHeightMeters);
      expect(m.primaryVisualAngleDeg).toBeGreaterThan(HUD_MIN_VISUAL_ANGLE_DEG);
      expect(m.secondaryVisualAngleDeg).toBeGreaterThan(HUD_MIN_VISUAL_ANGLE_DEG);
    }
  });

  it('borne le facteur de lissage du suivi tête entre 0 et HUD_MAX_FOLLOW_ALPHA', () => {
    expect(computeFollowAlpha(0)).toBe(0);
    expect(computeFollowAlpha(-0.05)).toBe(0);
    expect(computeFollowAlpha(Number.NaN)).toBe(0);

    const a1 = computeFollowAlpha(1 / 90);
    const a2 = computeFollowAlpha(1 / 30);
    const aLarge = computeFollowAlpha(2.0);

    expect(a1).toBeGreaterThan(0);
    expect(a2).toBeGreaterThan(a1);
    expect(aLarge).toBe(HUD_MAX_FOLLOW_ALPHA);
  });
});

describe('Signature HUD (évite les redessins par frame)', () => {
  it('produit la même signature pour des valeurs identiques et change sur toute mutation pertinente', () => {
    const base = makeHudData();
    const baseSig = computeXrHudSignature(base);
    expect(computeXrHudSignature(makeHudData())).toBe(baseSig);

    expect(computeXrHudSignature(makeHudData({ lives: 1 }))).not.toBe(baseSig);
    expect(computeXrHudSignature(makeHudData({ pelletsCollected: 6 }))).not.toBe(baseSig);
    expect(computeXrHudSignature(makeHudData({ exitUnlocked: true }))).not.toBe(baseSig);
    expect(computeXrHudSignature(makeHudData({ statusLabel: 'En pause' }))).not.toBe(baseSig);
    expect(computeXrHudSignature(makeHudData({ crouching: true }))).not.toBe(baseSig);
    expect(computeXrHudSignature(makeHudData({ networkLabel: 'Connecté · 42 ms' }))).not.toBe(baseSig);
    expect(computeXrHudSignature(makeHudData({ comfortLevelLabel: 'Confort : Fort' }))).not.toBe(baseSig);

    const alertRight = computeFingerAlert({ x: 0, z: 0 }, 0, makeFinger({ x: 4, z: 0 }));
    expect(alertRight).not.toBeNull();
    const alertSig = computeXrHudSignature(makeHudData({ fingerAlert: alertRight }));
    expect(alertSig).not.toBe(baseSig);

    // Une micro-variation dans le même pas de quantification (15°) ne doit pas déclencher de redessin.
    const alertRightSlightlyMoved = computeFingerAlert(
      { x: 0, z: 0 },
      0,
      makeFinger({ x: 4, z: -0.1 }),
    );
    expect(alertRightSlightlyMoved?.quantizedAngleDeg).toBe(alertRight?.quantizedAngleDeg);
    expect(computeXrHudSignature(makeHudData({ fingerAlert: alertRightSlightlyMoved }))).toBe(alertSig);
  });
});

describe('Indicateur directionnel de doigt hors champ (computeFingerAlert)', () => {
  it('retourne null quand le doigt est inactif, en surchauffe ou superposé au joueur', () => {
    expect(computeFingerAlert({ x: 0, z: 0 }, 0, makeFinger({ phase: 'idle', x: 5, z: 0 }))).toBeNull();
    expect(computeFingerAlert({ x: 0, z: 0 }, 0, makeFinger({ phase: 'overheated', x: 5, z: 0 }))).toBeNull();
    expect(computeFingerAlert({ x: 2, z: 3 }, 0, makeFinger({ phase: 'active', x: 2, z: 3 }))).toBeNull();
  });

  it('retourne null quand le doigt est dans le champ de vision (<= 35°)', () => {
    // yaw = 0 -> avant = (0, -1)
    expect(computeFingerAlert({ x: 0, z: 0 }, 0, makeFinger({ x: 0, z: -5 }))).toBeNull();
    // +20° à droite
    const rad20 = (20 * Math.PI) / 180;
    expect(
      computeFingerAlert({ x: 0, z: 0 }, 0, makeFinger({ x: Math.sin(rad20) * 5, z: -Math.cos(rad20) * 5 })),
    ).toBeNull();
    // -35° exactement sur le seuil -> pas encore hors champ
    const rad35 = (FINGER_OFFSCREEN_THRESHOLD_DEG * Math.PI) / 180;
    expect(
      computeFingerAlert({ x: 0, z: 0 }, 0, makeFinger({ x: -Math.sin(rad35) * 5, z: -Math.cos(rad35) * 5 })),
    ).toBeNull();
  });

  it('pointe à +90° (droite) et -90° (gauche) en tenant compte du yaw du joueur', () => {
    const right = computeFingerAlert({ x: 0, z: 0 }, 0, makeFinger({ x: 5, z: 0 }));
    expect(right).not.toBeNull();
    expect(right?.angleDeg).toBeCloseTo(90, 3);
    expect(right?.side).toBe('right');
    expect(right?.edgeX).toBeCloseTo(1, 3);
    expect(right?.edgeY).toBeCloseTo(0, 3);

    const left = computeFingerAlert({ x: 0, z: 0 }, 0, makeFinger({ x: -5, z: 0 }));
    expect(left).not.toBeNull();
    expect(left?.angleDeg).toBeCloseTo(-90, 3);
    expect(left?.side).toBe('left');
    expect(left?.edgeX).toBeCloseTo(-1, 3);
    expect(left?.edgeY).toBeCloseTo(0, 3);

    // Joueur tourné à gauche (yaw = +PI/2 -> avant = (-1, 0), droite = (0, -1))
    const rotatedRight = computeFingerAlert({ x: 0, z: 0 }, Math.PI / 2, makeFinger({ x: 0, z: -5 }));
    expect(rotatedRight?.angleDeg).toBeCloseTo(90, 3);
    expect(rotatedRight?.side).toBe('right');
  });

  it('place l’indicateur au bord quand le doigt est derrière le joueur', () => {
    const behind = computeFingerAlert({ x: 0, z: 0 }, 0, makeFinger({ x: 0, z: 5 }));
    expect(behind).not.toBeNull();
    expect(behind?.side).toBe('behind');
    expect(Math.abs(behind?.angleDeg ?? 0)).toBeCloseTo(180, 3);
    expect(behind?.edgeY).toBeCloseTo(-1, 3);
    expect(Math.max(Math.abs(behind?.edgeX ?? 0), Math.abs(behind?.edgeY ?? 0))).toBeCloseTo(1, 3);

    const behindRight = computeFingerAlert({ x: 0, z: 0 }, 0, makeFinger({ x: 2, z: 4 }));
    expect(behindRight?.side).toBe('behind');
    expect(behindRight?.edgeY).toBeCloseTo(-1, 3);
  });

  it('distingue les phases telegraph_early, telegraph_imminent et active', () => {
    // Adapté au délai par défaut de 0,2 s (25 % = précoce, 75 % = imminent).
    const early = computeFingerAlert(
      { x: 0, z: 0 },
      0,
      makeFinger({ phase: 'telegraph', telegraphElapsed: 0.05, x: 4, z: 0 }),
    );
    const imminent = computeFingerAlert(
      { x: 0, z: 0 },
      0,
      makeFinger({ phase: 'telegraph', telegraphElapsed: 0.15, x: 4, z: 0 }),
    );
    const active = computeFingerAlert(
      { x: 0, z: 0 },
      0,
      makeFinger({ phase: 'active', x: 4, z: 0 }),
    );

    expect(early?.urgencyBucket).toBe('telegraph_early');
    expect(imminent?.urgencyBucket).toBe('telegraph_imminent');
    expect(active?.urgencyBucket).toBe('active');
    expect(early?.urgency).toBeLessThan(imminent?.urgency ?? 0);
    expect(imminent?.urgency).toBeLessThan(active?.urgency ?? 0);
  });
});

describe('Rendu texte/canvas du HUD 3D (sans WebGL)', () => {
  it('formate les vies en chiffres et projette VrHudView vers XrHudRenderData', () => {
    expect(formatLivesReadout(2, 3)).toBe('2 / 3');
    expect(formatLivesReadout(0, 3)).toBe('0 / 3');
    expect(formatLivesReadout(null, 3)).toBe('— / 3');

    const view: VrHudView = {
      hasAuthoritativeState: true,
      status: 'playing',
      statusLabel: 'En cours',
      statusMessage: '',
      lives: 2,
      livesText: '❤️❤️🖤',
      pelletsCollected: 12,
      pelletsTotal: 24,
      pelletsText: 'Pastilles : 12/24',
      gameOverOverlay: null,
      showReadyOverlay: false,
      isResuming: false,
      exitUnlocked: false,
      level: 1,
      heldItem: null,
    };
    const data = deriveXrHudRenderData(view, {
      hostPaused: false,
      crouching: true,
      networkLabel: 'Connecté · 15 ms',
      comfortLevelLabel: 'Confort : Faible',
      fingerAlert: null,
    });
    expect(data.lives).toBe(2);
    expect(data.statusTone).toBe('ok');
    expect(data.exitUnlocked).toBe(false);
    expect(data.crouching).toBe(true);
  });

  it('dessine vies chiffrées, pastilles, statut, réseau, confort et alerte doigt distincte', () => {
    const rec = makeMockCanvasContext();
    drawXrHudCanvas(rec.ctx, makeHudData({ crouching: true }));

    expect(rec.clearCount).toBe(1);
    expect(rec.texts).toContain('2 / 3');
    expect(rec.texts).toContain('5 / 20');
    expect(rec.texts).toContain('En cours');
    expect(rec.texts).toContain('ACCROUPI');
    expect(rec.texts).toContain('Connecté · 18 ms');
    expect(rec.texts).toContain('Confort : Moyen');
    expect(rec.texts.some((t) => t.includes('DOIGT'))).toBe(false);

    const recTelegraph = makeMockCanvasContext();
    const alertTelegraph = computeFingerAlert(
      { x: 0, z: 0 },
      0,
      makeFinger({ phase: 'telegraph', telegraphElapsed: 0.3, x: 5, z: 0 }),
    );
    drawXrHudCanvas(recTelegraph.ctx, makeHudData({ fingerAlert: alertTelegraph }));
    expect(recTelegraph.texts).toContain('DOIGT IMMINENT');
    expect(recTelegraph.strokes).toContain('#f59e0b');
    expect(recTelegraph.rotations.length).toBe(1);

    const recActive = makeMockCanvasContext();
    const alertActive = computeFingerAlert(
      { x: 0, z: 0 },
      0,
      makeFinger({ phase: 'active', x: 0, z: 5 }),
    );
    drawXrHudCanvas(recActive.ctx, makeHudData({ fingerAlert: alertActive, exitUnlocked: true }));
    expect(recActive.texts).toContain('DOIGT ACTIF');
    expect(recActive.texts.some((t) => t.startsWith('SORTIE'))).toBe(true);
    expect(recActive.strokes).toContain('#ef4444');
    // Une flèche sur la ligne 2 + une flèche de rappel sur la ligne 3 pour un doigt derrière.
    expect(recActive.rotations.length).toBe(2);

    // Alerte côté gauche + phase telegraph précoce + pastilles inconnues + tons warn/err.
    const recLeft = makeMockCanvasContext();
    const alertLeft = computeFingerAlert(
      { x: 0, z: 0 },
      0,
      makeFinger({ phase: 'telegraph', telegraphElapsed: 0.05, x: -5, z: 0 }),
    );
    drawXrHudCanvas(
      recLeft.ctx,
      makeHudData({
        lives: null,
        pelletsTotal: 0,
        statusLabel: 'Défaite',
        statusTone: 'err',
        fingerAlert: alertLeft,
      }),
    );
    expect(recLeft.texts).toContain('— / 3');
    expect(recLeft.texts).toContain('— / —');
    expect(recLeft.texts).toContain('DOIGT IMMINENT');
    expect(recLeft.strokes).toContain('#f43f5e');

    const recWarn = makeMockCanvasContext();
    drawXrHudCanvas(recWarn.ctx, makeHudData({ statusLabel: 'En attente', statusTone: 'warn' }));
    expect(recWarn.strokes).toContain('#f59e0b');
  });

  it('couvre les transitions de hudState utilisées par le HUD 3D (déconnexion, pastille, reprise, victoire)', () => {
    const sim = createSimState(777, 1);
    markVrConnected(sim);
    const readySnap = applyHostSnapshot(buildHostSnapshot(sim, 1, false, 100), sim.pellets.length);

    let hud = applyAuthoritativeWelcome(createInitialVrHudState(), sim.roundId, readySnap);
    hud = markLocalVrReadySent(hud);
    expect(hud.vrReadySent).toBe(true);
    hud = markLocalVrInactive(hud);
    expect(hud.vrReadySent).toBe(false);

    // Pastille valide vs indice hors bornes.
    hud = applyPelletEvent(hud, -1, 80);
    hud = applyPelletEvent(hud, 9999, 80);
    expect(deriveVrHudView(hud).pelletsCollected).toBe(0);
    hud = applyPelletEvent(hud, 0, 95);
    expect(deriveVrHudView(hud).pelletsCollected).toBe(1);
    expect(hud.snapshot?.finger.energy).toBe(95);

    // Reprise (tick > 0 et waiting/ready) -> isResuming = true.
    markVrReady(sim);
    sim.tick = 42;
    const pausedHostSnap = applyHostSnapshot(buildHostSnapshot(sim, 2, true, 200), sim.pellets.length);
    hud = applySnapshotUpdate(hud, pausedHostSnap);
    const hostPausedView = deriveVrHudView(hud);
    expect(hostPausedView.statusLabel).toBe('Hôte en pause');
    expect(
      deriveXrHudRenderData(hostPausedView, {
        hostPaused: true,
        crouching: false,
        networkLabel: 'Connecté',
        comfortLevelLabel: 'Confort : Moyen',
        fingerAlert: null,
      }).statusTone,
    ).toBe('warn');

    const resumingSnap = { ...pausedHostSnap, status: 'ready' as const, paused: false };
    hud = applySnapshotUpdate(hud, resumingSnap);
    expect(deriveVrHudView(hud).isResuming).toBe(true);
    expect(deriveVrHudView(hud).statusLabel).toBe('En pause');

    // Déconnexion -> en pause / connected = false.
    hud = applyPeerDisconnected(hud);
    expect(hud.connected).toBe(false);
    expect(deriveVrHudView(hud).statusLabel).toBe('En pause');

    // Victoire confirmée -> statusTone ok.
    hud = applyGameOverEvent(hud, { roundId: sim.roundId, status: 'victory', lives: 2 });
    const victoryView = deriveVrHudView(hud);
    expect(victoryView.statusLabel).toBe('Victoire');
    expect(
      deriveXrHudRenderData(victoryView, {
        hostPaused: false,
        crouching: false,
        networkLabel: 'Connecté',
        comfortLevelLabel: 'Confort : Moyen',
        fingerAlert: null,
      }).statusTone,
    ).toBe('ok');

    // Défaite confirmée -> statusTone err.
    hud = applyGameOverEvent(hud, { roundId: sim.roundId, status: 'defeat', lives: 0 });
    const defeatView = deriveVrHudView(hud);
    expect(
      deriveXrHudRenderData(defeatView, {
        hostPaused: false,
        crouching: false,
        networkLabel: 'Connecté',
        comfortLevelLabel: 'Confort : Moyen',
        fingerAlert: null,
      }).statusTone,
    ).toBe('err');
  });
});
