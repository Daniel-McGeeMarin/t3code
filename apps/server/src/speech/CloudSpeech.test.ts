import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import { DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS } from "@t3tools/contracts/speech";
import { SecretProviderId } from "@t3tools/contracts/secretReference";
import { encodeSpeechPcm16 } from "@t3tools/shared/speech";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as TestClock from "effect/testing/TestClock";
import { expect, vi } from "vite-plus/test";
import { loadUndici } from "../outboundHttp.ts";
import * as SecretResolverLayer from "../secrets/SecretResolver.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as CloudSpeech from "./CloudSpeech.ts";

// ElevenLabs takes its key in its own header; the others take a bearer token.
const sentKey = (init: RequestInit | undefined) => {
  const headers = new Headers(init?.headers);
  return headers.get("xi-api-key") ?? headers.get("authorization")?.replace(/^Bearer /, "");
};

it.effect.each(["openai", "xai", "elevenlabs"] as const)(
  "sends only to %s using its own saved key",
  (provider) =>
    Effect.gen(function* () {
      const reference = {
        provider: SecretProviderId.make("work"),
        reference: "op://Work/Voice/key",
      };
      let resolved: string | undefined;
      let cached: string | undefined;
      const read = vi.fn(() => Effect.sync(() => [(cached ??= resolved)]));
      const upstream = vi.fn<typeof fetch>(async () => Response.json({ text: "hello" }));
      const service = yield* CloudSpeech.CloudSpeech.pipe(
        Effect.provide(
          CloudSpeech.layer.pipe(
            Layer.provide(NodeServices.layer),
            Layer.provide(FetchHttpClient.layer),
            Layer.provide(ServerSettings.ServerSettingsService.layerTest()),
            Layer.provide(
              Layer.succeed(
                SecretResolver.SecretResolver,
                SecretResolver.SecretResolver.of({
                  read,
                  label: () => Effect.succeed("Work"),
                  invalidate: () =>
                    Effect.sync(() => {
                      cached = undefined;
                    }),
                }),
              ),
            ),
          ),
        ),
      );
      // A full dictionary plus a hint still stays within xAI's 100-term limit.
      const words = Array.from({ length: 99 }, (_, index) => `word${index}`);
      // OpenAI and ElevenLabs reject this hint, so it must not take one of their 100 slots.
      const rejected = "<one two three four five six>";
      const transcribe = (pcm = new Uint8Array(new Float32Array([0, 0.5]).buffer)) =>
        service
          .transcribe(provider, pcm, {
            ...DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
            speechLanguage: "en",
            speechCustomWords: ["T3 Code", ...words].map((term) => ({ term, aliases: [] })),
            speechHints: ["Server", "T3 Code", rejected],
          })
          .pipe(Effect.provideService(FetchHttpClient.Fetch, upstream));
      yield* service.setKey(provider === "openai" ? "xai" : "openai", Redacted.make("other"));
      expect((yield* Effect.flip(transcribe()))._tag).toBe("CloudSpeechError");
      yield* service.setKey(provider, Redacted.make("chosen"));
      expect(yield* service.configured()).toEqual({
        openai: true,
        xai: provider !== "elevenlabs",
        openrouter: false,
        elevenlabs: provider === "elevenlabs",
        deepgram: false,
      });
      yield* Effect.flip(transcribe(new Uint8Array(3)));
      expect(upstream).not.toHaveBeenCalled();
      expect(yield* transcribe()).toBe("hello");
      const [url, init] = upstream.mock.calls[0]!;
      expect(String(url)).toBe(
        {
          openai: "https://api.openai.com/v1/audio/transcriptions",
          xai: "https://api.x.ai/v1/stt",
          elevenlabs: "https://api.elevenlabs.io/v1/speech-to-text",
        }[provider],
      );
      expect(init?.redirect).toBe("error");
      expect(sentKey(init)).toBe("chosen");
      if (provider === "elevenlabs")
        expect(new Headers(init?.headers).has("authorization")).toBe(false);
      const form = init?.body as FormData;
      const fields = {
        openai: { model: "model", keyterms: "keywords[]", language: "languages[]" },
        xai: { model: "model", keyterms: "keyterm", language: "language" },
        elevenlabs: { model: "model_id", keyterms: "keyterms", language: "language_code" },
      }[provider];
      expect(form.get(fields.model)).toBe(
        { openai: "gpt-transcribe", xai: "grok-voice-transcribe-2.0", elevenlabs: "scribe_v3" }[
          provider
        ],
      );
      expect(form.getAll(fields.keyterms)).toEqual(
        provider === "xai"
          ? ["Server", "T3 Code", rejected, ...words.slice(0, 97)]
          : ["Server", "T3 Code", ...words.slice(0, 98)],
      );
      expect(form.get(fields.language)).toBe("en");
      expect([...form.keys()].at(-1)).toBe("file");
      const wav = new DataView(
        yield* Effect.promise(() => (form.get("file") as Blob).arrayBuffer()),
      );
      expect(wav.getUint32(24, true)).toBe(16_000);
      expect(wav.getInt16(46, true)).toBe(16384);
      upstream.mockResolvedValueOnce(
        new Response("sensitive upstream diagnostic", { status: 401 }),
      );
      expect(yield* Effect.flip(transcribe())).toMatchObject({ provider, reason: "rejected-key" });
      yield* service.setKey(provider, null);
      expect((yield* service.configured())[provider]).toBe(false);
      yield* Effect.flip(transcribe());
      expect(upstream).toHaveBeenCalledTimes(2);
      yield* service.setKey(provider, reference);
      expect((yield* service.configured())[provider]).toBe(true);
      expect(read).not.toHaveBeenCalled();
      resolved = "resolved-fixture";
      expect(yield* transcribe()).toBe("hello");
      expect(read).toHaveBeenCalledWith([reference]);
      expect(sentKey(upstream.mock.calls[2]?.[1])).toBe("resolved-fixture");
      resolved = undefined;
      expect(yield* Effect.flip(transcribe())).toMatchObject({
        provider,
        reason: "unreadable-key",
      });
      expect(upstream).toHaveBeenCalledTimes(3);
      yield* service.setKey(provider, Redacted.make("chosen"));
      const original = new TextEncoder().encode("....ftypM4A ...");
      yield* service
        .transcribe(provider, original, DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS, undefined, "m4a")
        .pipe(Effect.provideService(FetchHttpClient.Fetch, upstream));
      const file = (upstream.mock.calls.at(-1)![1]!.body as FormData).get("file") as File;
      expect(file.name).toBe("dictation.m4a");
      expect(file.type).toBe("audio/mp4");
      expect(new Uint8Array(yield* Effect.promise(() => file.arrayBuffer()))).toEqual(original);
    }),
);

it.effect.each([
  {
    provider: "xai",
    window: "between pieces",
    text: "Read this sentence aloud. ".repeat(200),
    model: "",
    uploads: 1,
  },
  // An empty voice makes OpenRouter's request builder fetch the catalog for a default.
  {
    provider: "openrouter",
    window: "while the request is built",
    text: "Read this reply.",
    model: "acme/voice",
    uploads: 0,
  },
] as const)(
  "stops a reply when its vault-backed key locks $window",
  ({ provider, text, model, uploads }) =>
    Effect.gen(function* () {
      const reference = {
        provider: SecretProviderId.make("work"),
        reference: "op://Work/Voice/key",
      };
      let secret: string | undefined = "vault-key";
      const upstream = vi.fn<typeof fetch>(async (input) => {
        secret = undefined;
        return new URL(String(input)).pathname.endsWith("/models")
          ? Response.json({ data: [{ id: "acme/voice", supported_voices: ["reader"] }] })
          : new Response(Uint8Array.of(0xff, 0xfb), { headers: { "content-type": "audio/mpeg" } });
      });
      const service = yield* CloudSpeech.CloudSpeech.pipe(
        Effect.provide(
          CloudSpeech.layer.pipe(
            Layer.provide(NodeServices.layer),
            Layer.provide(FetchHttpClient.layer),
            Layer.provide(ServerSettings.ServerSettingsService.layerTest()),
            Layer.provide(
              Layer.succeed(
                SecretResolver.SecretResolver,
                SecretResolver.SecretResolver.of({
                  read: () => Effect.sync(() => [secret]),
                  label: () => Effect.succeed("Work"),
                  invalidate: () => Effect.void,
                }),
              ),
            ),
          ),
        ),
      );
      yield* service.setKey(provider, reference);
      const failure = yield* service
        .stream(provider, { text, model, voice: "", speed: 1, language: "en" })
        .pipe(Stream.runDrain, Effect.flip, Effect.provideService(FetchHttpClient.Fetch, upstream));
      expect(failure).toMatchObject({ reason: "unreadable-key" });
      expect(
        upstream.mock.calls.filter(([url]) => !new URL(String(url)).pathname.endsWith("/models")),
      ).toHaveLength(uploads);
    }),
);

it.effect("splits CJK replies into pieces of at most 1,000 characters", () =>
  Effect.gen(function* () {
    const upstream = vi.fn<typeof fetch>(
      async () =>
        new Response(Uint8Array.of(0xff, 0xfb), { headers: { "content-type": "audio/mpeg" } }),
    );
    const service = yield* CloudSpeech.CloudSpeech.pipe(
      Effect.provide(
        CloudSpeech.layer.pipe(
          Layer.provide(SecretResolverLayer.layer),
          Layer.provide(NodeCrypto.layerSecureRandom),
          Layer.provide(NodeServices.layer),
          Layer.provide(FetchHttpClient.layer),
          Layer.provide(ServerSettings.ServerSettingsService.layerTest()),
        ),
      ),
    );
    yield* service.setKey("xai", Redacted.make("speech-key"));
    yield* service
      .stream("xai", {
        text: "読み上げのテストです。".repeat(250),
        model: "grok-tts",
        voice: "",
        speed: 1,
        language: "ja",
      })
      .pipe(Stream.runDrain, Effect.provideService(FetchHttpClient.Fetch, upstream));
    const inputs = upstream.mock.calls.map(
      ([, init]) => (JSON.parse(String(init?.body)) as { text: string }).text,
    );
    expect(inputs.length).toBeGreaterThan(1);
    expect(inputs.every((input) => input.length <= 1000)).toBe(true);
  }),
);

it.effect("uploads to OpenRouter only for a listed exact model, as zero-retention JSON WAV", () =>
  Effect.gen(function* () {
    const upstream = vi.fn<typeof fetch>(async (input) =>
      new URL(String(input)).pathname.endsWith("/models")
        ? Response.json({ data: [{ id: "acme/transcribe-1" }, { id: "acme/transcribe-2" }] })
        : Response.json({ text: "hello" }),
    );
    const service = yield* CloudSpeech.CloudSpeech.pipe(
      Effect.provide(
        CloudSpeech.layer.pipe(
          Layer.provide(SecretResolverLayer.layer),
          Layer.provide(NodeCrypto.layerSecureRandom),
          Layer.provide(NodeServices.layer),
          Layer.provide(FetchHttpClient.layer),
          Layer.provide(ServerSettings.ServerSettingsService.layerTest()),
        ),
      ),
    );
    const uploads = () =>
      upstream.mock.calls.filter(([url]) => String(url).endsWith("/audio/transcriptions"));
    const transcribe = (model: string | undefined) =>
      service
        .transcribe(
          "openrouter",
          new Uint8Array(new Float32Array([0, 0.5]).buffer),
          { ...DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS, speechLanguage: "en" },
          model,
        )
        .pipe(Effect.provideService(FetchHttpClient.Fetch, upstream));
    yield* service.setKey("openrouter", Redacted.make("router-key"));
    expect(yield* Effect.flip(transcribe(undefined))).toMatchObject({ provider: "openrouter" });
    upstream.mockResolvedValueOnce(new Response(null, { status: 503 }));
    expect(yield* Effect.flip(transcribe("acme/transcribe-2"))).toMatchObject({
      reason: "unavailable",
    });
    expect(yield* Effect.flip(transcribe("acme/delisted"))).toMatchObject({
      provider: "openrouter",
    });
    expect(uploads()).toEqual([]);
    expect(yield* transcribe("acme/transcribe-2")).toBe("hello");
    const [[url, init]] = uploads() as [[URL, RequestInit]];
    expect(new URL(String(upstream.mock.calls[0]![0])).searchParams.get("zdr")).toBe("true");
    expect(String(url)).toBe("https://openrouter.ai/api/v1/audio/transcriptions");
    expect(init.redirect).toBe("error");
    const headers = new Headers(init.headers);
    expect(headers.get("authorization")).toBe("Bearer router-key");
    expect(headers.get("content-type")).toContain("application/json");
    const body = JSON.parse(yield* Effect.promise(() => new Response(init.body).text())) as {
      model: string;
      models?: unknown;
      provider: { zdr: boolean };
      input_audio: { format: string; data: string };
    };
    expect(body).toMatchObject({
      model: "acme/transcribe-2",
      provider: { zdr: true },
      input_audio: { format: "wav" },
    });
    expect(body.models).toBeUndefined();
    const wav = Buffer.from(body.input_audio.data, "base64");
    expect(wav.toString("ascii", 0, 4)).toBe("RIFF");
    expect(wav.readInt16LE(46)).toBe(16384);
  }),
);

it.effect("keeps what the provider said on a failed transcription, for the server trace", () =>
  Effect.gen(function* () {
    const upstream = vi.fn<typeof fetch>();
    const service = yield* CloudSpeech.CloudSpeech.pipe(
      Effect.provide(
        CloudSpeech.layer.pipe(
          Layer.provide(SecretResolverLayer.layer),
          Layer.provide(NodeCrypto.layerSecureRandom),
          Layer.provide(NodeServices.layer),
          Layer.provide(FetchHttpClient.layer),
          Layer.provide(ServerSettings.ServerSettingsService.layerTest()),
        ),
      ),
    );
    yield* service.setKey("openai", Redacted.make("openai-key"));
    const failure = Effect.flip(
      service
        .transcribe("openai", new Uint8Array(new Float32Array([0, 0.5]).buffer), {
          ...DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
          speechLanguage: "en",
        })
        .pipe(Effect.provideService(FetchHttpClient.Fetch, upstream)),
    );
    upstream.mockRejectedValueOnce(new TypeError("fetch failed"));
    expect((yield* failure).cause).toBeDefined();
    upstream.mockResolvedValueOnce(new Response("upstream overloaded", { status: 500 }));
    expect((yield* failure).cause).toBeDefined();
    upstream.mockResolvedValueOnce(Response.json({ transcript: "hello" }));
    expect((yield* failure).cause).toBeDefined();
  }),
);

it.effect("keeps the status-specific reason when the provider's error body stalls", () =>
  Effect.gen(function* () {
    let bodyRead!: () => void;
    const reading = new Promise<void>((resolve) => (bodyRead = resolve));
    let sent!: () => void;
    const sending = new Promise<void>((resolve) => (sent = resolve));
    let answer!: () => void;
    const answered = new Promise<void>((resolve) => (answer = resolve));
    const upstream = vi.fn<typeof fetch>(async () => {
      sent();
      await answered;
      const body = new ReadableStream<Uint8Array>({
        start: (controller) => controller.enqueue(new TextEncoder().encode('{"error":')),
        pull: () => bodyRead(),
      });
      return new Response(body, { status: 429 });
    });
    const service = yield* CloudSpeech.CloudSpeech.pipe(
      Effect.provide(
        CloudSpeech.layer.pipe(
          Layer.provide(SecretResolverLayer.layer),
          Layer.provide(NodeCrypto.layerSecureRandom),
          Layer.provide(NodeServices.layer),
          Layer.provide(FetchHttpClient.layer),
          Layer.provide(ServerSettings.ServerSettingsService.layerTest()),
        ),
      ),
    );
    yield* service.setKey("openai", Redacted.make("openai-key"));
    const fiber = yield* service
      .transcribe("openai", new Uint8Array(new Float32Array([0, 0.5]).buffer), {
        ...DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
        speechLanguage: "en",
      })
      .pipe(Effect.provideService(FetchHttpClient.Fetch, upstream), Effect.flip, Effect.forkChild);
    // Headers arrive just before the transcription deadline, then the body stalls.
    yield* Effect.promise(() => sending);
    yield* TestClock.adjust("119 seconds");
    answer();
    yield* Effect.promise(() => reading);
    yield* TestClock.adjust("2 minutes");
    const error = yield* Fiber.join(fiber);
    expect(error).toMatchObject({ _tag: "CloudSpeechError", reason: "rate-limit" });
    expect(error.cause).toBeDefined();
  }),
);

it.effect(
  "prewarms the OpenRouter catalog on an OpenRouter key check without weakening the ZDR guard",
  () => {
    const catalogRequested = Promise.withResolvers<void>();
    const catalog = Promise.withResolvers<Response>();
    let catalogRequests = 0;
    const upstream = vi.fn<typeof fetch>(async (input) => {
      if (!new URL(String(input)).pathname.endsWith("/models"))
        return Response.json({ text: "hello" });
      catalogRequests += 1;
      catalogRequested.resolve();
      return await catalog.promise;
    });
    const cloudLayer = CloudSpeech.layer.pipe(
      Layer.provide(SecretResolverLayer.layer),
      Layer.provide(NodeCrypto.layerSecureRandom),
      Layer.provide(NodeServices.layer),
      Layer.provide(FetchHttpClient.layer),
      Layer.provide(ServerSettings.ServerSettingsService.layerTest()),
    );
    return Effect.gen(function* () {
      const service = yield* CloudSpeech.CloudSpeech;
      const pcm = new Uint8Array(new Float32Array([0, 0.5]).buffer);
      const transcribe = (model: string) =>
        service.transcribe(
          "openrouter",
          pcm,
          { ...DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS, speechLanguage: "en" },
          model,
        );

      expect(yield* service.configured("openrouter")).toMatchObject({ openrouter: false });
      yield* service.setKey("openrouter", Redacted.make("router-key"));
      expect(yield* service.configured()).toMatchObject({ openrouter: true });
      expect(yield* service.configured("openai")).toMatchObject({ openrouter: true });
      expect(catalogRequests).toBe(0);

      // The key check answers while the catalog fetch is still pending.
      expect(yield* service.configured("openrouter")).toMatchObject({ openrouter: true });
      yield* Effect.promise(() => catalogRequested.promise);
      const pending = yield* transcribe("acme/transcribe-1").pipe(Effect.forkChild);
      catalog.resolve(Response.json({ data: [{ id: "acme/transcribe-1" }] }));
      expect(yield* Fiber.join(pending)).toBe("hello");

      expect(yield* Effect.flip(transcribe("acme/delisted"))).toMatchObject({
        provider: "openrouter",
        reason: "model-unavailable",
      });
      expect(catalogRequests).toBe(1);
    }).pipe(Effect.provide(cloudLayer), Effect.provideService(FetchHttpClient.Fetch, upstream));
  },
);

it.effect("sends directly to Deepgram Nova-3 using Token auth, raw WAV, and keyterms", () =>
  Effect.gen(function* () {
    const reference = {
      provider: SecretProviderId.make("work"),
      reference: "op://Work/Voice/deepgram",
    };
    let resolved: string | undefined;
    let cached: string | undefined;
    const read = vi.fn(() => Effect.sync(() => [(cached ??= resolved)]));
    const upstream = vi.fn<typeof fetch>(async () =>
      Response.json({
        results: { channels: [{ alternatives: [{ transcript: "hello from deepgram" }] }] },
      }),
    );
    const service = yield* CloudSpeech.CloudSpeech.pipe(
      Effect.provide(
        CloudSpeech.layer.pipe(
          Layer.provide(NodeServices.layer),
          Layer.provide(FetchHttpClient.layer),
          Layer.provide(ServerSettings.ServerSettingsService.layerTest()),
          Layer.provide(
            Layer.succeed(SecretResolver.SecretResolver, {
              read,
              label: () => Effect.succeed("Work"),
              invalidate: () =>
                Effect.sync(() => {
                  cached = undefined;
                }),
            }),
          ),
        ),
      ),
    );
    const words = Array.from({ length: 99 }, (_, index) => `word${index}`);
    const transcribe = (
      speechLanguage = "en",
      pcm = new Uint8Array(new Float32Array([0, 0.5]).buffer),
    ) =>
      service
        .transcribe("deepgram", pcm, {
          ...DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
          speechLanguage,
          speechCustomWords: ["T3 Code", ...words].map((term) => ({ term, aliases: [] })),
          speechHints: ["Server"],
        })
        .pipe(Effect.provideService(FetchHttpClient.Fetch, upstream));

    yield* service.setKey("openai", Redacted.make("other"));
    expect((yield* Effect.flip(transcribe()))._tag).toBe("CloudSpeechError");
    yield* service.setKey("deepgram", Redacted.make("dg-secret"));
    expect(yield* service.configured()).toEqual({
      openai: true,
      xai: false,
      openrouter: false,
      elevenlabs: false,
      deepgram: true,
    });
    expect(yield* transcribe("en")).toBe("hello from deepgram");
    const [rawUrl, init] = upstream.mock.calls[0]!;
    const parsed = new URL(String(rawUrl));
    expect(`${parsed.origin}${parsed.pathname}`).toBe("https://api.deepgram.com/v1/listen");
    expect(parsed.searchParams.get("model")).toBe("nova-3");
    expect(parsed.searchParams.get("smart_format")).toBe("true");
    expect(parsed.searchParams.get("language")).toBe("en");
    expect(parsed.searchParams.get("detect_language")).toBeNull();
    expect(parsed.searchParams.get("filler_words")).toBe("false");
    expect(parsed.searchParams.getAll("keyterm")).toEqual([
      "Server",
      "T3 Code",
      ...words.slice(0, 98),
    ]);
    expect(init?.redirect).toBe("error");
    const headers = new Headers(init?.headers);
    expect(headers.get("authorization")).toBe("Token dg-secret");
    expect(headers.get("content-type")).toBe("audio/wav");
    const wavBytes = new Uint8Array(
      yield* Effect.promise(() => new Response(init?.body).arrayBuffer()),
    );
    const wav = new DataView(wavBytes.buffer, wavBytes.byteOffset, wavBytes.byteLength);
    expect(new TextDecoder().decode(wavBytes.subarray(0, 4))).toBe("RIFF");
    expect(wav.getUint32(24, true)).toBe(16_000);
    expect(wav.getInt16(46, true)).toBe(16384);

    // Auto language sends detect_language=true instead of language.
    expect(yield* transcribe("auto")).toBe("hello from deepgram");
    const autoUrl = new URL(String(upstream.mock.calls[1]![0]));
    expect(autoUrl.searchParams.get("language")).toBeNull();
    expect(autoUrl.searchParams.get("detect_language")).toBe("true");

    // 401 maps to rejected-key.
    upstream.mockResolvedValueOnce(new Response("unauthorized", { status: 401 }));
    expect(yield* Effect.flip(transcribe())).toMatchObject({
      provider: "deepgram",
      reason: "rejected-key",
    });

    // Clearing key prevents upstream calls; secret reference resolves at call time.
    yield* service.setKey("deepgram", null);
    expect((yield* service.configured()).deepgram).toBe(false);
    yield* Effect.flip(transcribe());
    expect(upstream).toHaveBeenCalledTimes(3);

    yield* service.setKey("deepgram", reference);
    resolved = "dg-vault-key";
    expect(yield* transcribe()).toBe("hello from deepgram");
    expect(new Headers(upstream.mock.calls[3]?.[1]?.headers).get("authorization")).toBe(
      "Token dg-vault-key",
    );
  }),
);

it("splits long cloud audio at quiet pauses and preserves all samples", () => {
  const sampleRate = 16_000;
  // <= 60s stays a single chunk
  const short = new Float32Array(sampleRate * 60).fill(0.2);
  expect(CloudSpeech.splitCloudSpeechAudio(short)).toHaveLength(1);

  // 135s recording with silence pauses at 42s..43s and 88s..89s
  const long = new Float32Array(sampleRate * 135).fill(0.25);
  long.fill(0, sampleRate * 42, sampleRate * 43);
  long.fill(0, sampleRate * 88, sampleRate * 89);
  const chunks = CloudSpeech.splitCloudSpeechAudio(long);
  expect(chunks).toHaveLength(3);
  for (const chunk of chunks) {
    expect(chunk.length).toBeLessThanOrEqual(sampleRate * 60);
    expect(chunk.length).toBeGreaterThan(0);
  }
  expect(chunks.reduce((sum, chunk) => sum + chunk.length, 0)).toBe(long.length);
  // First cut lands inside the 42s..43s pause; second cut lands inside the 88s..89s pause.
  const firstCutSeconds = chunks[0]!.length / sampleRate;
  const secondCutSeconds = (chunks[0]!.length + chunks[1]!.length) / sampleRate;
  expect(firstCutSeconds).toBeGreaterThanOrEqual(42);
  expect(firstCutSeconds).toBeLessThanOrEqual(43);
  expect(secondCutSeconds).toBeGreaterThanOrEqual(88);
  expect(secondCutSeconds).toBeLessThanOrEqual(89);

  const unaligned = new Uint8Array(long.length * 2 + 1).subarray(1);
  unaligned.set(encodeSpeechPcm16(long));
  const pcm16 = CloudSpeech.splitCloudSpeechAudio({ s16le: unaligned });
  expect(pcm16.map((chunk) => "s16le" in chunk && chunk.s16le.byteLength)).toEqual(
    chunks.map((chunk) => chunk.length * 2),
  );

  // 62s recording splits evenly instead of leaving a tiny 2s tail
  const slightlyOver = new Float32Array(sampleRate * 62).fill(0.2);
  const balanced = CloudSpeech.splitCloudSpeechAudio(slightlyOver);
  expect(balanced).toHaveLength(2);
  expect(balanced[0]!.length / sampleRate).toBeGreaterThanOrEqual(25);
  expect(balanced[1]!.length / sampleRate).toBeGreaterThanOrEqual(25);

  // Full 5-minute recording stays within 60s per chunk with no samples dropped
  const fiveMinutes = new Float32Array(sampleRate * 300).fill(0.1);
  const fullChunks = CloudSpeech.splitCloudSpeechAudio(fiveMinutes);
  expect(fullChunks.length).toBeGreaterThanOrEqual(5);
  expect(fullChunks.every((chunk) => chunk.length <= sampleRate * 60)).toBe(true);
  expect(fullChunks.reduce((sum, chunk) => sum + chunk.length, 0)).toBe(fiveMinutes.length);
});

it("joins chunk transcripts with script-aware spacing", () => {
  expect(CloudSpeech.joinCloudTranscripts(["Hello world.", "", "  Second part. "])).toBe(
    "Hello world. Second part.",
  );
  expect(CloudSpeech.joinCloudTranscripts(["你好", "世界"])).toBe("你好世界");
  expect(CloudSpeech.joinCloudTranscripts(["Hello", "世界"])).toBe("Hello 世界");
});

it.effect("chunks >2 minute OpenRouter recordings and joins responses in order", () =>
  Effect.gen(function* () {
    const sampleRate = 16_000;
    const pcm = new Float32Array(sampleRate * 135).fill(0.2);
    pcm.fill(0, sampleRate * 45, sampleRate * 46);
    pcm.fill(0, sampleRate * 92, sampleRate * 93);
    const wavSizes: number[] = [];
    let uploadIndex = 0;
    const firstChunkGate = Promise.withResolvers<void>();
    const upstream = vi.fn<typeof fetch>(async (input, init) => {
      if (new URL(String(input)).pathname.endsWith("/models")) {
        return Response.json({ data: [{ id: "deepgram/nova-3" }] });
      }
      const index = uploadIndex++;
      const body = JSON.parse(await new Response(init?.body).text()) as {
        input_audio: { data: string; format: string };
      };
      const wav = Buffer.from(body.input_audio.data, "base64");
      wavSizes.push(wav.byteLength);
      // Force chunk 2 to resolve before chunk 1 to verify ordering is preserved.
      if (index === 0) {
        await firstChunkGate.promise;
        return Response.json({ text: "first segment." });
      }
      if (index === 1) {
        firstChunkGate.resolve();
        return Response.json({ text: "second segment." });
      }
      return Response.json({ text: "third segment." });
    });
    const service = yield* CloudSpeech.CloudSpeech.pipe(
      Effect.provide(
        CloudSpeech.layer.pipe(
          Layer.provide(FetchHttpClient.layer),
          Layer.provide(SecretResolverLayer.layer),
          Layer.provide(ServerSettings.ServerSettingsService.layerTest()),
          Layer.provide(NodeCrypto.layerSecureRandom),
          Layer.provide(NodeServices.layer),
        ),
      ),
    );
    yield* service.setKey("openrouter", Redacted.make("router-key"));
    const transcript = yield* service
      .transcribe(
        "openrouter",
        new Uint8Array(pcm.buffer),
        { ...DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS, speechLanguage: "en" },
        "deepgram/nova-3",
      )
      .pipe(Effect.provideService(FetchHttpClient.Fetch, upstream));
    expect(transcript).toBe("first segment. second segment. third segment.");
    expect(wavSizes).toHaveLength(3);
    // Every chunk WAV stays <= 60s (1.92 MB + 44-byte header)
    for (const size of wavSizes) {
      expect(size).toBeLessThanOrEqual(44 + sampleRate * 2 * 60);
    }
  }),
);

it.effect("streams live interim and final Deepgram Nova-3 results over WebSocket", () =>
  Effect.gen(function* () {
    const captured: { url: string; headers: Readonly<Record<string, string>> }[] = [];
    const sentFrames: Array<string | Uint8Array> = [];
    const listeners = new Map<string, Array<(event: unknown) => void>>();
    const emit = (type: string, event: unknown) => {
      for (const listener of listeners.get(type) ?? []) listener(event);
    };
    const fakeSocket: CloudSpeech.CloudSpeechWebSocketHandle = {
      readyState: 1,
      send(data) {
        sentFrames.push(data);
        if (typeof data === "string" && data.includes("CloseStream")) {
          emit("message", {
            data: JSON.stringify({
              type: "Results",
              is_final: true,
              channel: { alternatives: [{ transcript: "world" }] },
            }),
          });
          emit("close", { code: 1000, reason: "" });
        }
      },
      close() {
        emit("close", { code: 1000, reason: "" });
      },
      addEventListener(type, listener) {
        const list = listeners.get(type) ?? [];
        list.push(listener as (event: unknown) => void);
        listeners.set(type, list);
        if (type === "open") {
          queueMicrotask(() => (listener as () => void)());
        }
      },
    };
    const service = yield* CloudSpeech.CloudSpeech.pipe(
      Effect.provide(
        CloudSpeech.layer.pipe(
          Layer.provide(FetchHttpClient.layer),
          Layer.provide(SecretResolverLayer.layer),
          Layer.provide(ServerSettings.ServerSettingsService.layerTest()),
          Layer.provide(NodeCrypto.layerSecureRandom),
          Layer.provide(NodeServices.layer),
          Layer.provide(
            Layer.succeed(CloudSpeech.CloudSpeechWebSocket, (url, headers) => {
              captured.push({ url, headers });
              return fakeSocket;
            }),
          ),
        ),
      ),
    );
    yield* service.setKey("deepgram", Redacted.make("dg-live-key"));

    const stream = yield* service.startStream(
      "deepgram",
      {
        ...DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
        speechLanguage: "auto",
        speechCustomWords: [{ term: "Graphide", aliases: ["graphics"] }],
      },
      { audioEncoding: "pcm16", partialText: true },
    );

    expect(captured).toHaveLength(1);
    const parsedUrl = new URL(captured[0]!.url);
    expect(parsedUrl.origin + parsedUrl.pathname).toBe("wss://api.deepgram.com/v1/listen");
    expect(parsedUrl.searchParams.get("model")).toBe("nova-3");
    expect(parsedUrl.searchParams.get("encoding")).toBe("linear16");
    expect(parsedUrl.searchParams.get("sample_rate")).toBe("16000");
    expect(parsedUrl.searchParams.get("interim_results")).toBe("true");
    expect(parsedUrl.searchParams.get("language")).toBe("multi");
    expect(parsedUrl.searchParams.getAll("keyterm")).toContain("Graphide");
    expect(captured[0]!.headers.authorization).toBe("Token dg-live-key");

    const pcm16 = new Uint8Array(new Int16Array([1000, -1000, 500, -500]).buffer);
    const first = yield* stream.feed(pcm16);
    expect(first.text).toBeNull();

    emit("message", {
      data: JSON.stringify({
        type: "Results",
        is_final: false,
        channel: { alternatives: [{ transcript: "hello graphics" }] },
      }),
    });
    const interim = yield* stream.feed(pcm16);
    expect(interim.text).toEqual({ committed: "", tentative: "hello Graphide" });

    emit("message", {
      data: JSON.stringify({
        type: "Results",
        is_final: true,
        channel: { alternatives: [{ transcript: "hello graphics" }] },
      }),
    });
    const committed = yield* stream.feed(pcm16);
    expect(committed.text).toEqual({ committed: "hello Graphide", tentative: "" });

    const final = yield* stream.finish;
    expect(final).toBe("hello Graphide world");
    expect(sentFrames.at(-1)).toBe(JSON.stringify({ type: "CloseStream" }));
  }).pipe(Effect.scoped),
);

it.effect("classifies an HTTP rejection hidden by the WebSocket handshake", () =>
  Effect.gen(function* () {
    const undici = loadUndici();
    const agent = new undici.MockAgent();
    agent.disableNetConnect();
    agent
      .get("https://api.deepgram.com")
      .intercept({ path: /^\/v1\/listen/ })
      .reply(402, "");
    using _dispatcher = vi.spyOn(undici, "getGlobalDispatcher").mockReturnValue(agent);
    yield* Effect.addFinalizer(() => Effect.promise(() => agent.close()));
    const service = yield* CloudSpeech.CloudSpeech.pipe(
      Effect.provide(
        CloudSpeech.layer.pipe(
          Layer.provide(FetchHttpClient.layer),
          Layer.provide(SecretResolverLayer.layer),
          Layer.provide(ServerSettings.ServerSettingsService.layerTest()),
          Layer.provide(NodeCrypto.layerSecureRandom),
          Layer.provide(NodeServices.layer),
        ),
      ),
    );
    yield* service.setKey("deepgram", Redacted.make("test-key"));
    const error = yield* Effect.flip(
      service.startStream("deepgram", DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS),
    );
    expect(error).toMatchObject({ reason: "rejected-key" });
    agent.assertNoPendingInterceptors();
  }).pipe(Effect.scoped),
);

function liveSocket() {
  const listeners = new Map<string, (event: unknown) => void>();
  const emit = (type: string, event: unknown) => listeners.get(type)?.(event);
  const frames: Uint8Array[] = [];
  let closeCode = 1000;
  const socket: CloudSpeech.CloudSpeechWebSocketHandle = {
    readyState: 1,
    send(data) {
      if (typeof data === "string") emit("close", { code: closeCode });
      else frames.push(data);
    },
    close() {
      emit("close", { code: 1000 });
    },
    addEventListener(type, listener) {
      listeners.set(type, listener as (event: unknown) => void);
    },
  };
  return {
    socket,
    frames,
    emit,
    failClose: () => {
      closeCode = 1006;
    },
    result(transcript: string, final: boolean, timing?: { start: number; duration: number }) {
      emit("message", {
        data: JSON.stringify({
          type: "Results",
          is_final: final,
          ...timing,
          channel: { alternatives: [{ transcript }] },
        }),
      });
    },
  };
}

const liveSpeech = Effect.gen(function* () {
  const sockets: ReturnType<typeof liveSocket>[] = [];
  const service = yield* CloudSpeech.CloudSpeech.pipe(
    Effect.provide(
      CloudSpeech.layer.pipe(
        Layer.provide(FetchHttpClient.layer),
        Layer.provide(SecretResolverLayer.layer),
        Layer.provide(ServerSettings.ServerSettingsService.layerTest()),
        Layer.provide(NodeCrypto.layerSecureRandom),
        Layer.provide(NodeServices.layer),
        Layer.provide(
          Layer.succeed(CloudSpeech.CloudSpeechWebSocket, () => {
            const next = liveSocket();
            sockets.push(next);
            if (sockets.length === 1) queueMicrotask(() => next.emit("open", {}));
            return next.socket;
          }),
        ),
      ),
    ),
  );
  yield* service.setKey("deepgram", Redacted.make("test-key"));
  const stream = yield* service.startStream("deepgram", DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS, {
    audioEncoding: "pcm16",
    partialText: true,
  });
  return { stream, sockets, first: sockets[0]! };
});

it.effect(
  "replays only unfinalized samples in order and rebases subsequent socket timestamps",
  () =>
    Effect.gen(function* () {
      const { stream, sockets, first } = yield* liveSpeech;
      yield* stream.feed(Uint8Array.of(1, 0, 2, 0, 3, 0));
      first.result("one", true, { start: 0, duration: 2 / 16000 });
      first.result("tw", false);
      first.emit("error", new Error("offline"));
      first.emit("close", { code: 1006 });
      expect(yield* stream.feed(Uint8Array.of(4, 0))).toEqual({
        revision: 2,
        text: { committed: "one", tentative: "tw" },
      });
      yield* TestClock.adjust(250);
      expect(sockets).toHaveLength(2);
      const second = sockets[1]!;
      yield* stream.feed(Uint8Array.of(5, 0));
      second.emit("open", {});
      yield* stream.feed(Uint8Array.of(6, 0));
      expect(second.frames.flatMap((frame) => [...frame])).toEqual([3, 0, 4, 0, 5, 0, 6, 0]);
      first.result("late", true);
      second.result("two", true, { start: 1 / 16000, duration: 2 / 16000 });
      second.emit("close", { code: 1006 });
      yield* TestClock.adjust(250);
      const third = sockets[2]!;
      third.emit("open", {});
      expect(third.frames).toEqual([Uint8Array.of(6, 0)]);
      third.result("three", true);
      expect(yield* stream.finish).toBe("one two three");
    }).pipe(Effect.scoped),
);

it.effect.each(["reconnecting", "closing"] as const)(
  "finishes via REST with only the unfinalized tail when %s",
  (phase) =>
    Effect.gen(function* () {
      const { stream, first, sockets } = yield* liveSpeech;
      let attempts = 0;
      const upstream = vi.fn<typeof fetch>(async (_input, init) => {
        const body = new Uint8Array(await new Response(init?.body).arrayBuffer());
        expect([...body.subarray(44)]).toEqual([3, 0, 4, 0]);
        if (++attempts === 1) return new Response(null, { status: 503 });
        return Response.json({
          results: { channels: [{ alternatives: [{ transcript: "complete" }] }] },
        });
      });
      yield* stream.feed(Uint8Array.of(1, 0, 2, 0, 3, 0));
      first.result("already", true, { start: 0, duration: 2 / 16000 });
      first.result("stale", false);
      if (phase === "reconnecting") first.emit("close", { code: 1006 });
      else first.failClose();
      yield* stream.feed(Uint8Array.of(4, 0));
      const final = yield* stream.finish.pipe(
        Effect.provideService(FetchHttpClient.Fetch, upstream),
        Effect.forkChild,
      );
      yield* TestClock.adjust(500);
      expect(yield* Fiber.join(final)).toBe("already complete");
      expect(upstream).toHaveBeenCalledTimes(2);
      yield* TestClock.adjust(1000);
      expect(sockets).toHaveLength(1);
    }).pipe(Effect.scoped),
);

it.effect("stops reconnecting immediately when all audio has been committed", () =>
  Effect.gen(function* () {
    const { stream, first, sockets } = yield* liveSpeech;
    yield* stream.feed(Uint8Array.of(1, 0));
    first.result("done", true);
    first.emit("close", { code: 1006 });
    yield* TestClock.adjust(250);
    expect(sockets).toHaveLength(2);
    expect(yield* stream.finish).toBe("done");
    sockets[1]!.emit("open", {});
    yield* TestClock.adjust("2 minutes");
    expect(sockets).toHaveLength(2);
    expect(sockets[1]!.frames).toEqual([]);
  }).pipe(Effect.scoped),
);

it.effect.each(["error", "close"] as const)(
  "rejects bad live credentials on %s without retry",
  (event) =>
    Effect.gen(function* () {
      const { stream, first, sockets } = yield* liveSpeech;
      first.emit(event, event === "close" ? { code: 4003 } : new Error("HTTP 401"));
      expect(yield* Effect.flip(stream.feed(Uint8Array.of(1, 0)))).toMatchObject({
        reason: "rejected-key",
      });
      expect(yield* Effect.flip(stream.finish)).toMatchObject({ reason: "rejected-key" });
      yield* TestClock.adjust("2 minutes");
      expect(sockets).toHaveLength(1);
    }).pipe(Effect.scoped),
);

it.effect("bounds a continuous outage including stalled replacement handshakes", () =>
  Effect.gen(function* () {
    const { stream, first } = yield* liveSpeech;
    first.emit("close", { code: 1006 });
    yield* TestClock.adjust("91 seconds");
    expect(yield* Effect.flip(stream.feed(Uint8Array.of(1, 0)))).toMatchObject({
      reason: "unavailable",
    });
  }).pipe(Effect.scoped),
);

it.effect("streams REST cloud providers incrementally on pauses so finish is fast", () =>
  Effect.gen(function* () {
    let callCount = 0;
    const upstream = vi.fn<typeof fetch>(async () => {
      callCount += 1;
      if (callCount === 1) return new Response(null, { status: 503 });
      if (callCount === 2) return new Response(null, { status: 429 });
      return Response.json({ text: callCount === 3 ? "first clause." : "tail words." });
    });
    const service = yield* CloudSpeech.CloudSpeech.pipe(
      Effect.provide(
        CloudSpeech.layer.pipe(
          Layer.provide(FetchHttpClient.layer),
          Layer.provide(SecretResolverLayer.layer),
          Layer.provide(ServerSettings.ServerSettingsService.layerTest()),
          Layer.provide(NodeCrypto.layerSecureRandom),
          Layer.provide(NodeServices.layer),
        ),
      ),
    );
    yield* service.setKey("openai", Redacted.make("sk-test-key"));

    const stream = yield* service
      .startStream(
        "openai",
        { ...DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS, speechLanguage: "en" },
        { audioEncoding: "float32", partialText: true },
      )
      .pipe(Effect.provideService(FetchHttpClient.Fetch, upstream));

    // Feed 4 seconds of speech followed by 500ms of silence to trigger an early background chunk.
    const speechSecond = new Float32Array(16_000).fill(0.25);
    const silenceHalfSecond = new Float32Array(8_000).fill(0);
    for (let i = 0; i < 4; i++) {
      yield* stream.feed(new Uint8Array(speechSecond.buffer));
    }
    yield* stream.feed(new Uint8Array(silenceHalfSecond.buffer));
    yield* TestClock.adjust(1500);

    // First clause should already be transcribed and surfaced before finish().
    const tailSpeech = new Float32Array(8_000).fill(0.2);
    const liveUpdate = yield* stream.feed(new Uint8Array(tailSpeech.buffer));
    expect(upstream).toHaveBeenCalledTimes(3);
    expect(liveUpdate.text).toEqual({ committed: "first clause.", tentative: "" });

    const final = yield* stream.finish;
    expect(upstream).toHaveBeenCalledTimes(4);
    expect(final).toBe("first clause. tail words.");
  }).pipe(Effect.scoped),
);
