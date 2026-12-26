import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { MobileSecureStorage } from "../persistence/mobile-secure-storage";
import {
  VOICE_API_KEYS,
  type CloudTranscriptionSource,
  type VoiceApiKey,
} from "../lib/voiceTranscriptionSources";
import * as Runtime from "../lib/runtime";

const voiceApiKeysRuntime = Atom.runtime(Runtime.layer);

const storageKey = (key: VoiceApiKey) => `t3code.voice.${key}-api-key`;

const storedApiKeyAtom = Atom.family((key: VoiceApiKey) =>
  voiceApiKeysRuntime
    .atom(MobileSecureStorage.pipe(Effect.flatMap((storage) => storage.getItem(storageKey(key)))))
    .pipe(Atom.keepAlive, Atom.withLabel(`mobile:voice:${key}-api-key:stored`)),
);

// A completed write outranks the keychain read for the rest of the session, so
// readers see the new key without waiting for another read.
const writtenApiKeyAtom = Atom.family((key: VoiceApiKey) =>
  Atom.make(Option.none<string | null>()).pipe(
    Atom.keepAlive,
    Atom.withLabel(`mobile:voice:${key}-api-key:written`),
  ),
);

export const voiceApiKeyAtom = Atom.family((key: VoiceApiKey) =>
  Atom.make((get) => {
    const written = get(writtenApiKeyAtom(key));
    return Option.isSome(written) ? AsyncResult.success(written.value) : get(storedApiKeyAtom(key));
  }).pipe(Atom.keepAlive, Atom.withLabel(`mobile:voice:${key}-api-key`)),
);

export const sourceApiKeysAtom = Atom.family((source: CloudTranscriptionSource) =>
  Atom.make((get) =>
    AsyncResult.map(
      AsyncResult.all(
        (Object.keys(VOICE_API_KEYS) as VoiceApiKey[])
          .filter((key) => VOICE_API_KEYS[key].source === source)
          .map((key) => get(voiceApiKeyAtom(key))),
      ),
      (keys) => keys.filter((key) => key !== null),
    ),
  ).pipe(Atom.keepAlive, Atom.withLabel(`mobile:voice:${source}-api-keys`)),
);

export const setVoiceApiKeyAtom = Atom.family((key: VoiceApiKey) =>
  voiceApiKeysRuntime
    .fn((value: string, get) => {
      const trimmed = value.trim();
      return MobileSecureStorage.pipe(
        Effect.flatMap((storage) =>
          trimmed === ""
            ? storage.removeItem(storageKey(key))
            : storage.setItem(storageKey(key), trimmed),
        ),
        Effect.tap(() =>
          Effect.sync(() =>
            get.set(writtenApiKeyAtom(key), Option.some(trimmed === "" ? null : trimmed)),
          ),
        ),
      );
    })
    .pipe(Atom.keepAlive, Atom.withLabel(`mobile:voice:${key}-api-key:set`)),
);
