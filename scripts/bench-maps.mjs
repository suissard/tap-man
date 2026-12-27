/**
 * Teste les cartes en masse : des parties entières jouées par l'IA, sans affichage, en accéléré.
 * Usage : npm run maps -- --maps 200 --runs 5 --skill normal
 */
import { writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { summarize, summarizeMaps } from '../src/ai/mapStats.ts';
import { DEFAULT_MAX_SECONDS } from '../src/ai/match.ts';
import { AI_SKILLS, AI_SKILL_LABELS, isAiSkillName } from '../src/ai/skill.ts';
import { MAX_LEVEL } from '../src/sim/constants.ts';
import { listSeeds } from '../src/sim/difficulty.ts';
import { sanitizeTuning } from '../src/sim/tuning.ts';
import { DEFAULT_WORKERS, runJobs } from './match-pool.mjs';

const HELP = `Teste les cartes en faisant jouer l'IA, sans affichage.

  --maps N        nombre de graines (défaut : 50)
  --from N        première graine (défaut : 1)
  --seeds a,b,c   graines précises, à la place de --maps et --from
  --levels 1-5    graines du catalogue de ces niveaux : 3, 1,4 ou 2-5
  --runs N        parties par carte (défaut : 5)
  --skill NOM     ${Object.keys(AI_SKILLS).join(', ')} (défaut : normal)
  --hand NOM      niveau de la main, ou none pour un coureur seul (défaut : comme --skill)
  --tuning JSON   réglages de partie, ex. '{"lives":2,"ghostSpeeds":{"shy":4}}'
  --max-seconds N durée de jeu avant abandon (défaut : ${DEFAULT_MAX_SECONDS})
  --top N         cartes affichées dans chaque classement (défaut : 5)
  --workers N     processus parallèles (défaut : tous les cœurs sauf un)
  --csv FICHIER   une ligne par carte
  --json FICHIER  bilan complet et détail de chaque partie`;

await main();

async function main() {
  const options = readOptions();
  const { seeds, runs, shared, workers, top } = options;
  const jobs = seeds.map((seed) => Array.from({ length: runs }, (_, attempt) => ({ seed, attempt })));
  console.log(
    `${seeds.length} carte(s) × ${runs} partie(s) = ${seeds.length * runs} parties · ` +
      `coureur ${AI_SKILL_LABELS[shared.runner]} · main ${shared.hand ? AI_SKILL_LABELS[shared.hand] : 'absente'}`,
  );
  const startedAt = performance.now();
  const results = await runJobs(jobs, { shared, workers });
  // L'ordre d'arrivée dépend des cœurs : on trie pour un rapport reproductible.
  results.sort((a, b) => a.seed - b.seed || a.attempt - b.attempt);
  const elapsed = (performance.now() - startedAt) / 1000;
  const played = results.reduce((sum, r) => sum + r.seconds, 0);
  console.log(
    `${formatDuration(played)} de jeu en ${elapsed.toFixed(1)} s (× ${Math.round(played / elapsed)})\n`,
  );

  const levels = [...new Set(results.map((r) => r.level))].sort((a, b) => a - b);
  const byLevel = levels.map((level) => ({
    level,
    ...summarize(results.filter((r) => r.level === level)),
  }));
  const maps = summarizeMaps(results);
  console.log('Par niveau (mesuré pour les graines du catalogue, estimé pour les autres)');
  printTable(byLevel.map((s) => ({ Niveau: s.level, ...describe(s) })));
  if (maps.length > 1) {
    console.log('\nCartes les plus difficiles');
    printTable(maps.slice(0, top).map((s) => ({ Graine: s.seed, Niveau: s.level, ...describe(s) })));
    console.log('\nCartes les plus faciles');
    printTable(maps.slice(-top).reverse().map((s) => ({ Graine: s.seed, Niveau: s.level, ...describe(s) })));
  }
  const stuck = maps.filter((m) => m.timeouts > 0);
  if (stuck.length > 0) {
    console.log(`\nParties non terminées, à vérifier : ${stuck.map((m) => `${m.seed}`).join(', ')}`);
  }
  console.log('\nJouer une carte : ?mode=mobile&ai=normal&seed=GRAINE (ou mode=play)');

  if (options.csv) writeFileSync(options.csv, toCsv(maps));
  if (options.json) {
    writeFileSync(options.json, `${JSON.stringify({ options: { seeds, runs, ...shared }, levels: byLevel, maps, matches: results }, null, 2)}\n`);
  }
}

function readOptions() {
  let values;
  try {
    ({ values } = parseArgs({
      options: {
        help: { type: 'boolean', short: 'h' },
        ...Object.fromEntries(
          ['maps', 'from', 'seeds', 'levels', 'runs', 'skill', 'hand', 'tuning', 'max-seconds', 'top', 'workers', 'csv', 'json']
            .map((name) => [name, { type: 'string' }]),
        ),
      },
    }));
  } catch (error) {
    fail(error.message);
  }
  if (values.help) {
    console.log(HELP);
    process.exit(0);
  }
  const integer = (name, fallback, min = 1) => {
    if (values[name] === undefined) return fallback;
    const n = Number(values[name]);
    if (!Number.isInteger(n) || n < min) fail(`--${name} attend un entier supérieur ou égal à ${min}.`);
    return n;
  };
  const list = (name, max) => {
    const items = values[name].split(',').flatMap((part) => {
      const [from, to = from] = part.split('-').map(Number);
      if (![from, to].every((n) => Number.isInteger(n) && n >= 0 && n <= max) || part.trim() === '' || to < from) {
        fail(`--${name} : « ${part} » n'est pas valide.`);
      }
      return Array.from({ length: to - from + 1 }, (_, i) => from + i);
    });
    return [...new Set(items)];
  };
  const skill = (name, fallback) => {
    const value = values[name] ?? fallback;
    if (!isAiSkillName(value)) fail(`--${name} : choisir parmi ${Object.keys(AI_SKILLS).join(', ')}.`);
    return value;
  };

  const from = integer('from', 1, 0);
  if (values.levels && (values.seeds || values.maps || values.from)) {
    fail('--levels choisit les graines du catalogue : ne pas le combiner avec --seeds, --maps ou --from.');
  }
  const levels = values.levels ? list('levels', MAX_LEVEL) : [];
  if (levels.includes(0)) fail('--levels commence à 1.');
  const runner = skill('skill', 'normal');
  let tuning;
  if (values.tuning) {
    try {
      tuning = sanitizeTuning(JSON.parse(values.tuning));
    } catch {
      fail('--tuning attend un objet JSON.');
    }
  }
  return {
    seeds: values.levels
      ? levels.flatMap(listSeeds)
      : values.seeds
        ? list('seeds', 0xffffffff)
        : Array.from({ length: integer('maps', 50) }, (_, i) => from + i),
    runs: integer('runs', 5),
    top: integer('top', 5),
    workers: integer('workers', DEFAULT_WORKERS),
    csv: values.csv,
    json: values.json,
    shared: {
      runner,
      hand: values.hand === 'none' ? null : skill('hand', runner),
      tuning,
      maxSeconds: integer('max-seconds', DEFAULT_MAX_SECONDS),
    },
  };
}

function fail(message) {
  console.error(`${message}\nAide : npm run maps -- --help`);
  process.exit(1);
}

function describe(stats) {
  return {
    Difficulté: Math.round(stats.difficulty),
    Victoires: `${Math.round(stats.winRate * 100)} %`,
    Durée: stats.medianWinSeconds === null ? '—' : formatDuration(stats.medianWinSeconds),
    'Vies restantes': stats.averageLives.toFixed(1),
    Pastilles: `${Math.round(stats.averagePellets * 100)} %`,
    'Fantômes les plus dangereux': stats.hitsPerMatch
      .slice(0, 3)
      .map(([kind, hits]) => `${kind} ${hits.toFixed(1)}`)
      .join(', ') || '—',
  };
}

function formatDuration(seconds) {
  const s = Math.round(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h > 0 ? `${h} h ${String(m).padStart(2, '0')}` : `${m}:${String(s % 60).padStart(2, '0')}`;
}

function printTable(rows) {
  const headers = Object.keys(rows[0] ?? {});
  const lines = [headers, ...rows.map((row) => headers.map((h) => String(row[h])))];
  const widths = headers.map((_, i) => Math.max(...lines.map((line) => line[i].length)));
  for (const line of lines) console.log(`  ${line.map((cell, i) => cell.padEnd(widths[i])).join('  ')}`.trimEnd());
}

function toCsv(maps) {
  const lines = ['graine,niveau,parties,difficulte,taux_victoire,abandons,duree_mediane_s,vies_restantes,pastilles'];
  for (const m of maps) {
    lines.push([
      m.seed, m.level, m.matches, m.difficulty.toFixed(1), m.winRate.toFixed(3), m.timeouts,
      m.medianWinSeconds?.toFixed(1) ?? '', m.averageLives.toFixed(2), m.averagePellets.toFixed(3),
    ].join(','));
  }
  return `${lines.join('\n')}\n`;
}
