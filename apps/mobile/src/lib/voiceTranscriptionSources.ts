import { msg } from "gt-react-native";

/**
 * Kept free of native imports so persistence can validate the stored choice without pulling in a
 * transcriber.
 */
export const VOICE_TRANSCRIPTION_SOURCE_LABELS = {
  local: "This device",
  openai: "OpenAI",
  azure: "Microsoft MAI",
} as const;

export type VoiceTranscriptionSource = keyof typeof VOICE_TRANSCRIPTION_SOURCE_LABELS;
export type CloudTranscriptionSource = Exclude<VoiceTranscriptionSource, "local">;
export const CLOUD_TRANSCRIPTION_SOURCES: readonly CloudTranscriptionSource[] = ["openai", "azure"];

/** A source tries its keys in this order, so Azure's free key goes before the paid one. */
export const VOICE_API_KEYS = {
  openai: { source: "openai", label: "OpenAI", placeholder: "sk-..." },
  azureFree: {
    source: "azure",
    label: msg("Azure Speech free (F0)"),
    placeholder: msg("West US 2 F0 key"),
  },
  azure: {
    source: "azure",
    label: msg("Azure Speech paid (S0)"),
    placeholder: msg("West US 2 S0 key"),
  },
} as const satisfies Record<
  string,
  { source: CloudTranscriptionSource; label: string; placeholder: string }
>;
export type VoiceApiKey = keyof typeof VOICE_API_KEYS;

export function resolveVoiceTranscriptionSource(
  preference: VoiceTranscriptionSource | undefined,
  hasOpenAiApiKey: boolean,
): VoiceTranscriptionSource {
  return preference ?? (hasOpenAiApiKey ? "openai" : "local");
}
