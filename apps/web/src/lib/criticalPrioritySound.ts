let criticalAudioContext: AudioContext | undefined;
let lastPlayedAtMs = 0;
const activeNodes = new Set<{ readonly osc: OscillatorNode; readonly gain: GainNode }>();

const MIN_RETRIGGER_GAP_MS = 1200;

export function unlockCriticalPriorityAudio(): void {
  if (typeof AudioContext === "undefined") return;
  criticalAudioContext ??= new AudioContext();
  if (criticalAudioContext.state === "suspended") {
    void criticalAudioContext.resume().catch(() => undefined);
  }
}

/**
 * Immediately silences any currently playing critical alert chime notes.
 */
export function stopCriticalPrioritySound(): void {
  const ctx = criticalAudioContext;
  for (const node of [...activeNodes]) {
    activeNodes.delete(node);
    try {
      if (ctx) {
        node.gain.gain.cancelScheduledValues(ctx.currentTime);
        node.gain.gain.setValueAtTime(0.0001, ctx.currentTime);
      }
      node.osc.stop();
      node.osc.disconnect();
      node.gain.disconnect();
    } catch {
      // Ignore already-stopped nodes.
    }
  }
}

/**
 * Plays a distinct, urgent two-burst rising alert chime via Web Audio API.
 * Works offline without extra binary audio assets.
 */
export async function playCriticalPrioritySound(): Promise<void> {
  if (typeof AudioContext === "undefined") return;
  const nowMs = Date.now();
  if (nowMs - lastPlayedAtMs < MIN_RETRIGGER_GAP_MS) return;
  lastPlayedAtMs = nowMs;

  criticalAudioContext ??= new AudioContext();
  const context = criticalAudioContext;
  if (context.state === "suspended") {
    try {
      await context.resume();
    } catch {
      return;
    }
  }
  if (context.state !== "running") return;

  const baseTime = context.currentTime + 0.02;
  // Two crisp rising pairs: A5 -> D6, pause, A5 -> D6.
  const tones: ReadonlyArray<{ readonly start: number; readonly duration: number; readonly freq: number }> = [
    { start: 0.0, duration: 0.14, freq: 880 },
    { start: 0.16, duration: 0.18, freq: 1174.66 },
    { start: 0.44, duration: 0.14, freq: 880 },
    { start: 0.6, duration: 0.22, freq: 1174.66 },
  ];

  for (const tone of tones) {
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    const handle = { osc: oscillator, gain };
    activeNodes.add(handle);
    oscillator.addEventListener("ended", () => {
      activeNodes.delete(handle);
    });

    oscillator.type = "triangle";
    oscillator.frequency.setValueAtTime(tone.freq, baseTime + tone.start);

    gain.gain.setValueAtTime(0.0001, baseTime + tone.start);
    gain.gain.exponentialRampToValueAtTime(0.24, baseTime + tone.start + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, baseTime + tone.start + tone.duration);

    oscillator.connect(gain);
    gain.connect(context.destination);
    oscillator.start(baseTime + tone.start);
    oscillator.stop(baseTime + tone.start + tone.duration + 0.02);
  }
}
