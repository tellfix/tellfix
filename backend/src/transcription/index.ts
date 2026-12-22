import { createGroq } from "@ai-sdk/groq";
import { createOpenAI } from "@ai-sdk/openai";
import { transcribe } from "ai";
import type { TranscriptionModel } from "ai";

/** Speech to text for voice notes and screen recordings. Optional: without
 *  one, reports arrive with no transcript. */
export interface Transcriber {
  /** The words spoken in `media`: an audio note (webm/mp4/mpeg/ogg/wav) or a
   *  screen recording's container (webm/mp4), whose audio track is the one to
   *  transcribe. Throws when it can't; the issue's transcript is then marked
   *  failed. `signal` aborts when the backend stops waiting
   *  (`options.transcriptionTimeoutMs`); the transcript is marked failed then
   *  too, whether or not the call stops. */
  transcribe(media: Uint8Array, opts?: { signal?: AbortSignal }): Promise<string>;
}

export interface ProviderOptions {
  apiKey: string;
  /** The provider's default unless set. */
  model?: string;
}

/** An MP4 (or M4A) says so four bytes in: a box size, then `ftyp`. */
function isMp4(media: Uint8Array): boolean {
  return new TextDecoder("latin1").decode(media.subarray(4, 8)) === "ftyp";
}

/** `model`, told its audio is MP4. The SDK looks for `ftyp` at the first byte,
 *  so it misses these and would label Safari's voice notes as WAV. */
function asMp4(model: TranscriptionModel): TranscriptionModel {
  if (typeof model === "string") return model;
  const doGenerate = (options: object) =>
    (model.doGenerate as (options: object) => unknown)({ ...options, mediaType: "audio/mp4" });
  return Object.create(model, { doGenerate: { value: doGenerate } }) as TranscriptionModel;
}

/** Any Vercel AI SDK transcription model. The SDK detects the audio format
 *  from the file signature, except MP4's. */
export function aiSdkTranscriber(model: TranscriptionModel): Transcriber {
  return {
    async transcribe(media, opts) {
      const { text } = await transcribe({
        model: isMp4(media) ? asMp4(model) : model,
        audio: media,
        ...(opts?.signal && { abortSignal: opts.signal }),
      });
      return text;
    },
  };
}

/** Groq's hosted Whisper. */
export function groqTranscriber({ apiKey, model }: ProviderOptions): Transcriber {
  return aiSdkTranscriber(createGroq({ apiKey }).transcription(model || "whisper-large-v3-turbo"));
}

/** OpenAI's transcription models. */
export function openaiTranscriber({ apiKey, model }: ProviderOptions): Transcriber {
  return aiSdkTranscriber(createOpenAI({ apiKey }).transcription(model || "gpt-4o-mini-transcribe"));
}

/** The providers TRANSCRIPTION_PROVIDER can name, with the env var holding
 *  each one's key. Adding a provider = one entry here + its key in env.ts. */
export const TRANSCRIPTION_PROVIDERS = {
  groq: { create: groqTranscriber, keyVar: "GROQ_API_KEY" },
  openai: { create: openaiTranscriber, keyVar: "OPENAI_API_KEY" },
} as const;
