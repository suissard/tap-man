import {
  createLevelId,
  deletePlayerLevel,
  findLevel,
  getLevelFileName,
  listLevels,
  savePlayerLevel,
  type StoredLevel,
} from '../levels/levelStore.ts';
import { CUSTOM_LEVEL_PARAM, buildModeUrl, parseSeedText } from '../sessionPolicy.ts';
import { pickSeed, rateLevel } from '../sim/difficulty.ts';
import { contentFromSeed, createBlankContent, type LevelContent } from '../sim/level.ts';
import { checkLevel, type LevelIssue } from '../sim/levelCheck.ts';
import {
  LevelFormatError,
  UNNAMED_LEVEL,
  cleanName,
  isBaseOutdated,
  isOverlay,
  packFull,
  packOverlay,
  parseLevelText,
  resolveLevel,
  stringifyLevel,
  type LevelFile,
} from '../sim/levelFormat.ts';
import type { GhostKind, GridCell, IncidentKind } from '../sim/types.ts';
import { EditorPainter } from './editorPainter.ts';
import { TOOLS, renderEditorTemplate } from './editorTemplate.ts';
import {
  EditorHistory,
  applyTool,
  getPaintValue,
  isInterior,
  isPaintTool,
  listChangedCells,
  type EditorState,
  type EditorTool,
} from './editorTools.ts';

export interface EditorOptions {
  /** Niveau à rouvrir ; sinon un calque neuf, sur `seed` ou sur une carte au hasard. */
  levelId: string | null;
  seed: number | null;
  desktopSession: boolean;
}

function randomInt(): number {
  return crypto.getRandomValues(new Uint32Array(1))[0] ?? 1;
}

/**
 * Éditeur de niveaux. Chaque modification est enregistrée aussitôt sur l'appareil ; un niveau
 * fourni avec le jeu n'est jamais modifié, l'éditeur en fait une copie.
 */
export class EditorApp {
  private readonly root: HTMLElement;
  private readonly desktopSession: boolean;
  private readonly painter: EditorPainter;
  private readonly history = new EditorHistory();
  private readonly canvasEl: HTMLCanvasElement;
  private readonly nameEl: HTMLInputElement;

  private levelId = createLevelId();
  private name = '';
  private state: EditorState;
  /** Vrai tant que le niveau ouvert n'existe pas dans le stockage du joueur. */
  private unsaved = true;
  private tool: EditorTool = 'wall';
  private ghostKind: GhostKind = 'stalker';
  private issues: LevelIssue[] = [];
  private stroke: { pointerId: number; before: EditorState; paint: boolean; last: GridCell } | null = null;

  private readonly onResize = (): void => this.draw();
  private readonly onKeyDown = (event: KeyboardEvent): void => {
    if (!(event.ctrlKey || event.metaKey) || event.target instanceof HTMLInputElement) return;
    const key = event.key.toLowerCase();
    if (key !== 'z' && key !== 'y') return;
    event.preventDefault();
    this.travel(key === 'y' || event.shiftKey ? 'redo' : 'undo');
  };

  constructor(root: HTMLElement, options: EditorOptions) {
    this.root = root;
    this.desktopSession = options.desktopSession;
    this.state = this.createOverlay(options.seed ?? pickSeed(1, randomInt()));
    root.innerHTML = renderEditorTemplate();
    this.canvasEl = this.el<HTMLCanvasElement>('editor-canvas');
    this.nameEl = this.el<HTMLInputElement>('editor-name');
    this.painter = new EditorPainter(this.canvasEl);
    this.bindControls();

    const stored = options.levelId ? findLevel(options.levelId) : null;
    if (stored) this.open(stored);
    else this.refresh();
    this.selectTool('wall');
    if (options.levelId && !stored) this.showHint('Ce niveau n’existe pas sur cet appareil : en voici un nouveau.');
  }

  destroy(): void {
    window.removeEventListener('resize', this.onResize);
    window.removeEventListener('keydown', this.onKeyDown);
  }

  private el<T extends HTMLElement = HTMLElement>(id: string): T {
    const found = this.root.querySelector<T>(`#${id}`);
    if (!found) throw new Error(`Élément introuvable : ${id}`);
    return found;
  }

  private bindControls(): void {
    const onClick = (id: string, action: () => void): void =>
      this.el(id).addEventListener('click', action);

    this.root.querySelectorAll<HTMLElement>('[data-tool]').forEach((button) => {
      button.addEventListener('click', () => this.selectTool(button.dataset.tool as EditorTool));
    });
    this.root.querySelectorAll<HTMLInputElement>('[data-incident]').forEach((box) => {
      box.addEventListener('change', () => {
        const kind = box.dataset.incident as IncidentKind;
        const others = this.state.content.incidents.filter((other) => other !== kind);
        this.edit({ ...this.state.content, incidents: box.checked ? [...others, kind] : others });
      });
    });
    this.root.querySelectorAll<HTMLAnchorElement>('[data-play]').forEach((link) => {
      // Même jamais retouché, le niveau doit exister avant d'être joué.
      link.addEventListener('click', () => this.save());
    });

    const ghostEl = this.el<HTMLSelectElement>('editor-ghost');
    ghostEl.addEventListener('change', () => (this.ghostKind = ghostEl.value as GhostKind));
    this.nameEl.addEventListener('change', () => {
      this.name = cleanName(this.nameEl.value);
      this.commit();
    });
    this.el('editor-show').addEventListener('change', () => this.draw());

    onClick('editor-undo', () => this.travel('undo'));
    onClick('editor-redo', () => this.travel('redo'));
    const seedEl = this.el<HTMLInputElement>('editor-seed');
    seedEl.addEventListener('change', () => {
      const seed = parseSeedText(seedEl.value);
      if (seed !== null) this.replace(this.createOverlay(seed));
      else this.refreshPanel();
    });
    onClick('editor-random', () =>
      this.replace(this.createOverlay(pickSeed(1 + (randomInt() % 5), randomInt()))));
    onClick('editor-blank', () => {
      const [cols, rows] = ['editor-cols', 'editor-rows'].map((id) => Number(this.el<HTMLSelectElement>(id).value));
      this.replace({ base: null, content: createBlankContent(cols ?? 13, rows ?? 13, randomInt()) });
    });
    onClick('editor-detach', () => this.replace({ ...this.state, base: null }));

    onClick('editor-new', () => {
      this.adopt(createLevelId(), '', this.createOverlay(pickSeed(1, randomInt())), true);
    });
    onClick('editor-export', () => this.exportJson());
    const fileEl = this.el<HTMLInputElement>('editor-file');
    onClick('editor-import', () => fileEl.click());
    fileEl.addEventListener('change', () => {
      const file = fileEl.files?.[0];
      fileEl.value = '';
      if (file) void file.text().then((text) => this.importJson(text));
    });

    this.canvasEl.addEventListener('pointerdown', (event) => this.startStroke(event));
    this.canvasEl.addEventListener('pointermove', (event) => this.moveStroke(event));
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
      this.canvasEl.addEventListener(type, (event) => this.endStroke(event));
    }
    window.addEventListener('resize', this.onResize);
    window.addEventListener('keydown', this.onKeyDown);
  }

  /* ------------------------------------------------------------------ Niveau ouvert */

  private createOverlay(seed: number): EditorState {
    const base = contentFromSeed(seed);
    return { base, content: base };
  }

  private open({ id, level, readonly }: StoredLevel): void {
    const content = resolveLevel(level);
    const base = isOverlay(level) ? contentFromSeed(level.seed) : null;
    // Un niveau du jeu s'ouvre comme une copie, enregistrée à la première modification.
    this.adopt(readonly ? createLevelId() : id, level.name, { base, content }, readonly);
    if (isBaseOutdated(level)) {
      this.showHint('Le générateur de cartes a changé depuis : vérifiez que vos modifications tombent encore juste.');
    }
  }

  private adopt(id: string, name: string, state: EditorState, unsaved: boolean): void {
    this.levelId = id;
    this.name = name;
    this.state = state;
    this.unsaved = unsaved;
    this.history.clear();
    this.nameEl.value = name;
    this.rememberInUrl();
    this.refresh();
  }

  private getLevel(): LevelFile {
    const { base, content } = this.state;
    return base ? packOverlay(this.name, base, content) : packFull(this.name, content);
  }

  private save(): void {
    const saved = savePlayerLevel(this.levelId, this.getLevel());
    this.unsaved = !saved;
    this.rememberInUrl();
    this.showSaved(saved ? 'Enregistré' : 'Non enregistré : exportez le niveau');
  }

  private showSaved(text: string): void {
    const savedEl = this.el('editor-saved');
    savedEl.textContent = text;
    savedEl.classList.toggle('error', text.startsWith('Non'));
  }

  /** L'adresse désigne le niveau ouvert : on le retrouve en revenant d'une partie. */
  private rememberInUrl(): void {
    const url = new URL(window.location.href);
    url.searchParams.delete('seed');
    if (this.unsaved) url.searchParams.delete(CUSTOM_LEVEL_PARAM);
    else url.searchParams.set(CUSTOM_LEVEL_PARAM, this.levelId);
    if (url.href !== window.location.href) window.history.replaceState(window.history.state, '', url);
  }

  private commit(): void {
    this.save();
    this.refresh();
  }

  private edit(content: LevelContent): void {
    this.replace({ ...this.state, content });
  }

  private replace(state: EditorState): void {
    this.history.push(this.state);
    this.state = state;
    this.commit();
  }

  private travel(direction: 'undo' | 'redo'): void {
    if (this.stroke) return;
    const next = this.history[direction](this.state);
    if (next === this.state) return;
    this.state = next;
    this.commit();
  }

  /* ------------------------------------------------------------------ Gestes sur la carte */

  private selectTool(tool: EditorTool): void {
    this.tool = tool;
    this.root.querySelectorAll<HTMLElement>('[data-tool]').forEach((button) => {
      button.setAttribute('aria-pressed', String(button.dataset.tool === tool));
    });
    this.el('editor-ghost-field').classList.toggle('hidden', tool !== 'ghost');
    this.showHint(TOOLS.find(({ id }) => id === tool)?.hint ?? '');
  }

  private showHint(text: string): void {
    this.el('editor-hint').textContent = text;
  }

  private startStroke(event: PointerEvent): void {
    if (this.stroke || event.button > 0) return;
    const { content } = this.state;
    const cell = this.painter.cellAt(event.clientX, event.clientY, content);
    if (!isInterior(content, cell)) return;
    event.preventDefault();
    this.stroke = {
      pointerId: event.pointerId,
      before: this.state,
      paint: getPaintValue(content, cell, this.tool),
      last: cell,
    };
    this.useTool(cell);
    try {
      this.canvasEl.setPointerCapture(event.pointerId);
    } catch {
      // Pointeur déjà relâché : le geste se limite à cette case.
    }
  }

  private moveStroke(event: PointerEvent): void {
    const { stroke } = this;
    if (stroke?.pointerId !== event.pointerId || !isPaintTool(this.tool)) return;
    const cell = this.painter.cellAt(event.clientX, event.clientY, this.state.content);
    // Un geste rapide saute des cases : on les parcourt toutes.
    const { last } = stroke;
    const steps = Math.max(Math.abs(cell.col - last.col), Math.abs(cell.row - last.row));
    for (let i = 1; i <= steps; i += 1) {
      this.useTool({
        col: Math.round(last.col + ((cell.col - last.col) * i) / steps),
        row: Math.round(last.row + ((cell.row - last.row) * i) / steps),
      });
    }
    stroke.last = cell;
  }

  /** Tout le geste ne compte que pour une seule annulation. */
  private endStroke(event: PointerEvent): void {
    const { stroke } = this;
    if (stroke?.pointerId !== event.pointerId) return;
    this.stroke = null;
    if (this.state === stroke.before) return;
    this.history.push(stroke.before);
    this.commit();
  }

  private useTool(cell: GridCell): void {
    const { base, content } = this.state;
    const result = applyTool(content, cell, {
      tool: this.tool, paint: this.stroke?.paint ?? true, ghostKind: this.ghostKind, base,
    });
    if (typeof result === 'string') this.showHint(result);
    if (result === null || typeof result === 'string') return;
    this.state = { base, content: result };
    this.issues = checkLevel(result);
    this.draw();
  }

  /* ------------------------------------------------------------------ Affichage */

  private refresh(): void {
    this.issues = checkLevel(this.state.content);
    this.refreshPanel();
    this.draw();
  }

  private draw(): void {
    const { base, content } = this.state;
    const showChanges = base !== null && this.el<HTMLInputElement>('editor-show').checked;
    this.painter.draw({
      content,
      issues: this.issues,
      changed: showChanges ? listChangedCells(base, content) : [],
    });
  }

  private refreshPanel(): void {
    const { base, content } = this.state;
    const level = this.getLevel();
    const playable = !this.issues.some((issue) => issue.severity === 'error');

    this.el<HTMLButtonElement>('editor-undo').disabled = !this.history.canUndo;
    this.el<HTMLButtonElement>('editor-redo').disabled = !this.history.canRedo;
    if (this.unsaved) this.showSaved('');

    this.el('editor-issues').replaceChildren(
      ...this.issues.map(({ severity, message }) => {
        const item = document.createElement('li');
        item.className = severity;
        item.textContent = message;
        return item;
      }),
    );
    const { difficulty, level: rank } = rateLevel(level);
    this.el('editor-rating').textContent = playable
      ? `Niveau ${rank} · difficulté estimée : ${difficulty} sur 100`
      : 'Corrigez les points en rouge pour pouvoir jouer. Le brouillon est conservé.';

    this.el('editor-play').classList.toggle('hidden', !playable);
    const common = { custom: this.levelId, desktopSession: this.desktopSession };
    const urls: Record<string, string> = {
      'mobile-ai': buildModeUrl('mobile', { ...common, ai: 'normal' }),
      'play-ai': buildModeUrl('play', { ...common, ai: 'normal' }),
      mobile: buildModeUrl('mobile', common),
    };
    this.root.querySelectorAll<HTMLAnchorElement>('[data-play]').forEach((link) => {
      link.href = urls[link.dataset.play ?? ''] ?? '';
    });

    const bytes = new TextEncoder().encode(JSON.stringify(level)).length;
    const changes = base ? listChangedCells(base, content).length : 0;
    this.el('editor-base').textContent = base
      ? `Calque sur la carte ${base.seed} : ${changes} case${changes > 1 ? 's' : ''} modifiée${changes > 1 ? 's' : ''}, ${bytes} octets.`
      : `Niveau complet de ${content.cols} × ${content.rows} cases, ${bytes} octets.`;
    this.el<HTMLInputElement>('editor-seed').value = base ? String(base.seed) : '';
    this.el('editor-show-field').classList.toggle('hidden', !base);
    this.el('editor-detach').classList.toggle('hidden', !base);
    this.root.querySelector('[data-tool="restore"]')?.classList.toggle('hidden', !base);
    if (!base && this.tool === 'restore') this.selectTool('wall');
    this.root.querySelectorAll<HTMLInputElement>('[data-incident]').forEach((box) => {
      box.checked = content.incidents.includes(box.dataset.incident as IncidentKind);
    });
    this.refreshLevels();
  }

  private refreshLevels(): void {
    const levels = listLevels();
    const listEl = this.el('editor-levels');
    if (levels.length === 0) {
      const empty = document.createElement('li');
      empty.textContent = 'Aucun pour l’instant : votre première modification créera un niveau.';
      listEl.replaceChildren(empty);
      return;
    }
    listEl.replaceChildren(
      ...levels.map((stored) => {
        const { id, level, readonly } = stored;
        const item = document.createElement('li');
        const openBtn = document.createElement('button');
        openBtn.type = 'button';
        openBtn.className = 'btn btn-small editor-open';
        openBtn.textContent = `${level.name || UNNAMED_LEVEL}${readonly ? ' (jeu)' : ''}`;
        if (id === this.levelId) openBtn.setAttribute('aria-current', 'true');
        openBtn.addEventListener('click', () => this.open(stored));
        item.append(openBtn);
        if (!readonly) item.append(this.createDeleteButton(id));
        return item;
      }),
    );
  }

  /** Une suppression ne s'annule pas : le bouton demande un second appui. */
  private createDeleteButton(id: string): HTMLButtonElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn btn-small';
    button.textContent = 'Supprimer';
    let armed = false;
    button.addEventListener('click', () => {
      if (!armed) {
        armed = true;
        button.textContent = 'Confirmer ?';
        button.classList.add('btn-danger');
        return;
      }
      if (!deletePlayerLevel(id)) return;
      if (id === this.levelId) this.el('editor-new').click();
      else this.refreshLevels();
    });
    return button;
  }

  /* ------------------------------------------------------------------ Fichiers */

  private exportJson(): void {
    const level = this.getLevel();
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([stringifyLevel(level)], { type: 'application/json' }));
    link.download = getLevelFileName(level);
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }

  /** Ajoute le niveau importé aux siens, sans toucher à celui qui était ouvert. */
  importJson(text: string): void {
    try {
      const level = parseLevelText(text);
      this.open({ id: createLevelId(), level, readonly: false });
      this.commit();
    } catch (error) {
      if (!(error instanceof LevelFormatError)) throw error;
      this.showHint(`Import impossible. ${error.message}`);
    }
  }
}
