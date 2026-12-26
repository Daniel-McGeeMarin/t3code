import { translatableMessage } from "@t3tools/client-runtime/errors";
import { msg } from "gt-react-native";

import {
  VoiceTranscriptionError,
  throwIfVoiceTranscriptionAborted,
  type VoiceStreamingSession,
  type VoiceTranscriber,
} from "@t3tools/client-runtime/voice-input";
import type { SpeechUpload } from "@t3tools/shared/speech";

export type LiveEnvironmentStream = {
  readonly locale: string;
  readonly feedPcm16: (pcm16: Uint8Array) => void;
  readonly finish: () => Promise<string>;
  readonly cancel: () => void;
};

export function createEnvironmentTranscriber(input: {
  readonly canSend: () => boolean;
  readonly prepare: (signal: AbortSignal) => Promise<string>;
  readonly openStream?: (signal: AbortSignal) => Promise<LiveEnvironmentStream | null>;
  readonly bindPcmConsumer?: (consumer: ((pcm16: Uint8Array) => void) | null) => void;
  readonly readM4a?: ((path: string) => Promise<Uint8Array>) | undefined;
  readonly decode: (uri: string) => Promise<Uint8Array>;
  readonly upload: (pcm: SpeechUpload, signal: AbortSignal) => Promise<string>;
}): VoiceTranscriber {
  function check(signal: AbortSignal) {
    throwIfVoiceTranscriptionAborted(signal);
    if (!input.canSend()) {
      throw new VoiceTranscriptionError({
        code: "cancelled",
        ...translatableMessage(msg("Your transcription choice changed.")),
      });
    }
  }
  return {
    async prepare({ signal }) {
      check(signal);
      let locale = "auto";
      let liveStream: LiveEnvironmentStream | null = null;
      let streaming: VoiceStreamingSession | undefined;
      const detach = () => {
        input.bindPcmConsumer?.(null);
      };
      const onAbort = () => {
        detach();
        liveStream?.cancel();
      };
      signal.addEventListener("abort", onAbort, { once: true });
      const ready = (async () => {
        const opened = input.openStream ? await input.openStream(signal) : null;
        check(signal);
        if (opened) {
          locale = opened.locale;
          liveStream = opened;
          streaming = {
            finish: async ({ signal: finishSignal }) => {
              check(finishSignal);
              detach();
              const text = await opened.finish();
              check(finishSignal);
              return text;
            },
          };
          input.bindPcmConsumer?.(opened.feedPcm16);
          return;
        }
        const resolved = await input.prepare(signal);
        check(signal);
        locale = resolved;
      })();
      void ready.catch(() => {
        detach();
      });
      return {
        get locale() {
          return locale;
        },
        get streaming() {
          return streaming;
        },
        async start(_uri, { signal: startSignal }) {
          await ready;
          check(startSignal);
          return null;
        },
        async transcribe(uri, { signal: transcribeSignal }) {
          await ready;
          check(transcribeSignal);
          detach();
          const m4a = uri.endsWith(".m4a") ? input.readM4a : undefined;
          const decoded = await (m4a ?? input.decode)(uri);
          check(transcribeSignal);
          if (!decoded.length || (!m4a && decoded.length % 2)) {
            throw new VoiceTranscriptionError({
              code: "transcription-failed",
              ...translatableMessage(msg("This recording couldn’t be read. Try recording again.")),
            });
          }
          const text = await input.upload(
            m4a ? { m4a: decoded } : { s16le: decoded },
            transcribeSignal,
          );
          check(transcribeSignal);
          return text;
        },
      };
    },
  };
}
