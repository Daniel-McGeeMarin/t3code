import { msg } from "gt-react-native";

import { translatableError } from "@t3tools/client-runtime/errors";
import {
  throwIfVoiceTranscriptionAborted,
  type VoiceRecorder,
} from "@t3tools/client-runtime/voice-input";

type Subscription = { remove(): void };
type RecordingDestination = "local" | "environment";
type PcmChunkEvent = { readonly id?: string; readonly data: string };

const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function decodeBase64Bytes(input: string): Uint8Array {
  const clean = input.replace(/=+$/, "");
  const output = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let outIndex = 0;
  let buffer = 0;
  let bits = 0;
  for (let i = 0; i < clean.length; i++) {
    const value = BASE64_ALPHABET.indexOf(clean[i]!);
    if (value < 0) continue;
    buffer = (buffer << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      output[outIndex++] = (buffer >> bits) & 0xff;
    }
  }
  return outIndex === output.length ? output : output.subarray(0, outIndex);
}

export interface VoiceRecordingInput {
  readonly uid: string;
  readonly name: string;
  readonly type: string;
}

export interface NativeVoiceRecorder<TStatus, TRecorderState> {
  readonly uri: string | null;
  prepareToRecordAsync(): Promise<void>;
  record(): void;
  stop(): Promise<void>;
  getStatus(): TRecorderState;
  addListener(
    eventName: "recordingStatusUpdate",
    listener: (status: TStatus) => void,
  ): Subscription;
  setStreamPcm?(enabled: boolean): void;
  getAvailableInputs(): ReadonlyArray<VoiceRecordingInput>;
  setInput(uid: string): void | Promise<void>;
  cancelInputSelection?(): void;
  release(): void;
}

export interface LazyVoiceRecorder<TRecorderState> extends VoiceRecorder {
  getStatus(): TRecorderState | null;
  release(): void;
}

/** Construct lazily: cold startup blocks JS for tens of milliseconds and most composers never record. */
export function createLazyVoiceRecorder<TStatus, TRecorderState>(input: {
  readonly getDestination: () => RecordingDestination;
  readonly create: (
    destination: RecordingDestination,
  ) => NativeVoiceRecorder<TStatus, TRecorderState>;
  readonly onStatus: (status: TStatus) => void;
  readonly onPcmChunk?: (pcm16: Uint8Array) => void;
  readonly selectInput?: (inputs: ReadonlyArray<VoiceRecordingInput>) => VoiceRecordingInput | null;
}): LazyVoiceRecorder<TRecorderState> {
  let recorder: NativeVoiceRecorder<TStatus, TRecorderState> | null = null;
  let destination: RecordingDestination | null = null;
  let subscription: Subscription | null = null;
  let pcmSubscription: Subscription | null = null;
  let retired: NativeVoiceRecorder<TStatus, TRecorderState> | null = null;
  let retiredUri: string | null = null;
  let pending: Promise<unknown> = Promise.resolve();
  let abandonInputSelection: (() => void) | null = null;

  const track = <T>(promise: Promise<T>): Promise<T> => {
    pending = Promise.allSettled([pending, promise]).then(() => undefined);
    return promise;
  };

  const release = () => {
    const released = recorder;
    if (!released) return;
    abandonInputSelection?.();
    recorder = null;
    subscription?.remove();
    subscription = null;
    pcmSubscription?.remove();
    pcmSubscription = null;
    retired = released;
    void pending.then(() => {
      if (retired === released) {
        retiredUri = released.uri;
        retired = null;
      }
      released.release();
    });
  };

  return {
    get uri() {
      if (recorder) return recorder.uri;
      return retired ? retired.uri : retiredUri;
    },
    prepareToRecordAsync(signal) {
      const next = input.getDestination();
      if (next !== destination) release();
      if (!recorder) {
        recorder = input.create(next);
        destination = next;
        subscription = recorder.addListener("recordingStatusUpdate", input.onStatus);
        if (input.onPcmChunk && typeof recorder.setStreamPcm === "function") {
          const onPcmChunk = input.onPcmChunk;
          const streamingRecorder = recorder as NativeVoiceRecorder<TStatus, TRecorderState> & {
            addListener(
              eventName: "pcmChunk",
              listener: (event: PcmChunkEvent) => void,
            ): Subscription;
          };
          pcmSubscription = streamingRecorder.addListener("pcmChunk", (event) => {
            if (typeof event?.data === "string" && event.data.length > 0) {
              const bytes = decodeBase64Bytes(event.data);
              if (bytes.byteLength > 0) onPcmChunk(bytes);
            }
          });
        }
      }
      const prepared = recorder;
      return track(
        prepared.prepareToRecordAsync().then(async () => {
          if (signal) throwIfVoiceTranscriptionAborted(signal);
          if (!input.selectInput) return;
          let selected: VoiceRecordingInput | null;
          try {
            selected = input.selectInput(prepared.getAvailableInputs());
          } catch {
            return;
          }
          if (!selected) return;
          const uid = selected.uid;
          // Expo never settles a canceled coroutine function's promise, so stop waiting on abort.
          const abandoned = Promise.withResolvers<void>();
          const abandon = () => {
            prepared.cancelInputSelection?.();
            abandoned.resolve();
          };
          signal?.addEventListener("abort", abandon, { once: true });
          abandonInputSelection = abandon;
          try {
            await Promise.race([
              new Promise<void>((resolve) => resolve(prepared.setInput(uid))).catch(() => {}),
              abandoned.promise,
            ]);
            if (signal) throwIfVoiceTranscriptionAborted(signal);
          } finally {
            signal?.removeEventListener("abort", abandon);
            if (abandonInputSelection === abandon) abandonInputSelection = null;
          }
        }),
      );
    },
    record() {
      if (!recorder) throw translatableError(msg("The voice recorder isn’t ready. Try again."));
      recorder.record();
    },
    stop() {
      return recorder ? track(recorder.stop()) : Promise.resolve();
    },
    getStatus() {
      return recorder ? recorder.getStatus() : null;
    },
    release,
  };
}
