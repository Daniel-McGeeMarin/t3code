import {
  SpeechSynthesisError,
  type CloudSpeechSynthesisProvider,
  type SpeechSynthesisProvider,
  type SpeechSynthesisRequest,
  type SpeechSynthesisCatalog,
  type SpeechSynthesisWord,
} from "@t3tools/contracts/readAloud";
import type { SecretReference } from "@t3tools/contracts/secretReference";
import type { ServerSettingsError } from "@t3tools/contracts/settings";
import { SettingsSecretValue, isSecretReference } from "@t3tools/contracts/settingsSecretValue";
import {
  CloudSpeechApiKey,
  CloudSpeechError,
  CloudSpeechModel,
  CloudSpeechModelId,
  SPEECH_STREAM_MAX_CHUNK_BYTES,
  type SpeechStreamText,
  EnvironmentSpeechTranscriptionResult,
  type CloudSpeechKeys,
  type CloudSpeechProvider,
  type SpeechAudioEncoding,
  type SpeechTranscriptionOptions,
} from "@t3tools/contracts/speech";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import { splitReadAloudSpans } from "@t3tools/shared/read-aloud";
import {
  cloudSpeechLanguages,
  effectiveSpeechLanguage,
  encodeSpeechPcm16,
  encodeSpeechWav,
} from "@t3tools/shared/speech";
import * as Context from "effect/Context";
import * as ByteSize from "effect/ByteSize";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";
import * as Queue from "effect/Queue";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as HttpBody from "effect/http/HttpBody";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";
import { isEncodableFormat, MAX_SYNTHESIS_BYTES, streamingMp3Encoder } from "./synthesisAudio.ts";
import { loadUndici } from "../outboundHttp.ts";
import * as ServerSettings from "../serverSettings.ts";
import { requireSettingsSecret } from "../secrets/settingsSecretValue.ts";
import { applySpeechAliases, speechRecognitionWords } from "./customWords.ts";
import { removeSpeechFillerWords } from "./fillerWords.ts";
import {
  decodeSpeechPcm,
  SpeechInvalidAudioError,
  type SpeechStreamWire,
} from "./SpeechService.ts";
import { alignedWords, mp3Duration, type CharacterAlignment } from "./synthesisTimings.ts";

const isSynthesisError = Schema.is(SpeechSynthesisError);

const readSynthesisBody = Effect.fn("CloudSpeech.readSynthesisBody")(function* (
  response: HttpClientResponse.HttpClientResponse,
  provider: SpeechSynthesisProvider,
  limit: number,
) {
  const chunks: Uint8Array[] = [];
  let size = 0;
  const unavailable = (cause?: unknown) =>
    isSynthesisError(cause)
      ? cause
      : new SpeechSynthesisError({ provider, reason: "unavailable", cause });
  yield* response.stream.pipe(
    Stream.runForEach((chunk) => {
      size += chunk.byteLength;
      if (size > limit) return Effect.fail(unavailable());
      chunks.push(chunk);
      return Effect.void;
    }),
    Effect.mapError(unavailable),
  );
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
});

const decodeXaiSynthesisCatalog = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({ voices: Schema.Array(Schema.Struct({ voice_id: Schema.String })) }),
  ),
);

const decodeOpenRouterSynthesisCatalog = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      data: Schema.Array(
        Schema.Struct({
          id: Schema.String,
          name: Schema.optionalKey(Schema.String),
          supported_voices: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.String))),
        }),
      ),
    }),
  ),
);

const decodeElevenLabsModels = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Array(
      Schema.Struct({
        model_id: Schema.String,
        name: Schema.optionalKey(Schema.String),
        can_do_text_to_speech: Schema.optionalKey(Schema.Boolean),
      }),
    ),
  ),
);

// `alignment` follows the request text; `normalized_alignment` follows ElevenLabs' rewrite of it.
const decodeElevenLabsTimedChunk = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      audio_base64: Schema.NullOr(Schema.String),
      alignment: Schema.optionalKey(
        Schema.NullOr(
          Schema.Struct({
            characters: Schema.Array(Schema.String),
            character_start_times_seconds: Schema.Array(Schema.Finite),
            character_end_times_seconds: Schema.Array(Schema.Finite),
          }),
        ),
      ),
    }),
  ),
);

const decodeElevenLabsVoices = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      voices: Schema.Array(Schema.Struct({ voice_id: Schema.String, name: Schema.String })),
    }),
  ),
);

const endpoints = {
  openai: { url: "https://api.openai.com/v1/audio/transcriptions", model: "gpt-transcribe" },
  xai: { url: "https://api.x.ai/v1/stt", model: "grok-voice-transcribe-2.0" },
  openrouter: { url: "https://openrouter.ai/api/v1/audio/transcriptions" },
  elevenlabs: { url: "https://api.elevenlabs.io/v1/speech-to-text", model: "scribe_v3" },
  deepgram: { url: "https://api.deepgram.com/v1/listen", model: "nova-3" },
};
const ELEVENLABS_API = "https://api.elevenlabs.io";
// Library voices list every verified language, up to about 28 KB each, so 100 can pass 1 MiB.
const MAX_ELEVENLABS_CATALOG_BYTES = 4 * 1024 * 1024;
const ELEVENLABS_DEFAULT_MODEL = "eleven_multilingual_v2";
// George, a premade voice every account has, as in ElevenLabs' own examples.
const ELEVENLABS_DEFAULT_VOICE = "JBFqnCBsd6RMkjVDRZzb";
// ElevenLabs uses xi-api-key; Deepgram uses Token auth; the rest take a bearer token.
const authorize = (provider: CloudSpeechProvider, key: string) =>
  provider === "elevenlabs"
    ? HttpClientRequest.setHeader("xi-api-key", key)
    : provider === "deepgram"
      ? HttpClientRequest.setHeader("authorization", `Token ${key}`)
      : HttpClientRequest.bearerToken(Redacted.make(key));
const OPENROUTER_CATALOG_URL =
  "https://openrouter.ai/api/v1/models?output_modalities=transcription&zdr=true";
const isApiKey = Schema.is(CloudSpeechApiKey);
const isModelId = Schema.is(CloudSpeechModelId);
const sameCredential = Schema.toEquivalence(SettingsSecretValue);
const OpenRouterCatalog = Schema.Struct({
  data: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.optionalKey(Schema.String) })),
});
const DeepgramTranscriptionResponse = Schema.Struct({
  results: Schema.Struct({
    channels: Schema.Array(
      Schema.Struct({
        alternatives: Schema.Array(Schema.Struct({ transcript: Schema.String })),
      }),
    ),
  }),
});
const decodeDeepgramStreamMessage = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      type: Schema.String,
      is_final: Schema.optionalKey(Schema.Boolean),
      start: Schema.optionalKey(Schema.Finite),
      duration: Schema.optionalKey(Schema.Finite),
      channel: Schema.optionalKey(
        Schema.Struct({
          alternatives: Schema.Array(Schema.Struct({ transcript: Schema.String })),
        }),
      ),
    }),
  ),
);

export type CloudSpeechWebSocketHandle = {
  readonly handshakeStatus?: () => number | undefined;
  readonly readyState: number;
  send(data: string | Uint8Array): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: "open", listener: () => void, options?: { once?: boolean }): void;
  addEventListener(
    type: "message",
    listener: (event: { readonly data: unknown }) => void,
    options?: { once?: boolean },
  ): void;
  addEventListener(
    type: "error",
    listener: (event: unknown) => void,
    options?: { once?: boolean },
  ): void;
  addEventListener(
    type: "close",
    listener: (event: {
      readonly code?: number;
      readonly reason?: string;
      readonly wasClean?: boolean;
    }) => void,
    options?: { once?: boolean },
  ): void;
};

/** Optional WebSocket factory override used by tests for cloud streaming providers. */
export class CloudSpeechWebSocket extends Context.Service<
  CloudSpeechWebSocket,
  (url: string, headers: Readonly<Record<string, string>>) => CloudSpeechWebSocketHandle
>()("t3/speech/CloudSpeech/CloudSpeechWebSocket") {}

const STREAM_MIN_CHUNK_SAMPLES = 4 * 16_000;
const STREAM_MAX_CHUNK_SAMPLES = 20 * 16_000;
const STREAM_PAUSE_RMS = 0.012;
const STREAM_SPEECH_RMS = 0.02;
const STREAM_PAUSE_FRAMES = 18; // 360 ms at 20 ms/frame

function buildDeepgramStreamUrl(language: string, options: SpeechTranscriptionOptions): string {
  const url = new URL("wss://api.deepgram.com/v1/listen");
  url.searchParams.set("model", endpoints.deepgram.model);
  url.searchParams.set("encoding", "linear16");
  url.searchParams.set("sample_rate", String(SAMPLE_RATE));
  url.searchParams.set("channels", "1");
  url.searchParams.set("smart_format", "true");
  url.searchParams.set("interim_results", "true");
  url.searchParams.set("endpointing", "300");
  url.searchParams.set("language", language !== "auto" ? language : "multi");
  url.searchParams.set(
    "filler_words",
    String(!options.speechRemoveFillerWords || Boolean(options.speechCorrectionWord)),
  );
  for (const term of speechRecognitionWords(
    options.speechHints,
    options.speechCustomWords.map(({ term }) => term),
  )) {
    url.searchParams.append("keyterm", term);
  }
  return url.toString();
}

export type CloudSpeechStream = {
  readonly feed: (
    pcm: Uint8Array,
  ) => Effect.Effect<
    { readonly revision: number; readonly text: SpeechStreamText | null },
    CloudSpeechError | SpeechInvalidAudioError | ServerSettingsError
  >;
  readonly finish: Effect.Effect<
    string,
    CloudSpeechError | SpeechInvalidAudioError | ServerSettingsError
  >;
};

const MAX_UNFINALIZED_BYTES = 10 * 1024 * 1024;
const REPLAY_FRAME_BYTES = 32 * 1024;

function transientSpeechFailure(error: CloudSpeechError | ServerSettingsError) {
  return (
    error._tag === "CloudSpeechError" &&
    (error.reason === "unavailable" || error.reason === "rate-limit")
  );
}

function socketFailure(cause: unknown) {
  const message =
    typeof cause === "object" && cause !== null && "message" in cause
      ? String(cause.message)
      : String(cause);
  return new CloudSpeechError({
    provider: "deepgram",
    reason: /\b(?:401|402|403)\b/.test(message)
      ? "rejected-key"
      : /\b429\b/.test(message)
        ? "rate-limit"
        : "unavailable",
    cause,
  });
}

const startDeepgramStream = Effect.fn("CloudSpeech.startDeepgramStream")(function* (
  options: SpeechTranscriptionOptions,
  wire: SpeechStreamWire,
  open: () => CloudSpeechWebSocketHandle,
  session: {
    readonly ensureCredentialUnchanged: Effect.Effect<void, CloudSpeechError | ServerSettingsError>;
    readonly finalize: (parts: ReadonlyArray<string>) => string;
    readonly transcribeTail: (
      samples: Float32Array,
    ) => Effect.Effect<string, CloudSpeechError | ServerSettingsError>;
  },
) {
  const committedParts: string[] = [];
  let tentative = "";
  let revision = 0;
  let finishing = false;
  let failure: CloudSpeechError | ServerSettingsError | undefined;
  const getFailure = () => failure;
  const unavailable = () => new CloudSpeechError({ provider: "deepgram", reason: "unavailable" });

  // Audio offsets in the queue are absolute. Each socket reports timestamps relative
  // to the first byte replayed on that socket, even after several reconnects.
  const unfinalizedChunks: Uint8Array[] = [];
  let head = 0;
  let end = 0;
  const prune = (through: number) => {
    while (through > head && unfinalizedChunks.length) {
      const chunk = unfinalizedChunks[0]!;
      const count = Math.min(through - head, chunk.byteLength);
      if (count === chunk.byteLength) unfinalizedChunks.shift();
      else unfinalizedChunks[0] = chunk.subarray(count);
      head += count;
    }
  };

  type Connection = {
    readonly socket: CloudSpeechWebSocketHandle;
    readonly closed: Deferred.Deferred<boolean>;
    readonly send: (bytes: Uint8Array) => void;
    ready: boolean;
  };
  let current: Connection | undefined;
  const retire = () => {
    const previous = current;
    current = undefined;
    if (previous && previous.socket.readyState <= 1) {
      try {
        previous.socket.close(1000);
      } catch {}
    }
  };
  yield* Effect.addFinalizer(() => Effect.sync(retire));

  const connect = Effect.gen(function* () {
    retire();
    const socket = yield* Effect.try({ try: open, catch: socketFailure });
    const opened = Deferred.makeUnsafe<void, CloudSpeechError>();
    const closed = Deferred.makeUnsafe<boolean>();
    const base = head;
    let sent = base;
    let ended = false;
    const disconnect = (error: CloudSpeechError, clean = false) => {
      if (current !== connection) return;
      if (error.reason === "rejected-key") failure = error;
      ended = true;
      connection.ready = false;
      Deferred.doneUnsafe(opened, Exit.fail(error));
      Deferred.doneUnsafe(closed, Exit.succeed(clean));
    };
    const connection: Connection = {
      socket,
      closed,
      ready: false,
      send(bytes) {
        if (socket.readyState !== 1) return disconnect(unavailable());
        try {
          sent += bytes.byteLength;
          socket.send(bytes);
        } catch (cause) {
          disconnect(socketFailure(cause));
        }
      },
    };
    current = connection;
    socket.addEventListener("message", ({ data }) => {
      if (current !== connection || ended || typeof data !== "string") return;
      let message;
      try {
        message = decodeDeepgramStreamMessage(data);
      } catch {
        return;
      }
      if (message.type === "Error") return disconnect(socketFailure(data));
      if (message.type !== "Results") return;
      const transcript = message.channel?.alternatives[0]?.transcript.trim() ?? "";
      if (message.is_final) {
        if (transcript) committedParts.push(transcript);
        tentative = "";
        revision += 1;
        const { start, duration } = message;
        if (start === undefined || duration === undefined) prune(sent);
        else if (start >= 0 && duration >= 0) {
          const through = base + Math.floor((start + duration) * SAMPLE_RATE) * 2;
          prune(Math.min(sent, through));
        }
      } else if (transcript !== tentative) {
        tentative = transcript;
        revision += 1;
      }
    });
    socket.addEventListener("error", (event) =>
      disconnect(socketFailure(socket.handshakeStatus?.() ?? event)),
    );
    socket.addEventListener("close", ({ code, wasClean }) => {
      const rejected = code === 1008 || code === 4001 || code === 4003;
      disconnect(
        rejected
          ? new CloudSpeechError({ provider: "deepgram", reason: "rejected-key" })
          : unavailable(),
        finishing && code === 1000 && wasClean !== false,
      );
    });
    socket.addEventListener(
      "open",
      () => {
        if (current !== connection || ended || finishing) return;
        // Replay and publish readiness in one turn. A concurrent feed can only run
        // before the snapshot or after every queued frame has been sent.
        for (const chunk of unfinalizedChunks.slice()) {
          for (let offset = 0; offset < chunk.byteLength; offset += REPLAY_FRAME_BYTES) {
            connection.send(chunk.subarray(offset, offset + REPLAY_FRAME_BYTES));
            if (ended) return;
          }
        }
        connection.ready = true;
        Deferred.doneUnsafe(opened, Exit.void);
      },
      { once: true },
    );
    yield* Deferred.await(opened).pipe(
      Effect.timeoutOrElse({ duration: "15 seconds", orElse: () => Effect.fail(unavailable()) }),
    );
    return connection;
  }).pipe(Effect.onError(() => Effect.sync(retire)));

  const initial = yield* connect;
  const monitor = yield* Effect.gen(function* () {
    let connection = initial;
    while (!finishing) {
      yield* Deferred.await(connection.closed);
      if (finishing || getFailure()) return;
      retire();
      connection = yield* Effect.gen(function* () {
        let delay = 250;
        while (true) {
          yield* Effect.sleep(delay);
          yield* session.ensureCredentialUnchanged;
          const result = yield* Effect.result(connect);
          if (Result.isSuccess(result)) return result.success;
          if (!transientSpeechFailure(result.failure)) return yield* result.failure;
          delay = Math.min(delay * 2, 3000);
        }
      }).pipe(
        Effect.timeoutOrElse({ duration: "90 seconds", orElse: () => Effect.fail(unavailable()) }),
      );
    }
  }).pipe(
    Effect.catch((error) =>
      Effect.sync(() => {
        failure = error;
        retire();
      }),
    ),
    Effect.forkScoped,
  );

  const liveText = (): SpeechStreamText | null => {
    if (!wire.partialText) return null;
    const committed = applySpeechAliases(
      joinCloudTranscripts(committedParts),
      options.speechCustomWords,
    );
    const liveTentative = applySpeechAliases(tentative, options.speechCustomWords);
    return committed || liveTentative ? { committed, tentative: liveTentative } : null;
  };
  return {
    feed: Effect.fn("CloudSpeech.feedWebSocket")(function* (bytes: Uint8Array) {
      if (failure) return yield* failure;
      if (
        bytes.byteLength > SPEECH_STREAM_MAX_CHUNK_BYTES ||
        !bytes.byteLength ||
        bytes.byteLength % 2 !== 0
      ) {
        return yield* new SpeechInvalidAudioError({
          byteLength: bytes.byteLength,
          message: "Invalid PCM audio.",
        });
      }
      const linear16 = yield* Effect.try({
        try: () =>
          wire.audioEncoding === "pcm16"
            ? Uint8Array.from(bytes)
            : encodeSpeechPcm16(decodeSpeechPcm(bytes, "float32")),
        catch: () =>
          new SpeechInvalidAudioError({
            byteLength: bytes.byteLength,
            message: "Invalid PCM audio.",
          }),
      });
      if (end - head + linear16.byteLength > MAX_UNFINALIZED_BYTES) {
        if (!current?.ready) return yield* unavailable();
        prune(end + linear16.byteLength - MAX_UNFINALIZED_BYTES);
      }
      unfinalizedChunks.push(linear16);
      end += linear16.byteLength;
      if (current?.ready) current.send(linear16);
      const error = getFailure();
      if (error) return yield* error;
      return { revision, text: liveText() };
    }),
    finish: Effect.gen(function* () {
      finishing = true;
      yield* Fiber.interrupt(monitor);
      if (failure) return yield* failure;
      const connection = current;
      if (connection?.ready && connection.socket.readyState === 1) {
        const sent = yield* Effect.try({
          try: () => connection.socket.send('{"type":"CloseStream"}'),
          catch: socketFailure,
        }).pipe(Effect.result);
        if (Result.isFailure(sent) && !transientSpeechFailure(sent.failure))
          return yield* sent.failure;
        if (Result.isSuccess(sent)) {
          const clean = yield* Deferred.await(connection.closed).pipe(
            Effect.timeoutOption("15 seconds"),
          );
          const error = getFailure();
          if (error) return yield* error;
          if (Option.getOrElse(clean, () => false)) {
            return session.finalize(tentative ? [...committedParts, tentative] : committedParts);
          }
        }
      }
      retire();
      if (end === head) return session.finalize(committedParts);
      const tail = new Uint8Array(end - head);
      let offset = 0;
      for (const chunk of unfinalizedChunks) {
        tail.set(chunk, offset);
        offset += chunk.byteLength;
      }
      const text = yield* session.transcribeTail(decodeSpeechPcm(tail, "pcm16"));
      return session.finalize([...committedParts, text]);
    }),
  } satisfies CloudSpeechStream;
});

const OPENROUTER_DEFAULT_SYNTHESIS_MODEL = "qwen/qwen-audio-3.0-tts-flash";

function synthesisErrorReason(status: number): SpeechSynthesisError["reason"] {
  return status === 401 || status === 403
    ? "rejected-key"
    : status === 429
      ? "rate-limit"
      : "unavailable";
}

type SynthesisBackend = {
  catalog: Omit<SpeechSynthesisCatalog, "models" | "error">;
  models: Effect.Effect<
    { models: SpeechSynthesisCatalog["models"] },
    SpeechSynthesisError | ServerSettingsError
  >;
  request: (
    input: SpeechSynthesisRequest,
  ) => Effect.Effect<
    HttpClientRequest.HttpClientRequest,
    SpeechSynthesisError | ServerSettingsError
  >;
  /** Raw PCM responses are encoded to MP3 here; MP3 responses stream through unchanged. */
  pcmFormat?: (
    response: HttpClientResponse.HttpClientResponse,
    input: SpeechSynthesisRequest,
  ) => { readonly rate: number; readonly channels: number } | undefined;
  errorReason: (status: number) => SpeechSynthesisError["reason"];
  /** Responses that interleave audio with timings for each character of the request text. */
  alignedAudio?: (
    response: HttpClientResponse.HttpClientResponse,
  ) => Stream.Stream<
    { readonly audio: Uint8Array; readonly alignment: CharacterAlignment | null },
    unknown
  >;
};

/**
 * MP3 audio, the words of the request text that the audio so far speaks, or the mono PCM that
 * MP3 was encoded from, starting `startSeconds` into the stream, for timing words it lacks.
 */
export type SpeechSynthesisPart =
  | Uint8Array
  | { readonly words: ReadonlyArray<SpeechSynthesisWord> }
  | {
      readonly pcm: Int16Array;
      readonly rate: number;
      readonly startSeconds: number;
      /** The request text this audio speaks, which word timing aligns it to. */
      readonly span: { readonly start: number; readonly end: number };
    };

// gpt-4o-mini-tts accepts 2,000 tokens, which Chinese or Japanese reaches near 2,000 characters,
// and OpenRouter's Seed Audio accepts 3,000 characters. Pieces stream back to back, so small is cheap.
const CLOUD_SYNTHESIS_TEXT_LIMIT = 1000;
const XAI_SPEECH_RATE = 24_000;
const SYNTHESIS_STALL_TIMEOUT = "30 seconds";

const SAMPLE_RATE = 16_000;
// Keep each cloud upload under ~2 MB WAV (~2.6 MB base64 JSON) and 60 s of audio so long
// recordings stay below provider/gateway payload caps and upstream processing timeouts.
const MAX_CLOUD_CHUNK_SECONDS = 60;
const TARGET_CLOUD_CHUNK_SECONDS = 50;
const MIN_CLOUD_CHUNK_SECONDS = 20;
const MIN_CLOUD_TAIL_SECONDS = 5;
const MAX_CLOUD_CHUNK_SAMPLES = MAX_CLOUD_CHUNK_SECONDS * SAMPLE_RATE;
const TARGET_CLOUD_CHUNK_SAMPLES = TARGET_CLOUD_CHUNK_SECONDS * SAMPLE_RATE;
const MIN_CLOUD_CHUNK_SAMPLES = MIN_CLOUD_CHUNK_SECONDS * SAMPLE_RATE;
const MIN_CLOUD_TAIL_SAMPLES = MIN_CLOUD_TAIL_SECONDS * SAMPLE_RATE;
const ENERGY_FRAME_SAMPLES = 320; // 20 ms at 16 kHz
const PAUSE_WINDOW_FRAMES = 10; // 200 ms sliding window
const CLOUD_CHUNK_CONCURRENCY = 2;
const SPACELESS_SCRIPT_CHAR =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;

type WavInput = Parameters<typeof encodeSpeechWav>[0];

export function splitCloudSpeechAudio(samples: Float32Array): Float32Array[];
export function splitCloudSpeechAudio(samples: WavInput): WavInput[];
export function splitCloudSpeechAudio(input: WavInput): WavInput[] {
  if (
    input instanceof Float32Array
      ? input.length <= MAX_CLOUD_CHUNK_SAMPLES
      : input.s16le.byteLength <= MAX_CLOUD_CHUNK_SAMPLES * 2
  )
    return [input];
  // Compute pause locations directly on the wire samples, even for unaligned PCM16 frames.
  const samples =
    input instanceof Float32Array
      ? input
      : new DataView(input.s16le.buffer, input.s16le.byteOffset, input.s16le.byteLength);
  const length = samples instanceof Float32Array ? samples.length : samples.byteLength / 2;
  const slice = (start: number, end: number) =>
    input instanceof Float32Array
      ? input.subarray(start, end)
      : { s16le: input.s16le.subarray(start * 2, end * 2) };
  const frameCount = Math.ceil(length / ENERGY_FRAME_SAMPLES);
  const prefixRms = new Float64Array(frameCount + 1);
  for (let frame = 0; frame < frameCount; frame++) {
    const begin = frame * ENERGY_FRAME_SAMPLES;
    const end = Math.min(length, begin + ENERGY_FRAME_SAMPLES);
    let energy = 0;
    for (let i = begin; i < end; i++) {
      const sample =
        samples instanceof Float32Array ? samples[i]! : samples.getInt16(i * 2, true) / 32768;
      energy += sample * sample;
    }
    prefixRms[frame + 1] = prefixRms[frame]! + Math.sqrt(energy / Math.max(1, end - begin));
  }
  const halfWindow = Math.floor(PAUSE_WINDOW_FRAMES / 2);
  const chunks: WavInput[] = [];
  let start = 0;
  while (length - start > MAX_CLOUD_CHUNK_SAMPLES) {
    const remaining = length - start;
    const balancedSplit = remaining < MAX_CLOUD_CHUNK_SAMPLES + MIN_CLOUD_TAIL_SAMPLES;
    const minCut =
      start +
      (balancedSplit
        ? Math.max(MIN_CLOUD_TAIL_SAMPLES, Math.floor(remaining / 4))
        : MIN_CLOUD_CHUNK_SAMPLES);
    const maxCut =
      start + (balancedSplit ? remaining - MIN_CLOUD_TAIL_SAMPLES : MAX_CLOUD_CHUNK_SAMPLES);
    const target = start + (balancedSplit ? Math.floor(remaining / 2) : TARGET_CLOUD_CHUNK_SAMPLES);
    const firstFrame = Math.max(1, Math.ceil(minCut / ENERGY_FRAME_SAMPLES));
    const lastFrame = Math.min(frameCount - 1, Math.floor(maxCut / ENERGY_FRAME_SAMPLES));
    let bestCut = Math.min(maxCut, Math.max(minCut, target));
    let bestCost = Number.POSITIVE_INFINITY;
    for (let frame = firstFrame; frame <= lastFrame; frame++) {
      const left = Math.max(0, frame - halfWindow);
      const right = Math.min(frameCount, frame + halfWindow);
      const windowRms = (prefixRms[right]! - prefixRms[left]!) / Math.max(1, right - left);
      const cut = frame * ENERGY_FRAME_SAMPLES;
      const distanceSeconds = Math.abs(cut - target) / SAMPLE_RATE;
      const cost = windowRms + distanceSeconds * 0.0005;
      if (cost < bestCost) {
        bestCost = cost;
        bestCut = cut;
      }
    }
    const cut = Math.min(maxCut, Math.max(minCut, bestCut));
    chunks.push(slice(start, cut));
    start = cut;
  }
  if (start < length) chunks.push(slice(start, length));
  return chunks;
}

export function joinCloudTranscripts(parts: ReadonlyArray<string>): string {
  let result = "";
  for (const raw of parts) {
    const part = raw.trim();
    if (!part) continue;
    if (!result) {
      result = part;
      continue;
    }
    const lastChar = Array.from(result).at(-1) ?? "";
    const firstChar = Array.from(part)[0] ?? "";
    result +=
      SPACELESS_SCRIPT_CHAR.test(lastChar) && SPACELESS_SCRIPT_CHAR.test(firstChar)
        ? part
        : ` ${part}`;
  }
  return result;
}

function elevenLabsAudioBody(audio: File, language: string, options: SpeechTranscriptionOptions) {
  const form = new FormData();
  form.set("model_id", endpoints.elevenlabs.model);
  if (language !== "auto") form.set("language_code", language);
  // Scribe accepts key terms of up to 50 characters and five words.
  for (const term of speechRecognitionWords(
    options.speechHints,
    options.speechCustomWords.map(({ term }) => term),
    (term) => term.length <= 50 && term.split(/\s+/).length <= 5,
  )) {
    form.append("keyterms", term);
  }
  form.set("tag_audio_events", "false");
  form.set("file", audio);
  return HttpClientRequest.bodyFormData(form);
}

function audioBody(
  provider: "openai" | "xai",
  audio: File,
  language: string,
  options: SpeechTranscriptionOptions,
) {
  const form = new FormData();
  form.set("model", endpoints[provider].model);
  if (language !== "auto") form.set(provider === "openai" ? "languages[]" : "language", language);
  for (const term of speechRecognitionWords(
    options.speechHints,
    options.speechCustomWords.map(({ term }) => term),
    provider === "openai" ? (term) => !/[<>\r\n]/.test(term) : undefined,
  )) {
    form.append(provider === "openai" ? "keywords[]" : "keyterm", term);
  }
  if (provider === "xai") {
    if (language !== "auto") form.set("format", "true");
    form.set(
      "filler_words",
      String(!options.speechRemoveFillerWords || Boolean(options.speechCorrectionWord)),
    );
    if (!options.speechSilenceFiltering) form.set("vad_threshold", "0");
  }
  // xAI ignores options that follow the file part.
  form.set("file", audio);
  return HttpClientRequest.bodyFormData(form);
}

function openRouterBody(model: string, audio: Uint8Array, language: string, format: "wav" | "m4a") {
  return HttpClientRequest.bodyJsonUnsafe({
    model,
    input_audio: {
      data: Buffer.from(audio.buffer, audio.byteOffset, audio.byteLength).toString("base64"),
      format,
    },
    ...(language !== "auto" ? { language } : {}),
    provider: { zdr: true },
  });
}

function deepgramRequest(
  audio: Uint8Array,
  contentType: string,
  language: string,
  options: SpeechTranscriptionOptions,
) {
  const url = new URL(endpoints.deepgram.url);
  url.searchParams.set("model", endpoints.deepgram.model);
  url.searchParams.set("smart_format", "true");
  if (language !== "auto") {
    url.searchParams.set("language", language);
  } else {
    url.searchParams.set("detect_language", "true");
  }
  url.searchParams.set(
    "filler_words",
    String(!options.speechRemoveFillerWords || Boolean(options.speechCorrectionWord)),
  );
  for (const term of speechRecognitionWords(
    options.speechHints,
    options.speechCustomWords.map(({ term }) => term),
  )) {
    url.searchParams.append("keyterm", term);
  }
  return HttpClientRequest.post(url.toString()).pipe(
    HttpClientRequest.setBody(HttpBody.uint8Array(audio, contentType)),
  );
}

export class CloudSpeech extends Context.Service<
  CloudSpeech,
  {
    readonly synthesisModels: (
      provider: CloudSpeechSynthesisProvider,
    ) => Effect.Effect<SpeechSynthesisCatalog, SpeechSynthesisError | ServerSettingsError>;
    /** MP3 that streams through as the provider produces it, with word timings where it has them. */
    readonly stream: (
      provider: CloudSpeechSynthesisProvider,
      request: SpeechSynthesisRequest,
    ) => Stream.Stream<SpeechSynthesisPart, SpeechSynthesisError | ServerSettingsError>;
    readonly configured: (
      warm?: CloudSpeechProvider,
    ) => Effect.Effect<CloudSpeechKeys, ServerSettingsError>;
    /** OpenRouter's public transcription catalog, cached briefly on this server. */
    readonly models: Effect.Effect<ReadonlyArray<CloudSpeechModel>, CloudSpeechError>;
    readonly setKey: (
      provider: CloudSpeechProvider,
      key: Redacted.Redacted<string> | SecretReference | null,
    ) => Effect.Effect<void, ServerSettingsError>;
    readonly transcribe: (
      provider: CloudSpeechProvider,
      pcm: Uint8Array,
      options: SpeechTranscriptionOptions,
      model?: string | undefined,
      encoding?: SpeechAudioEncoding | "m4a",
    ) => Effect.Effect<string, CloudSpeechError | SpeechInvalidAudioError | ServerSettingsError>;
    readonly startStream: (
      provider: CloudSpeechProvider,
      options: SpeechTranscriptionOptions,
      wire?: SpeechStreamWire,
      model?: string | undefined,
    ) => Effect.Effect<
      CloudSpeechStream,
      CloudSpeechError | SpeechInvalidAudioError | ServerSettingsError,
      Scope.Scope
    >;
  }
>()("t3/speech/CloudSpeech") {}

export const layer = Layer.effect(
  CloudSpeech,
  Effect.gen(function* () {
    const settings = yield* ServerSettings.ServerSettingsService;
    const resolver = yield* SecretResolver.SecretResolver;
    const http = yield* HttpClient.HttpClient;
    const scope = yield* Effect.scope;
    const credentials = settings.getSettings.pipe(
      Effect.map((value) => value.cloudSpeechCredentials),
    );
    const resolveKey = Effect.fn("CloudSpeech.resolveKey")(function* <E>(
      source: SettingsSecretValue | undefined,
      failure: (reason: "missing-key" | "unreadable-key", cause?: unknown) => E,
    ) {
      if (!source) return yield* Effect.fail(failure("missing-key"));
      if (isSecretReference(source)) yield* resolver.invalidate([source]);
      const key = yield* requireSettingsSecret(resolver, source).pipe(
        Effect.mapError((cause) => failure("unreadable-key", cause)),
      );
      if (!isApiKey(key)) return yield* Effect.fail(failure("unreadable-key"));
      return key;
    });
    const execute = (request: HttpClientRequest.HttpClientRequest) =>
      http
        .execute(request)
        .pipe(
          Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
          Effect.provideService(HttpClient.TracerPropagationEnabled, false),
        );
    const fetchCatalog = Effect.fn("CloudSpeech.catalog")(function* () {
      const unavailable = () =>
        new CloudSpeechError({ provider: "openrouter", reason: "unavailable" });
      const response = yield* execute(HttpClientRequest.get(OPENROUTER_CATALOG_URL)).pipe(
        Effect.mapError(unavailable),
      );
      if (response.status < 200 || response.status >= 300) return yield* unavailable();
      const { data } = yield* HttpClientResponse.schemaBodyJson(OpenRouterCatalog)(response).pipe(
        Effect.mapError(unavailable),
      );
      return data.flatMap(({ id, name }) =>
        isModelId(id) ? [{ id, name: name?.trim() || id }] : [],
      );
    });
    // The catalog is public, so the cache holds no credential or consent state.
    const models = yield* Effect.cachedWithTTL(
      fetchCatalog().pipe(
        Effect.timeoutOrElse({
          duration: "10 seconds",
          orElse: () =>
            Effect.fail(new CloudSpeechError({ provider: "openrouter", reason: "unavailable" })),
        }),
      ),
      (exit) => (Exit.isSuccess(exit) ? "10 minutes" : 0),
    );
    const configured = Effect.fn("CloudSpeech.configured")(function* (warm?: CloudSpeechProvider) {
      const { openai, xai, openrouter, elevenlabs, deepgram } = yield* credentials;
      const keys: CloudSpeechKeys = {
        openai: Boolean(openai),
        xai: Boolean(xai),
        openrouter: Boolean(openrouter),
        elevenlabs: Boolean(elevenlabs),
        deepgram: Boolean(deepgram),
      };
      // Warm the public ZDR catalog while the user records so stopping does not wait on a cold fetch.
      if (warm === "openrouter" && keys.openrouter) {
        yield* models.pipe(Effect.ignore, Effect.forkIn(scope));
      }
      return keys;
    });
    const loadSynthesisModels = Effect.fn("CloudSpeech.synthesisModels")(
      function* (provider: CloudSpeechSynthesisProvider) {
        if (provider === "xai" || provider === "elevenlabs") {
          const source = (yield* credentials)[provider];
          const key = yield* resolveKey(
            source,
            (reason, cause) => new SpeechSynthesisError({ provider, reason, cause }),
          );
          const current = (yield* credentials)[provider];
          if (!source || !current || !sameCredential(source, current))
            return yield* new SpeechSynthesisError({ provider, reason: "key-changed" });
          const unavailable = (cause?: unknown) =>
            isSynthesisError(cause)
              ? cause
              : new SpeechSynthesisError({ provider, reason: "unavailable", cause });
          const get = Effect.fn("CloudSpeech.catalogRequest")(function* (url: string) {
            const response = yield* execute(
              HttpClientRequest.get(url).pipe(authorize(provider, key)),
            ).pipe(Effect.mapError(unavailable));
            if (response.status !== 200)
              return yield* new SpeechSynthesisError({
                provider,
                reason: synthesisErrorReason(response.status),
              });
            return new TextDecoder().decode(
              yield* readSynthesisBody(response, provider, MAX_ELEVENLABS_CATALOG_BYTES),
            );
          });
          if (provider === "elevenlabs") {
            const [models, { voices }] = yield* Effect.all([
              get(`${ELEVENLABS_API}/v1/models`).pipe(
                Effect.flatMap(decodeElevenLabsModels),
                Effect.mapError(unavailable),
              ),
              get(`${ELEVENLABS_API}/v2/voices?page_size=100`).pipe(
                Effect.flatMap(decodeElevenLabsVoices),
                Effect.mapError(unavailable),
              ),
            ]);
            const voiceIds = voices.map((voice) => voice.voice_id);
            const voiceNames = Object.fromEntries(
              voices.map((voice) => [voice.voice_id, voice.name]),
            );
            return {
              models: models
                .filter((model) => model.can_do_text_to_speech !== false)
                .map((model) => ({
                  id: model.model_id,
                  name: model.name || model.model_id,
                  voices: voiceIds,
                  voiceNames,
                })),
            };
          }
          const response = yield* execute(
            HttpClientRequest.get("https://api.x.ai/v1/tts/voices").pipe(
              HttpClientRequest.bearerToken(Redacted.make(key)),
            ),
          ).pipe(Effect.mapError(unavailable));
          if (response.status !== 200) return yield* unavailable();
          const catalog = yield* decodeXaiSynthesisCatalog(
            new TextDecoder().decode(yield* readSynthesisBody(response, provider, 1024 * 1024)),
          ).pipe(Effect.mapError(unavailable));
          return {
            models: [
              {
                id: "grok-tts",
                name: "Grok TTS",
                voices: catalog.voices.map((voice) => voice.voice_id),
              },
            ],
          };
        }
        const unavailable = (cause?: unknown) =>
          isSynthesisError(cause)
            ? cause
            : new SpeechSynthesisError({ provider, reason: "unavailable", cause });
        const response = yield* execute(
          HttpClientRequest.get("https://openrouter.ai/api/v1/models?output_modalities=speech"),
        ).pipe(Effect.mapError(unavailable));
        if (response.status !== 200) return yield* unavailable();
        const catalog = yield* decodeOpenRouterSynthesisCatalog(
          new TextDecoder().decode(yield* readSynthesisBody(response, provider, 1024 * 1024)),
        ).pipe(Effect.mapError(unavailable));
        return {
          models: catalog.data.map((model) => ({
            id: model.id,
            name: model.name || model.id,
            voices: model.supported_voices ?? [],
          })),
        };
      },
      (effect, provider) =>
        effect.pipe(
          Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(1024 * 1024)),
          Effect.timeoutOrElse({
            duration: "10 seconds",
            orElse: () =>
              Effect.fail(new SpeechSynthesisError({ provider, reason: "unavailable" })),
          }),
        ),
    );
    const openRouterSpeechModels = yield* Effect.cachedWithTTL(
      loadSynthesisModels("openrouter"),
      (exit) => (Exit.isSuccess(exit) ? "10 minutes" : 0),
    );
    const synthesisBackends = {
      xai: {
        catalog: {
          defaultModel: "grok-tts",
          apiKeyProvider: "xai",
          supportsModelSelection: true,
          supportsVoiceSelection: true,
          speedAppliedByProvider: true,
        },
        models: loadSynthesisModels("xai"),
        request: (input) =>
          Effect.succeed(
            HttpClientRequest.post("https://api.x.ai/v1/tts").pipe(
              HttpClientRequest.bodyJsonUnsafe({
                text: input.text,
                voice_id: input.voice || "eve",
                language: input.language,
                speed: input.speed,
                // PCM, so the words can be timed from it; encoded to MP3 here.
                output_format: { codec: "pcm", sample_rate: XAI_SPEECH_RATE },
              }),
            ),
          ),
        pcmFormat: () => ({ rate: XAI_SPEECH_RATE, channels: 1 }),
        errorReason: synthesisErrorReason,
      },
      openrouter: {
        catalog: {
          defaultModel: "",
          apiKeyProvider: "openrouter",
          supportsModelSelection: true,
          supportsVoiceSelection: true,
          speedAppliedByProvider: false,
        },
        models: openRouterSpeechModels,
        request: Effect.fn("CloudSpeech.openRouterSpeechRequest")(function* (
          input: SpeechSynthesisRequest,
        ) {
          if (!input.model)
            return yield* new SpeechSynthesisError({
              provider: "openrouter",
              reason: "model-unavailable",
            });
          const voice =
            input.voice ||
            (yield* openRouterSpeechModels).models.find((model) => model.id === input.model)
              ?.voices[0];
          return HttpClientRequest.post("https://openrouter.ai/api/v1/audio/speech").pipe(
            HttpClientRequest.bodyJsonUnsafe({
              input: input.text,
              model: input.model,
              ...(voice ? { voice } : {}),
              // Raw audio for every model, so the environment can time each word; the
              // response's content type names its rate.
              response_format: "pcm",
            }),
          );
        }),
        pcmFormat: (response) => {
          const contentType = response.headers["content-type"] ?? "";
          // A model that answers with encoded audio anyway plays as it is, without word timings.
          if (!/^audio\/(?:pcm|l16)\b/i.test(contentType)) return undefined;
          const rate = Number(/(?:^|;)\s*rate\s*=([^;]*)/i.exec(contentType)?.[1] ?? "24000");
          const channels = Number(/(?:^|;)\s*channels\s*=([^;]*)/i.exec(contentType)?.[1] ?? "1");
          return { rate, channels };
        },
        errorReason: synthesisErrorReason,
      },
      elevenlabs: {
        catalog: {
          defaultModel: ELEVENLABS_DEFAULT_MODEL,
          apiKeyProvider: "elevenlabs",
          supportsModelSelection: true,
          supportsVoiceSelection: true,
          // Eleven v4 has no speed setting, so players speed up every model alike.
          speedAppliedByProvider: false,
          wordTimings: "provider",
        },
        models: loadSynthesisModels("elevenlabs"),
        request: (input) =>
          Effect.succeed(
            HttpClientRequest.post(
              `${ELEVENLABS_API}/v1/text-to-speech/${encodeURIComponent(
                input.voice || ELEVENLABS_DEFAULT_VOICE,
              )}/stream/with-timestamps?output_format=mp3_44100_64`,
            ).pipe(
              HttpClientRequest.bodyJsonUnsafe({
                text: input.text,
                model_id: input.model || ELEVENLABS_DEFAULT_MODEL,
              }),
            ),
          ),
        errorReason: synthesisErrorReason,
        // One JSON object per line; the alignment of a chunk arrives with or before its audio.
        alignedAudio: (response) =>
          response.stream.pipe(
            Stream.decodeText(),
            Stream.splitLines,
            Stream.filter((line) => line.trim() !== ""),
            Stream.mapEffect((line) => decodeElevenLabsTimedChunk(line)),
            Stream.map((chunk) => ({
              audio: chunk.audio_base64
                ? Buffer.from(chunk.audio_base64, "base64")
                : new Uint8Array(0),
              alignment: chunk.alignment ?? null,
            })),
          ),
      },
    } satisfies Record<CloudSpeechSynthesisProvider, SynthesisBackend>;
    const synthesisModels = Effect.fn("CloudSpeech.synthesisCatalog")(function* (
      provider: CloudSpeechSynthesisProvider,
    ) {
      const backend = synthesisBackends[provider];
      return yield* backend.models.pipe(
        Effect.map(({ models }) => ({
          ...backend.catalog,
          defaultModel:
            provider === "openrouter" &&
            models.some((model) => model.id === OPENROUTER_DEFAULT_SYNTHESIS_MODEL)
              ? OPENROUTER_DEFAULT_SYNTHESIS_MODEL
              : backend.catalog.defaultModel || models[0]?.id || "",
          models,
        })),
        Effect.catchTags({
          SpeechSynthesisError: (error) =>
            Effect.succeed({ ...backend.catalog, models: [], error: error.message }),
        }),
      );
    });
    const synthesizePiece = Effect.fn("CloudSpeech.synthesizePiece")(
      function* (provider: CloudSpeechSynthesisProvider, input: SpeechSynthesisRequest) {
        const unavailable = (cause?: unknown) =>
          isSynthesisError(cause)
            ? cause
            : new SpeechSynthesisError({ provider, reason: "unavailable", cause });
        const source = (yield* credentials)[provider];
        const backend: SynthesisBackend = synthesisBackends[provider];
        const synthesisRequest = yield* backend.request(input);
        // Resolved per piece and after building, which may fetch a catalog, so the key sent is
        // never older than the vault's state at send time.
        const key = yield* resolveKey(
          source,
          (reason, cause) => new SpeechSynthesisError({ provider, reason, cause }),
        );
        const current = (yield* credentials)[provider];
        if (!current || !source || !sameCredential(source, current))
          return yield* new SpeechSynthesisError({ provider, reason: "key-changed" });
        const response = yield* execute(synthesisRequest.pipe(authorize(provider, key))).pipe(
          Effect.mapError(unavailable),
        );
        if (response.status < 200 || response.status >= 300)
          return yield* new SpeechSynthesisError({
            provider,
            reason: backend.errorReason(response.status),
          });
        const format = backend.pcmFormat?.(response, input);
        let size = 0;
        const limited = <A extends Uint8Array>(chunks: Stream.Stream<A, unknown>) =>
          chunks.pipe(
            Stream.mapError(unavailable),
            Stream.mapEffect((chunk) =>
              (size += chunk.byteLength) > MAX_SYNTHESIS_BYTES
                ? Effect.fail(unavailable())
                : Effect.succeed(chunk),
            ),
            // The request timeout ends at the headers; a body that stalls must fail too.
            Stream.timeoutOrElse({
              duration: SYNTHESIS_STALL_TIMEOUT,
              orElse: () => Stream.fail(unavailable()),
            }),
          );
        if (format) {
          if (!isEncodableFormat(format.rate, format.channels)) return yield* unavailable();
          // Encoded as it arrives, so reading starts with the first chunk, not the whole reply.
          const encoder = yield* Effect.promise(() =>
            streamingMp3Encoder(format.rate, format.channels),
          );
          let seconds = 0;
          return limited(response.stream).pipe(
            Stream.flatMap((chunk) => {
              const { pcm, mp3 } = encoder.push(chunk);
              const parts: SpeechSynthesisPart[] = [];
              if (pcm.length) {
                parts.push({
                  pcm,
                  rate: format.rate,
                  startSeconds: seconds,
                  span: { start: 0, end: input.text.length },
                });
                seconds += pcm.length / format.rate;
              }
              if (mp3.length) parts.push(mp3);
              return Stream.fromIterable(parts);
            }),
            Stream.concat(
              Stream.suspend(() => {
                const tail = encoder.flush();
                return Stream.fromIterable<SpeechSynthesisPart>(tail.length ? [tail] : []);
              }),
            ),
          );
        }
        const words = alignedWords(input.text);
        const parts: Stream.Stream<SpeechSynthesisPart, unknown> = backend.alignedAudio
          ? backend.alignedAudio(response).pipe(
              Stream.flatMap(({ audio, alignment }) => {
                const spoken = alignment ? words.push(alignment) : [];
                return Stream.fromIterable<SpeechSynthesisPart>(
                  spoken.length ? [{ words: spoken }, audio] : [audio],
                );
              }),
              Stream.concat(
                Stream.suspend(() => {
                  const last = words.end();
                  return Stream.fromIterable<SpeechSynthesisPart>(
                    last.length ? [{ words: last }] : [],
                  );
                }),
              ),
            )
          : response.stream;
        return parts.pipe(
          Stream.mapError(unavailable),
          Stream.mapEffect((part) =>
            part instanceof Uint8Array && (size += part.byteLength) > MAX_SYNTHESIS_BYTES
              ? Effect.fail(unavailable())
              : Effect.succeed(part),
          ),
          // The request timeout ends at the headers; a body that stalls must fail too.
          Stream.timeoutOrElse({
            duration: SYNTHESIS_STALL_TIMEOUT,
            orElse: () => Stream.fail(unavailable()),
          }),
        );
      },
      (effect, provider) =>
        effect.pipe(
          Effect.timeoutOrElse({
            duration: "2 minutes",
            orElse: () =>
              Effect.fail(new SpeechSynthesisError({ provider, reason: "unavailable" })),
          }),
        ),
    );
    // Pieces play back to back as one stream; each is requested once the last one ends. A piece's
    // words move to its place in the request text and to where its audio starts.
    const stream = (provider: CloudSpeechSynthesisProvider, request: SpeechSynthesisRequest) =>
      Stream.suspend(() => {
        let elapsed = 0;
        return Stream.fromIterable(
          splitReadAloudSpans(request.text, CLOUD_SYNTHESIS_TEXT_LIMIT),
        ).pipe(
          // Some providers return audio only once a whole piece is spoken, so the next piece is
          // requested while this one plays.
          Stream.mapEffect(
            (span) =>
              synthesizePiece(provider, { ...request, text: span.text }).pipe(
                Effect.map((parts) => ({ span, parts })),
              ),
            { concurrency: 2 },
          ),
          Stream.flatMap(({ span, parts }) =>
            Stream.suspend(() => {
              const offset = elapsed;
              const duration = mp3Duration();
              return parts.pipe(
                Stream.map((part): SpeechSynthesisPart => {
                  if (part instanceof Uint8Array) {
                    duration.push(part);
                    return part;
                  }
                  if ("pcm" in part)
                    return {
                      ...part,
                      startSeconds: part.startSeconds + offset,
                      span: {
                        start: part.span.start + span.start,
                        end: part.span.end + span.start,
                      },
                    };
                  return {
                    words: part.words.map((word) => ({
                      start: word.start + span.start,
                      end: word.end + span.start,
                      startSeconds: word.startSeconds + offset,
                      endSeconds: word.endSeconds + offset,
                    })),
                  };
                }),
                Stream.onEnd(
                  Effect.sync(() => {
                    elapsed = offset + duration.seconds;
                  }),
                ),
              );
            }),
          ),
          Stream.withSpan("CloudSpeech.stream"),
        );
      });
    const setKey = Effect.fn("CloudSpeech.setKey")(function* (
      provider: CloudSpeechProvider,
      key: Redacted.Redacted<string> | SecretReference | null,
    ) {
      yield* settings.updateSettings({
        cloudSpeechCredentials: {
          [provider]: Redacted.isRedacted(key) ? Redacted.value(key) : (key ?? ""),
        },
      });
    });
    const customSocket = yield* Effect.serviceOption(CloudSpeechWebSocket);
    const openWebSocket = (url: string, headers: Readonly<Record<string, string>>) => {
      if (Option.isSome(customSocket)) return customSocket.value(url, headers);
      const { WebSocket, getGlobalDispatcher } = loadUndici();
      // Undici reports a rejected upgrade as a generic network error. Capture the
      // HTTP status on this request only, before WebSocket discards it.
      let status: number | undefined;
      const dispatcher = getGlobalDispatcher().compose(
        (dispatch) => (request, handler) =>
          dispatch(request, {
            ...handler,
            onResponseStart(controller, code, responseHeaders, message) {
              status = code;
              handler.onResponseStart?.call(this, controller, code, responseHeaders, message);
            },
          }),
      );
      const socket = new WebSocket(url, { headers, dispatcher });
      return Object.assign(socket, {
        handshakeStatus: () => status,
      }) as unknown as CloudSpeechWebSocketHandle;
    };

    // Read diagnostics outside the audio deadline so a stalled body cannot mask the status.
    const transcriptionRejected = ({
      rejected,
      provider,
      reason,
    }: {
      readonly rejected: HttpClientResponse.HttpClientResponse;
      readonly provider: CloudSpeechProvider;
      readonly reason: CloudSpeechError["reason"];
    }) =>
      rejected.text.pipe(
        Effect.timeout("2 seconds"),
        Effect.orElseSucceed(() => ""),
        Effect.flatMap((body) =>
          Effect.fail(
            new CloudSpeechError({
              provider,
              reason,
              cause: new Error(`HTTP ${rejected.status}: ${body.slice(0, 2000)}`),
            }),
          ),
        ),
      );

    const prepareTranscriptionSession = Effect.fn("CloudSpeech.prepareTranscriptionSession")(
      function* (
        provider: CloudSpeechProvider,
        options: SpeechTranscriptionOptions,
        model?: string,
      ) {
        const source = (yield* credentials)[provider];
        if (!source) return yield* new CloudSpeechError({ provider, reason: "missing-key" });
        if (provider === "openrouter" && (!model || !isModelId(model)))
          return yield* new CloudSpeechError({ provider, reason: "model-unavailable" });
        const language = effectiveSpeechLanguage(cloudSpeechLanguages, options.speechLanguage);
        if (provider === "openrouter" && !(yield* models).some((entry) => entry.id === model))
          return yield* new CloudSpeechError({ provider, reason: "model-unavailable" });
        const key = yield* resolveKey(
          source,
          (reason, cause) => new CloudSpeechError({ provider, reason, cause }),
        );
        const unavailable = (cause: unknown) =>
          new CloudSpeechError({ provider, reason: "unavailable", cause });
        const ensureCredentialUnchanged = Effect.gen(function* () {
          // A catalog fetch, vault lookup, or earlier chunk may have outlived the credential it started with.
          const current = (yield* credentials)[provider];
          if (!source || !current || !sameCredential(source, current))
            return yield* new CloudSpeechError({
              provider,
              reason: current ? "key-changed" : "missing-key",
            });
        });
        const finalize = (parts: ReadonlyArray<string>) => {
          const text = joinCloudTranscripts(parts);
          const corrected = applySpeechAliases(text, options.speechCustomWords);
          return (
            options.speechRemoveFillerWords
              ? removeSpeechFillerWords(corrected, language, options.speechCorrectionWord)
              : corrected
          ).trim();
        };
        const transcribeChunk = Effect.fn("CloudSpeech.transcribeChunk")(function* (
          chunk: WavInput | { readonly m4a: Uint8Array },
          index: number,
          chunkCount?: number,
        ) {
          yield* ensureCredentialUnchanged;
          const audio = "m4a" in chunk ? chunk.m4a : encodeSpeechWav(chunk);
          const format = "m4a" in chunk ? "m4a" : "wav";
          const contentType = format === "m4a" ? "audio/mp4" : "audio/wav";
          const file = () =>
            new File(
              [
                audio.buffer instanceof ArrayBuffer
                  ? new Uint8Array(audio.buffer, audio.byteOffset, audio.byteLength)
                  : Uint8Array.from(audio),
              ],
              `dictation.${format}`,
              { type: contentType },
            );
          const request = (
            provider === "deepgram"
              ? deepgramRequest(audio, contentType, language, options)
              : HttpClientRequest.post(endpoints[provider].url).pipe(
                  provider === "openrouter"
                    ? openRouterBody(model!, audio, language, format)
                    : provider === "elevenlabs"
                      ? elevenLabsAudioBody(file(), language, options)
                      : audioBody(provider, file(), language, options),
                )
          ).pipe(authorize(provider, key));
          const response = yield* execute(request).pipe(Effect.mapError(unavailable));
          if (response.status < 200 || response.status >= 300) {
            yield* Effect.logWarning("CloudSpeech upstream request failed", {
              provider,
              ...(model ? { model } : {}),
              status: response.status,
              chunkIndex: index + 1,
              ...(chunkCount !== undefined ? { chunkCount } : {}),
              audioBytes: audio.byteLength,
            });
            return yield* Effect.fail({
              _tag: "TranscriptionRejected",
              rejected: response,
              provider,
              reason:
                response.status === 429
                  ? "rate-limit"
                  : [401, 402, 403].includes(response.status)
                    ? "rejected-key"
                    : response.status === 404 && provider === "openrouter"
                      ? "model-unavailable"
                      : "unavailable",
            } as const);
          }
          if (provider === "deepgram") {
            const body = yield* HttpClientResponse.schemaBodyJson(DeepgramTranscriptionResponse)(
              response,
            ).pipe(Effect.mapError(unavailable));
            return body.results.channels[0]?.alternatives[0]?.transcript ?? "";
          }
          const { text } = yield* HttpClientResponse.schemaBodyJson(
            EnvironmentSpeechTranscriptionResult,
          )(response).pipe(Effect.mapError(unavailable));
          return text;
        });
        return { key, language, ensureCredentialUnchanged, finalize, transcribeChunk };
      },
    );

    const transcribe = Effect.fn("CloudSpeech.transcribe")(
      function* (
        provider: CloudSpeechProvider,
        pcm: Uint8Array,
        options: SpeechTranscriptionOptions,
        model?: string,
        encoding: SpeechAudioEncoding | "m4a" = "float32",
      ) {
        const session = yield* prepareTranscriptionSession(provider, options, model);
        if (encoding === "m4a") {
          return session.finalize([yield* session.transcribeChunk({ m4a: pcm }, 0, 1)]);
        }
        // PCM16 goes straight into the WAV container without a Float32 widening round-trip.
        const wavInput = yield* Effect.try({
          try: (): WavInput => {
            if (encoding === "pcm16") {
              if (pcm.byteLength === 0 || pcm.byteLength % Int16Array.BYTES_PER_ELEMENT !== 0)
                throw new Error("Invalid PCM16 audio.");
              return { s16le: pcm };
            }
            return decodeSpeechPcm(pcm);
          },
          catch: () =>
            new SpeechInvalidAudioError({
              byteLength: pcm.byteLength,
              message: "Invalid PCM audio.",
            }),
        });
        const chunks = splitCloudSpeechAudio(wavInput);
        const parts = yield* Effect.forEach(
          chunks,
          (chunk, index) => session.transcribeChunk(chunk, index, chunks.length),
          { concurrency: CLOUD_CHUNK_CONCURRENCY },
        );
        return session.finalize(parts);
      },
      (effect, provider) =>
        effect.pipe(
          Effect.timeoutOrElse({
            duration: "2 minutes",
            orElse: () => Effect.fail(new CloudSpeechError({ provider, reason: "unavailable" })),
          }),
          Effect.catchTags({ TranscriptionRejected: transcriptionRejected }),
        ),
    );

    const startStream: CloudSpeech["Service"]["startStream"] = Effect.fn("CloudSpeech.startStream")(
      function* (provider, options, wire = { audioEncoding: "float32", partialText: true }, model) {
        const session = yield* prepareTranscriptionSession(provider, options, model);
        yield* session.ensureCredentialUnchanged;

        const transcribeStreamChunk = (samples: Float32Array, index: number) =>
          session.transcribeChunk(samples, index).pipe(
            Effect.catchTags({ TranscriptionRejected: transcriptionRejected }),
            Effect.retry({
              times: 3,
              schedule: Schedule.exponential("500 millis"),
              while: transientSpeechFailure,
            }),
            Effect.timeoutOrElse({
              duration: "90 seconds",
              orElse: () => Effect.fail(new CloudSpeechError({ provider, reason: "unavailable" })),
            }),
          );

        if (provider === "deepgram") {
          const url = buildDeepgramStreamUrl(session.language, options);
          return yield* startDeepgramStream(
            options,
            wire,
            () => openWebSocket(url, { authorization: `Token ${session.key}` }),
            { ...session, transcribeTail: (samples) => transcribeStreamChunk(samples, 0) },
          );
        }

        // Incremental utterance-chunked streaming for REST-only cloud providers (OpenAI, xAI,
        // ElevenLabs, OpenRouter): transcribes completed clauses in the background while speaking.
        const streamScope = yield* Effect.scope;
        const chunkQueue = yield* Queue.unbounded<{
          readonly index: number;
          readonly samples: Float32Array;
        }>();
        const completedParts = new Map<number, string>();
        let nextSlot = 0;
        let committedSlotCount = 0;
        let committedText = "";
        let revision = 0;
        const chunkFailure: { error: CloudSpeechError | ServerSettingsError | undefined } = {
          error: undefined,
        };
        const currentChunkFailure = (): CloudSpeechError | ServerSettingsError | undefined =>
          chunkFailure.error;
        let pendingChunks: Float32Array[] = [];
        let pendingSamples = 0;
        let sawSpeech = false;
        let trailingQuietFrames = 0;
        let inFlight = 0;
        let allSettled = Deferred.makeUnsafe<void>();

        const advanceCommitted = () => {
          let changed = false;
          while (completedParts.has(committedSlotCount)) {
            committedSlotCount += 1;
            changed = true;
          }
          if (!changed) return;
          const ordered: string[] = [];
          for (let i = 0; i < committedSlotCount; i++) ordered.push(completedParts.get(i) ?? "");
          committedText = applySpeechAliases(
            joinCloudTranscripts(ordered),
            options.speechCustomWords,
          );
          revision += 1;
        };

        const worker = Effect.forever(
          Queue.take(chunkQueue).pipe(
            Effect.flatMap((job) =>
              transcribeStreamChunk(job.samples, job.index).pipe(
                Effect.match({
                  onFailure: (error) => {
                    if (!chunkFailure.error) chunkFailure.error = error;
                  },
                  onSuccess: (text) => {
                    completedParts.set(job.index, text);
                    advanceCommitted();
                  },
                }),
                Effect.ensuring(
                  Effect.sync(() => {
                    inFlight -= 1;
                    if (inFlight === 0) Deferred.doneUnsafe(allSettled, Exit.void);
                  }),
                ),
              ),
            ),
          ),
        );

        for (let i = 0; i < CLOUD_CHUNK_CONCURRENCY; i++) {
          yield* worker.pipe(Effect.forkIn(streamScope));
        }

        const flushPending = () => {
          if (pendingSamples === 0) return;
          const merged = new Float32Array(pendingSamples);
          let offset = 0;
          for (const chunk of pendingChunks) {
            merged.set(chunk, offset);
            offset += chunk.length;
          }
          pendingChunks = [];
          pendingSamples = 0;
          sawSpeech = false;
          trailingQuietFrames = 0;
          const index = nextSlot++;
          if (inFlight === 0) allSettled = Deferred.makeUnsafe<void>();
          inFlight += 1;
          Queue.offerUnsafe(chunkQueue, { index, samples: merged });
        };

        return {
          feed: Effect.fn("CloudSpeech.feedChunk")(function* (bytes: Uint8Array) {
            if (bytes.byteLength > SPEECH_STREAM_MAX_CHUNK_BYTES) {
              return yield* new SpeechInvalidAudioError({
                byteLength: bytes.byteLength,
                message: "Speech stream audio limit exceeded.",
              });
            }
            if (chunkFailure.error) return yield* chunkFailure.error;
            const samples = yield* Effect.try({
              try: () => decodeSpeechPcm(bytes, wire.audioEncoding),
              catch: () =>
                new SpeechInvalidAudioError({
                  byteLength: bytes.byteLength,
                  message: "Invalid PCM audio.",
                }),
            });
            pendingChunks.push(samples);
            pendingSamples += samples.length;
            for (let start = 0; start < samples.length; start += ENERGY_FRAME_SAMPLES) {
              const end = Math.min(samples.length, start + ENERGY_FRAME_SAMPLES);
              let energy = 0;
              for (let i = start; i < end; i++) {
                const sample = samples[i]!;
                energy += sample * sample;
              }
              const rms = Math.sqrt(energy / Math.max(1, end - start));
              if (rms >= STREAM_SPEECH_RMS) {
                sawSpeech = true;
                trailingQuietFrames = 0;
              } else if (rms < STREAM_PAUSE_RMS) {
                trailingQuietFrames += 1;
              } else {
                trailingQuietFrames = 0;
              }
            }
            if (
              (pendingSamples >= STREAM_MIN_CHUNK_SAMPLES &&
                sawSpeech &&
                trailingQuietFrames >= STREAM_PAUSE_FRAMES) ||
              pendingSamples >= STREAM_MAX_CHUNK_SAMPLES
            ) {
              flushPending();
            }
            return {
              revision,
              text:
                wire.partialText && committedText
                  ? { committed: committedText, tentative: "" }
                  : null,
            };
          }),
          finish: Effect.gen(function* () {
            const initialChunkError = currentChunkFailure();
            if (initialChunkError) return yield* initialChunkError;
            if (
              pendingSamples > 0 &&
              (sawSpeech || !options.speechSilenceFiltering || nextSlot === 0)
            ) {
              flushPending();
            }
            if (inFlight > 0) {
              yield* Deferred.await(allSettled).pipe(
                Effect.timeoutOrElse({
                  duration: "2 minutes",
                  orElse: () =>
                    Effect.fail(new CloudSpeechError({ provider, reason: "unavailable" })),
                }),
              );
            }
            const finalChunkError = currentChunkFailure();
            if (finalChunkError) return yield* finalChunkError;
            const ordered: string[] = [];
            for (let i = 0; i < nextSlot; i++) ordered.push(completedParts.get(i) ?? "");
            return session.finalize(ordered);
          }),
        };
      },
    );

    return CloudSpeech.of({
      configured,
      models,
      setKey,
      transcribe,
      startStream,
      synthesisModels,
      stream,
    });
  }),
);
