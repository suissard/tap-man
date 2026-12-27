// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createVoiceState,
  decodeProtocolMessage,
  encodeProtocolMessage,
  type ReliableMessage,
} from '../src/net/protocol.ts';
import { KeyboardMouseDevice } from '../src/ingame/input/keyboardMouse.ts';
import { XrVoiceMenu } from '../src/ingame/XrVoiceMenu.ts';
import { VoiceBar } from '../src/mobile/VoiceBar.ts';
import { TALKING_HOLD_MS, VoiceChat, type VoiceLink } from '../src/voice/VoiceChat.ts';
import { VoicePanel } from '../src/voice/VoicePanel.ts';
import type { VoiceDevices } from '../src/voice/voiceDevices.ts';
import {
  DEFAULT_VOICE_SETTINGS,
  VOICE_STORAGE_KEY,
  loadVoiceSettings,
} from '../src/voice/voiceSettings.ts';

class FakeTrack extends EventTarget {
  enabled = true;
  stop = vi.fn();
}

function createRig(saved?: object) {
  const store = new Map<string, string>();
  if (saved) store.set(VOICE_STORAGE_KEY, JSON.stringify(saved));
  const storage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
  };
  const track = new FakeTrack();
  const stream = {
    getTracks: () => [track],
    getAudioTracks: () => [track],
  } as unknown as MediaStream;
  const mic = { level: 0 };
  const openMic = vi.fn(() => Promise.resolve(stream));
  const output = { play: vi.fn(), setVolume: vi.fn(), unlock: vi.fn(), dispose: vi.fn() };
  const devices: VoiceDevices = {
    openMic,
    createMeter: () => ({ read: () => mic.level, dispose: () => {} }),
    createOutput: () => output,
    unlock: () => {},
    dispose: () => {},
  };
  const sent: ReliableMessage[] = [];
  const link = {
    setVoiceStream: vi.fn(),
    sendReliable: (msg: ReliableMessage) => void sent.push(msg),
  } satisfies VoiceLink;
  const voice = new VoiceChat({ storage, devices });
  return { voice, track, stream, mic, openMic, output, devices, link, sent, storage };
}

const flush = () => vi.advanceTimersByTimeAsync(0);

describe('Chat vocal', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = '';
  });

  it('n’ouvre jamais le micro avant que le joueur le demande, puis s’en souvient', async () => {
    const first = createRig();
    first.voice.onPartnerConnected(first.link);
    await flush();
    expect(first.openMic).not.toHaveBeenCalled();
    expect(first.sent).toEqual([createVoiceState({ on: false, talking: false })]);

    await first.voice.setMicOn(true);
    expect(first.link.setVoiceStream).toHaveBeenLastCalledWith(first.stream);
    expect(first.sent.at(-1)).toMatchObject({ t: 'voice', on: true });

    const second = createRig(loadVoiceSettings(first.storage));
    expect(second.openMic).not.toHaveBeenCalled();
    second.voice.onPartnerConnected(second.link);
    await flush();
    expect(second.openMic).toHaveBeenCalledTimes(1);
  });

  it('micro ouvert : un appui coupe ou rétablit la voix sans refermer le micro', async () => {
    const { voice, track, openMic } = createRig();
    voice.press();
    voice.release();
    await flush();
    expect(track.enabled).toBe(true);
    voice.press();
    voice.release();
    expect(track.enabled).toBe(false);
    voice.press();
    voice.release();
    expect(track.enabled).toBe(true);
    expect(openMic).toHaveBeenCalledTimes(1);
    expect(track.stop).not.toHaveBeenCalled();
  });

  it('push-to-talk : n’envoie que pendant l’appui, et se coupe à la perte de focus', async () => {
    const { voice, track, link, sent } = createRig({ micOn: true, pushToTalk: true });
    voice.onPartnerConnected(link);
    await flush();
    expect(track.enabled).toBe(false);
    voice.press();
    expect(track.enabled).toBe(true);
    expect(sent.at(-1)).toMatchObject({ on: true, talking: true });
    voice.release();
    expect(track.enabled).toBe(false);
    expect(sent.at(-1)).toMatchObject({ on: true, talking: false });

    voice.setNearMouth(true);
    expect(track.enabled).toBe(true);
    voice.releaseAll();
    expect(track.enabled).toBe(false);
  });

  it('signale qui parle, sans envoyer un message par mesure', async () => {
    const { voice, mic, link, sent } = createRig({ micOn: true });
    voice.onPartnerConnected(link);
    await flush();
    sent.length = 0;
    mic.level = 0.5;
    await vi.advanceTimersByTimeAsync(2000);
    expect(sent).toEqual([createVoiceState({ on: true, talking: true })]);
    mic.level = 0;
    await vi.advanceTimersByTimeAsync(TALKING_HOLD_MS + 200);
    expect(sent).toHaveLength(2);
    expect(sent.at(-1)).toMatchObject({ talking: false });
  });

  it('explique un refus et revient à « coupé »', async () => {
    const { voice, openMic, storage } = createRig();
    openMic.mockRejectedValueOnce(Object.assign(new Error('non'), { name: 'NotAllowedError' }));
    await voice.setMicOn(true);
    expect(voice.getView()).toMatchObject({ micStatus: 'denied', transmitting: false });
    expect(loadVoiceSettings(storage).micOn).toBe(false);
    await voice.setMicOn(true);
    expect(voice.getView().micStatus).toBe('open');
  });

  it('referme aussitôt un micro accordé après un changement d’avis', async () => {
    const { voice, track } = createRig();
    const opening = voice.setMicOn(true);
    void voice.setMicOn(false);
    await opening;
    expect(track.stop).toHaveBeenCalled();
    expect(voice.getView().micStatus).toBe('closed');
  });

  it('arrête la voix du partenaire au départ, et libère le micro à la fin', async () => {
    const { voice, output, link, track } = createRig({ micOn: true });
    voice.onPartnerConnected(link);
    await flush();
    voice.onPartnerState(createVoiceState({ on: true, talking: true }));
    expect(voice.getView().partnerTalking).toBe(true);
    voice.onPartnerDisconnected();
    expect(output.play).toHaveBeenLastCalledWith(null);
    expect(voice.getView().partnerTalking).toBe(false);
    voice.dispose();
    expect(track.stop).toHaveBeenCalled();
  });

  it('borne et valide les réglages enregistrés', () => {
    const load = (raw: string) => loadVoiceSettings({ getItem: () => raw, setItem: () => {} });
    expect(load('pas du json')).toEqual(DEFAULT_VOICE_SETTINGS);
    expect(load('{"voiceVolume":7,"gameVolume":"fort","pushToTalk":1}')).toEqual(
      DEFAULT_VOICE_SETTINGS,
    );
  });

  it('valide le message réseau', () => {
    const msg = createVoiceState({ on: true, talking: false });
    expect(decodeProtocolMessage(encodeProtocolMessage(msg))).toEqual(msg);
    const broken = { ...msg, talking: 'oui' } as unknown as ReliableMessage;
    expect(decodeProtocolMessage(encodeProtocolMessage(broken))).toBeNull();
  });

  it('panneau : règle le micro, le push-to-talk et les deux volumes', async () => {
    const { voice, output } = createRig();
    const overlayEl = document.body.appendChild(document.createElement('div'));
    overlayEl.className = 'hidden';
    const onGameVolume = vi.fn();
    const panel = new VoicePanel({
      overlayEl, voice, partnerLabel: 'du mobile', talkHint: 'T', onGameVolume,
    });
    const input = (id: string) => overlayEl.querySelector(`#${id}`) as HTMLInputElement;
    panel.open();
    expect(panel.isOpen()).toBe(true);
    for (const id of ['voice-mic', 'voice-ptt']) {
      input(id).checked = true;
      input(id).dispatchEvent(new Event('change'));
    }
    input('voice-volume').value = '40';
    input('voice-volume').dispatchEvent(new Event('input'));
    input('game-volume').value = '0';
    input('game-volume').dispatchEvent(new Event('input'));
    await flush();
    expect(voice.getView().settings).toEqual({
      micOn: true, pushToTalk: true, voiceVolume: 0.4, gameVolume: 0,
    });
    expect(output.setVolume).toHaveBeenLastCalledWith(0.4);
    expect(onGameVolume).toHaveBeenLastCalledWith(0);
    panel.update(voice.getView());
    expect(input('game-volume-val').textContent).toBe('Coupé');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(panel.isOpen()).toBe(false);
  });

  it('bouton du mobile : maintenir parle, et un autre doigt ne coupe pas', async () => {
    const { voice, track } = createRig({ micOn: true, pushToTalk: true });
    const talkButton = document.body.appendChild(document.createElement('button'));
    const partnerBadge = document.body.appendChild(document.createElement('span'));
    const bar = new VoiceBar({ talkButton, partnerBadge }, voice);
    await voice.setMicOn(true);
    const send = (type: string, pointerId: number) =>
      talkButton.dispatchEvent(new PointerEvent(type, { pointerId, button: 0 }));
    send('pointerdown', 1);
    expect(track.enabled).toBe(true);
    send('pointerup', 2);
    expect(track.enabled).toBe(true);
    send('pointerup', 1);
    expect(track.enabled).toBe(false);
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyT' }));
    expect(track.enabled).toBe(true);
    window.dispatchEvent(new Event('blur'));
    expect(track.enabled).toBe(false);
    bar.destroy();
  });

  it('menu du casque : un cran par inclinaison du stick', () => {
    const { voice } = createRig();
    const onGameVolume = vi.fn();
    const menu = new XrVoiceMenu(voice, onGameVolume);
    const flick = (right: number, forward: number) => {
      menu.steer(0, 0);
      menu.steer(right, forward);
      menu.steer(right, forward);
    };
    expect(menu.getPrompt()).toBeNull();
    menu.toggle();
    // Stick déjà incliné à l'ouverture : ignoré.
    menu.steer(0, -1);
    expect(menu.getPrompt()?.title).toBe('Micro : coupé');
    flick(0, -1);
    flick(1, 0);
    expect(voice.getView().settings.pushToTalk).toBe(true);
    flick(0, -1);
    flick(-1, 0);
    expect(menu.getPrompt()?.title).toBe('Voix du mobile : 90 %');
    flick(0, -1);
    flick(-1, 0);
    expect(onGameVolume).toHaveBeenCalledWith(0.9);
  });

  it('clavier : T maintient la parole, P ouvre les réglages', () => {
    const device = new KeyboardMouseDevice(document.body);
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyT' }));
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyP' }));
    expect(device.poll(0.1)).toMatchObject({ talkHeld: true, voiceMenuPressed: true });
    expect(device.poll(0.1)).toMatchObject({ talkHeld: true, voiceMenuPressed: false });
    window.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyT' }));
    expect(device.poll(0.1).talkHeld).toBe(false);
    device.dispose();
  });
});
