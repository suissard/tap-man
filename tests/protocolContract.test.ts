import { describe, expect, it } from 'vitest';
import {
  RETIRED_HOST_EVENT_TYPES,
  buildHostSnapshot,
  createDamageEvent,
  createExitEvent,
  createFingerCueEvent,
  createFingerEvent,
  createGameOverEvent,
  createHostStatus,
  createPelletEvent,
  createRestartEvent,
  createVoiceState,
  createWelcomeMessage,
} from '../src/net/protocol.ts';
import { createSimState } from '../src/sim/engine.ts';

async function readSource(relativePath: string): Promise<string> {
  // Import dynamique pour respecter l'absence de @types/node dans tsconfig.
  const fsSpec = 'node:fs';
  const fs = (await import(/* @vite-ignore */ fsSpec)) as {
    readFileSync: (path: URL, encoding: 'utf8') => string;
  };
  return fs.readFileSync(new URL(`../${relativePath}`, import.meta.url), 'utf8');
}

describe('Contrat protocole hôte mobile -> client VR', () => {
  it('n’utilise aucune construction littérale de message côté MobileApp', async () => {
    const mobileSrc = await readSource('src/mobile/MobileApp.ts');
    expect(mobileSrc).not.toMatch(/v\s*:\s*PROTOCOL_VERSION/);
    expect(mobileSrc).not.toMatch(/\bt\s*:\s*['"`]/);
  });

  it('assure que chaque type t produit par MobileApp est traité par InGameApp ou documenté retiré', async () => {
    const mobileSrc = await readSource('src/mobile/MobileApp.ts');
    const vrSrc = await readSource('src/ingame/InGameApp.ts');

    const simState = createSimState(101, 1);
    const snapshot = buildHostSnapshot(simState, 1, false, 100);

    const factoryToType: Record<string, string> = {
      buildHostSnapshot: snapshot.t,
      createWelcomeMessage: createWelcomeMessage({
        seed: simState.seed,
        code: 'ABCD',
        roundId: simState.roundId,
        paused: false,
        snapshot,
      }).t,
      createRestartEvent: createRestartEvent({
        seed: simState.seed,
        roundId: simState.roundId,
        snapshot,
      }).t,
      createPelletEvent: createPelletEvent({
        pelletIndex: 0,
        collectedCount: 1,
        totalCount: simState.pellets.length,
        energy: 100,
      }).t,
      createDamageEvent: createDamageEvent({
        lives: 2,
        knockbackVx: 1,
        knockbackVz: 0,
        duration: 0.25,
        invincibleSeconds: 2,
      }).t,
      createHostStatus: createHostStatus(true, 'background').t,
      createGameOverEvent: createGameOverEvent({
        roundId: simState.roundId,
        status: 'defeat',
        lives: 0,
      }).t,
      createFingerEvent: createFingerEvent({
        cmd: 'down',
        phase: 'telegraph',
        x: 3,
        z: 3,
      }).t,
      createFingerCueEvent: createFingerCueEvent({
        kind: 'appear',
        x: 3,
        z: 3,
      }).t,
      createExitEvent: createExitEvent().t,
      onPartnerConnected: createVoiceState({ on: false, talking: false }).t,
    };

    // Recense toutes les fabriques réellement appelées dans MobileApp.ts.
    const emittedTypes = new Set<string>();
    for (const [factoryName, msgType] of Object.entries(factoryToType)) {
      const callPattern = new RegExp(`\\b${factoryName}\\s*\\(`);
      if (callPattern.test(mobileSrc)) {
        emittedTypes.add(msgType);
      }
    }

    expect(emittedTypes.size).toBeGreaterThan(0);

    // Recense tous les types traités côté InGameApp.ts (onRealtimeMessage + handleReliableMessage).
    const handledTypes = new Set<string>();
    if (/msg\.t\s*!==\s*'s'/.test(vrSrc)) {
      handledTypes.add('s');
    }
    const handleReliableMatch = vrSrc.match(
      /private handleReliableMessage\([\s\S]*?\n {2}\}/,
    );
    expect(handleReliableMatch).not.toBeNull();
    const switchBody = handleReliableMatch?.[0] ?? '';
    for (const match of switchBody.matchAll(/case\s+'([^']+)'\s*:/g)) {
      const typeName = match[1];
      if (typeName) handledTypes.add(typeName);
    }

    const retiredSet = new Set<string>(RETIRED_HOST_EVENT_TYPES);
    for (const emitted of emittedTypes) {
      expect(
        handledTypes.has(emitted) || retiredSet.has(emitted),
        `Le message "${emitted}" produit par MobileApp n'est ni traité par InGameApp ni listé dans RETIRED_HOST_EVENT_TYPES.`,
      ).toBe(true);
    }

    // Les événements retirés ne doivent plus être émis par MobileApp.
    for (const retired of RETIRED_HOST_EVENT_TYPES) {
      expect(emittedTypes.has(retired)).toBe(false);
    }
  });
});
