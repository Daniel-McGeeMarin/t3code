import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const SOUND_SECONDS = 0.6;

const audio = { currentTime: 0, started: 0 };

class FakeAudioContext {
  state = "running";
  destination = {};
  get currentTime() {
    return audio.currentTime;
  }
  resume() {
    return Promise.resolve();
  }
  decodeAudioData() {
    return Promise.resolve({ duration: SOUND_SECONDS });
  }
  createGain() {
    return {
      gain: {
        setValueAtTime() {},
        linearRampToValueAtTime() {},
        exponentialRampToValueAtTime() {},
      },
      connect() {},
      disconnect() {},
    };
  }
  createOscillator() {
    return {
      frequency: { value: 0 },
      connect: (node: GainNode) => node,
      start() {
        audio.started++;
      },
      stop() {},
    };
  }
  createBufferSource() {
    return {
      buffer: null,
      connect() {},
      start() {
        audio.started += 1;
      },
    };
  }
}

async function loadUnlocked() {
  const notifications = await import("./threadNotifications");
  notifications.unlockNotificationAudio();
  return notifications;
}

beforeEach(() => {
  vi.resetModules();
  audio.currentTime = 0;
  audio.started = 0;
  vi.stubGlobal("AudioContext", FakeAudioContext);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ arrayBuffer: async () => new ArrayBuffer(0) })),
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("playNotificationSound", () => {
  it("preloads both sounds on unlock and reuses them for playback", async () => {
    const { unlockNotificationAudio, playNotificationSound } = await loadUnlocked();
    expect(fetch).toHaveBeenCalledTimes(2);
    unlockNotificationAudio();
    await playNotificationSound("completion", () => true);
    await playNotificationSound("input", () => true);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(audio.started).toBe(2);
  });
});

it("chimes once per fresh ring and repeats until the last thread is silenced", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("document", new EventTarget());
  const { createRingChime } = await import("./threadNotifications");
  const chime = createRingChime();
  chime.update(new Map([["first", "1"]]));
  chime.update(new Map([["first", "1"]]));
  expect(audio.started).toBe(2);
  chime.update(
    new Map([
      ["first", "2"],
      ["second", "1"],
    ]),
  );
  chime.update(new Map([["second", "1"]]));
  expect(audio.started).toBe(4);
  vi.advanceTimersByTime(6000);
  expect(audio.started).toBe(6);
  chime.update(new Map());
  vi.advanceTimersByTime(12000);
  expect(audio.started).toBe(6);
  expect(vi.getTimerCount()).toBe(0);
});

it("retries suspended audio on a gesture and never restarts a silenced chime", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("document", new EventTarget());
  let allowed = false;
  vi.stubGlobal(
    "AudioContext",
    class extends FakeAudioContext {
      override state = "suspended";
      override resume() {
        if (!allowed) return Promise.reject(new Error("Gesture required"));
        this.state = "running";
        return Promise.resolve();
      }
    },
  );
  const { createRingChime } = await import("./threadNotifications");
  const chime = createRingChime();
  chime.update(new Map([["a", "1"]]));
  expect(audio.started).toBe(0);
  allowed = true;
  document.dispatchEvent(new Event("pointerdown"));
  await vi.advanceTimersByTimeAsync(0);
  expect(audio.started).toBe(2);
  chime.stop();
  document.dispatchEvent(new Event("keydown"));
  await vi.advanceTimersByTimeAsync(6000);
  expect(audio.started).toBe(2);
});
