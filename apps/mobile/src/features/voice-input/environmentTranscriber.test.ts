import type { SpeechUpload } from "@t3tools/shared/speech";
import { expect, it, vi } from "vite-plus/test";
import { createEnvironmentTranscriber } from "./environmentTranscriber";

it("never uploads a recording whose grant changed while the phone decoded it", async () => {
  let grant = 1;
  const decoding = Promise.withResolvers<void>();
  const decoded = Promise.withResolvers<Uint8Array>();
  const upload = vi.fn(async () => "hello");
  const transcriber = createEnvironmentTranscriber({
    canSend: () => grant === 1,
    prepare: async () => "en",
    decode: () => {
      decoding.resolve();
      return decoded.promise;
    },
    upload,
  });
  const options = { signal: new AbortController().signal };
  const recording = await transcriber.prepare(options);
  const transcription = recording.transcribe("file:///draft.m4a", options);
  await decoding.promise;
  grant++;
  decoded.resolve(new Uint8Array([0, 128, 0, 64]));
  await expect(transcription).rejects.toMatchObject({ code: "cancelled" });
  expect(upload).not.toHaveBeenCalled();
});

it("uploads the decoded 16-bit samples only after the recording is finished", async () => {
  const upload = vi.fn(async (pcm: SpeechUpload) => {
    expect(pcm).toEqual({ s16le: new Uint8Array([0, 128, 0, 64]) });
    return "hello";
  });
  const ready = Promise.withResolvers<string>();
  const transcriber = createEnvironmentTranscriber({
    canSend: () => true,
    prepare: () => ready.promise,
    decode: async () => new Uint8Array([255, 0, 128, 0, 64, 255]).subarray(1, 5),
    upload,
  });
  const options = { signal: new AbortController().signal };
  const recording = await transcriber.prepare(options);
  const starting = recording.start?.("file:///draft.m4a", options);
  expect(upload).not.toHaveBeenCalled();
  ready.resolve("en");
  await starting;
  expect(recording.locale).toBe("en");
  expect(upload).not.toHaveBeenCalled();
  await expect(recording.transcribe("file:///draft.m4a", options)).resolves.toBe("hello");
});

it("uploads an odd-length M4A intact and rechecks the grant after reading it", async () => {
  const bytes = new Uint8Array([1, 2, 3]);
  let granted = true;
  const upload = vi.fn(async () => "hello");
  const decode = vi.fn();
  const readM4a = vi.fn(async () => bytes);
  const transcriber = createEnvironmentTranscriber({
    canSend: () => granted,
    prepare: async () => "en",
    readM4a,
    decode,
    upload,
  });
  const options = { signal: new AbortController().signal };
  const recording = await transcriber.prepare(options);
  await recording.transcribe("file:///voice.m4a", options);
  expect(upload).toHaveBeenCalledWith({ m4a: bytes }, options.signal);
  readM4a.mockImplementationOnce(async () => {
    granted = false;
    return bytes;
  });
  await expect(recording.transcribe("file:///voice.m4a", options)).rejects.toMatchObject({
    code: "cancelled",
  });
  expect(upload).toHaveBeenCalledTimes(1);
  expect(decode).not.toHaveBeenCalled();
});

it("streams live PCM16 when openStream succeeds without waiting for batch decode/upload", async () => {
  const decode = vi.fn(async () => new Uint8Array([0, 1]));
  const upload = vi.fn(async () => "batch");
  const fed: Uint8Array[] = [];
  let boundConsumer: ((pcm16: Uint8Array) => void) | null = null;
  const finish = vi.fn(async () => "streamed hello");
  const transcriber = createEnvironmentTranscriber({
    canSend: () => true,
    prepare: async () => "en",
    openStream: async () => ({
      locale: "en",
      feedPcm16: (chunk) => fed.push(chunk),
      finish,
      cancel: vi.fn(),
    }),
    bindPcmConsumer: (consumer) => {
      boundConsumer = consumer;
    },
    decode,
    upload,
  });
  const options = { signal: new AbortController().signal };
  const recording = await transcriber.prepare(options);
  await recording.start?.("file:///draft.pcm", options);
  expect(recording.streaming).toBeDefined();
  expect(boundConsumer).not.toBeNull();
  boundConsumer!(new Uint8Array([10, 20, 30, 40]));
  expect(fed).toHaveLength(1);
  await expect(recording.streaming!.finish(options)).resolves.toBe("streamed hello");
  expect(boundConsumer).toBeNull();
  expect(decode).not.toHaveBeenCalled();
  expect(upload).not.toHaveBeenCalled();
});
