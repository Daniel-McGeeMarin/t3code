import type { VoiceTranscriber } from "@t3tools/client-runtime/voice-input";
import type { SpeechStreamText } from "@t3tools/contracts/speech";

export async function getLocalVoiceTranscriber(): Promise<VoiceTranscriber | null> {
  return null;
}

export function subscribeLocalVoicePreview(
  _listener: (preview: SpeechStreamText) => void,
): () => void {
  return () => {};
}
