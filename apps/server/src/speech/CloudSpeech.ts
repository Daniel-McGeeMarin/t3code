import {
  CloudSpeechApiKey,
  CloudSpeechError,
  CloudSpeechModel,
  CloudSpeechModelId,
  SettingsSecretValue,
  isSecretReference,
  type SecretReference,
  type ServerSettingsError,
  type CloudSpeechKeys,
  type CloudSpeechProvider,
  EnvironmentSpeechTranscriptionResult,
  type SpeechTranscriptionOptions,
} from "@t3tools/contracts";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import { cloudSpeechLanguages, effectiveSpeechLanguage } from "@t3tools/shared/speech";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import * as ServerSettings from "../serverSettings.ts";
import { requireSettingsSecret } from "../secrets/settingsSecretValue.ts";
import { applySpeechAliases, speechRecognitionWords } from "./customWords.ts";
import { removeSpeechFillerWords } from "./fillerWords.ts";
import { decodeSpeechPcm, SpeechInvalidAudioError } from "./SpeechService.ts";

const endpoints = {
  openai: { url: "https://api.openai.com/v1/audio/transcriptions", model: "gpt-transcribe" },
  xai: { url: "https://api.x.ai/v1/stt", model: "grok-voice-transcribe-2.0" },
  openrouter: { url: "https://openrouter.ai/api/v1/audio/transcriptions" },
};
const OPENROUTER_CATALOG_URL =
  "https://openrouter.ai/api/v1/models?output_modalities=transcription&zdr=true";
const isApiKey = Schema.is(CloudSpeechApiKey);
const isModelId = Schema.is(CloudSpeechModelId);
const sameCredential = Schema.toEquivalence(SettingsSecretValue);
const OpenRouterCatalog = Schema.Struct({
  data: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.optionalKey(Schema.String) })),
});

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

export function splitCloudSpeechAudio(samples: Float32Array): Float32Array[] {
  if (samples.length <= MAX_CLOUD_CHUNK_SAMPLES) return [samples];
  const frameCount = Math.ceil(samples.length / ENERGY_FRAME_SAMPLES);
  const prefixRms = new Float64Array(frameCount + 1);
  for (let frame = 0; frame < frameCount; frame++) {
    const begin = frame * ENERGY_FRAME_SAMPLES;
    const end = Math.min(samples.length, begin + ENERGY_FRAME_SAMPLES);
    let energy = 0;
    for (let i = begin; i < end; i++) {
      const sample = samples[i]!;
      energy += sample * sample;
    }
    prefixRms[frame + 1] = prefixRms[frame]! + Math.sqrt(energy / Math.max(1, end - begin));
  }
  const halfWindow = Math.floor(PAUSE_WINDOW_FRAMES / 2);
  const chunks: Float32Array[] = [];
  let start = 0;
  while (samples.length - start > MAX_CLOUD_CHUNK_SAMPLES) {
    const remaining = samples.length - start;
    const balancedSplit = remaining < MAX_CLOUD_CHUNK_SAMPLES + MIN_CLOUD_TAIL_SAMPLES;
    const minCut =
      start +
      (balancedSplit
        ? Math.max(MIN_CLOUD_TAIL_SAMPLES, Math.floor(remaining / 4))
        : MIN_CLOUD_CHUNK_SAMPLES);
    const maxCut =
      start + (balancedSplit ? remaining - MIN_CLOUD_TAIL_SAMPLES : MAX_CLOUD_CHUNK_SAMPLES);
    const target =
      start + (balancedSplit ? Math.floor(remaining / 2) : TARGET_CLOUD_CHUNK_SAMPLES);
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
    chunks.push(samples.subarray(start, cut));
    start = cut;
  }
  if (start < samples.length) chunks.push(samples.subarray(start));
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

function wave(samples: Float32Array) {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  const tag = (at: number, value: string) =>
    new Uint8Array(buffer, at, 4).set(new TextEncoder().encode(value));
  tag(0, "RIFF");
  view.setUint32(4, buffer.byteLength - 8, true);
  tag(8, "WAVE");
  tag(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 16_000, true);
  view.setUint32(28, 32_000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  tag(36, "data");
  view.setUint32(40, buffer.byteLength - 44, true);
  for (let index = 0; index < samples.length; index++) {
    const sample = samples[index]!;
    view.setInt16(44 + index * 2, Math.round(sample * (sample < 0 ? 32768 : 32767)), true);
  }
  return buffer;
}

function audioBody(
  provider: "openai" | "xai",
  audio: ArrayBuffer,
  language: string,
  options: SpeechTranscriptionOptions,
) {
  const form = new FormData();
  form.set("model", endpoints[provider].model);
  if (language !== "auto") form.set(provider === "openai" ? "languages[]" : "language", language);
  for (const term of speechRecognitionWords(
    options.speechHints,
    options.speechCustomWords.map(({ term }) => term),
  )) {
    if (provider === "openai" && /[<>\r\n]/.test(term)) continue;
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
  form.set("file", new Blob([audio], { type: "audio/wav" }), "dictation.wav");
  return HttpClientRequest.bodyFormData(form);
}

function openRouterBody(model: string, audio: ArrayBuffer, language: string) {
  return HttpClientRequest.bodyJsonUnsafe({
    model,
    input_audio: { data: Buffer.from(audio).toString("base64"), format: "wav" },
    ...(language !== "auto" ? { language } : {}),
    provider: { zdr: true },
  });
}

export class CloudSpeech extends Context.Service<
  CloudSpeech,
  {
    readonly configured: Effect.Effect<CloudSpeechKeys, ServerSettingsError>;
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
    ) => Effect.Effect<string, CloudSpeechError | SpeechInvalidAudioError | ServerSettingsError>;
  }
>()("t3/speech/CloudSpeech") {}

export const layer = Layer.effect(
  CloudSpeech,
  Effect.gen(function* () {
    const settings = yield* ServerSettings.ServerSettingsService;
    const resolver = yield* SecretResolver.SecretResolver;
    const http = yield* HttpClient.HttpClient;
    const credentials = settings.getSettings.pipe(
      Effect.map((value) => value.cloudSpeechCredentials),
    );
    const configured = credentials.pipe(
      Effect.map(({ openai, xai, openrouter }) => ({
        openai: Boolean(openai),
        xai: Boolean(xai),
        openrouter: Boolean(openrouter),
      })),
    );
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
    const transcribe = Effect.fn("CloudSpeech.transcribe")(
      function* (
        provider: CloudSpeechProvider,
        pcm: Uint8Array,
        options: SpeechTranscriptionOptions,
        model?: string,
      ) {
        const source = (yield* credentials)[provider];
        if (!source) return yield* new CloudSpeechError({ provider, reason: "missing-key" });
        if (provider === "openrouter" && (!model || !isModelId(model)))
          return yield* new CloudSpeechError({ provider, reason: "model-unavailable" });
        const samples = yield* Effect.try({
          try: () => decodeSpeechPcm(pcm),
          catch: () =>
            new SpeechInvalidAudioError({
              byteLength: pcm.byteLength,
              message: "Invalid PCM audio.",
            }),
        });
        const language = effectiveSpeechLanguage(cloudSpeechLanguages, options.speechLanguage);
        if (provider === "openrouter" && !(yield* models).some((entry) => entry.id === model))
          return yield* new CloudSpeechError({ provider, reason: "model-unavailable" });
        // A vault that locked since the last recording must not authorize a new upload.
        if (isSecretReference(source)) yield* resolver.invalidate([source]);
        const unreadable = () => new CloudSpeechError({ provider, reason: "unreadable-key" });
        const key = yield* requireSettingsSecret(resolver, source).pipe(
          Effect.mapError(unreadable),
        );
        if (!isApiKey(key)) return yield* unreadable();
        const unavailable = () => new CloudSpeechError({ provider, reason: "unavailable" });
        const ensureCredentialUnchanged = Effect.gen(function* () {
          // A catalog fetch, vault lookup, or earlier chunk may have outlived the credential it started with.
          const current = (yield* credentials)[provider];
          if (!current || !sameCredential(source, current))
            return yield* new CloudSpeechError({
              provider,
              reason: current ? "key-changed" : "missing-key",
            });
        });
        const chunks = splitCloudSpeechAudio(samples);
        const transcribeChunk = (chunk: Float32Array, index: number) =>
          Effect.gen(function* () {
            yield* ensureCredentialUnchanged;
            const audio = wave(chunk);
            const request = HttpClientRequest.post(endpoints[provider].url).pipe(
              HttpClientRequest.bearerToken(Redacted.make(key)),
              provider === "openrouter"
                ? openRouterBody(model!, audio, language)
                : audioBody(provider, audio, language, options),
            );
            const response = yield* execute(request).pipe(Effect.mapError(unavailable));
            if (response.status < 200 || response.status >= 300) {
              yield* Effect.logWarning("CloudSpeech upstream request failed", {
                provider,
                ...(model ? { model } : {}),
                status: response.status,
                chunkIndex: index + 1,
                chunkCount: chunks.length,
                audioBytes: audio.byteLength,
              });
              return yield* new CloudSpeechError({
                provider,
                reason:
                  response.status === 429
                    ? "rate-limit"
                    : [401, 402, 403].includes(response.status)
                      ? "rejected-key"
                      : response.status === 404 && provider === "openrouter"
                        ? "model-unavailable"
                        : "unavailable",
              });
            }
            const { text } = yield* HttpClientResponse.schemaBodyJson(
              EnvironmentSpeechTranscriptionResult,
            )(response).pipe(Effect.mapError(unavailable));
            return text;
          });
        const parts = yield* Effect.forEach(chunks, transcribeChunk, {
          concurrency: CLOUD_CHUNK_CONCURRENCY,
        });
        const text = joinCloudTranscripts(parts);
        const corrected = applySpeechAliases(text, options.speechCustomWords);
        return (
          options.speechRemoveFillerWords
            ? removeSpeechFillerWords(corrected, language, options.speechCorrectionWord)
            : corrected
        ).trim();
      },
      (effect, provider) =>
        effect.pipe(
          Effect.timeoutOrElse({
            duration: "2 minutes",
            orElse: () => Effect.fail(new CloudSpeechError({ provider, reason: "unavailable" })),
          }),
        ),
    );
    return CloudSpeech.of({ configured, models, setKey, transcribe });
  }),
);
