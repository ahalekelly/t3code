import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { resolveVoiceTranscriptionSource } from "../lib/voiceTranscriptionSources";
import { mobilePreferencesAtom } from "./preferences";
import { sourceApiKeysAtom } from "./voiceApiKeys";

export const voiceInputSettingsAtom = Atom.make((get) => {
  const preferencesResult = get(mobilePreferencesAtom);
  const openAiKeysResult = get(sourceApiKeysAtom("openai"));
  const azureKeysResult = get(sourceApiKeysAtom("azure"));
  const preferences = AsyncResult.isSuccess(preferencesResult) ? preferencesResult.value : {};
  const openAiKeys = AsyncResult.isSuccess(openAiKeysResult) ? openAiKeysResult.value : [];
  const azureKeys = AsyncResult.isSuccess(azureKeysResult) ? azureKeysResult.value : [];
  const transcriptionSource = resolveVoiceTranscriptionSource(
    preferences.voiceTranscriptionSource,
    openAiKeys.length > 0,
  );
  return {
    transcriptionSource,
    transcriptionKeys:
      transcriptionSource === "openai"
        ? openAiKeys
        : transcriptionSource === "azure"
          ? azureKeys
          : [],
  };
}).pipe(Atom.withLabel("mobile:voice:input-settings"));
