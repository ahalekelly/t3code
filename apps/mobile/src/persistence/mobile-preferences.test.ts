import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { vi } from "vite-plus/test";

vi.mock("expo-secure-store", () => ({}));

import * as MobileDatabase from "./mobile-database";
import * as MobilePreferences from "./mobile-preferences";
import * as MobileSecureStorage from "./mobile-secure-storage";

function makeStores() {
  const stored = {
    payload: JSON.stringify({ threadListSettledShelfExpanded: true }),
    updatedAt: 1,
  };
  const state = { databaseReadable: true, stored };
  const unused = Effect.die("unused in this test");
  const database = MobileDatabase.MobileDatabase.of({
    loadCache: () => unused,
    listCache: () => unused,
    saveCache: () => unused,
    removeCache: () => unused,
    clearCacheKind: () => unused,
    clearEnvironmentCache: () => unused,
    clearAllCaches: unused,
    inspectCaches: unused,
    loadPreferencesJson: Effect.suspend(() =>
      state.databaseReadable
        ? Effect.succeedSome(state.stored)
        : Effect.fail(
            new MobileDatabase.MobileDatabaseError({
              operation: "load-preferences",
              cause: "locked",
            }),
          ),
    ),
    savePreferencesJson: (payload, updatedAt) =>
      Effect.sync(() => {
        state.stored = { payload, updatedAt };
      }),
  });
  const secure = new Map<string, string>();
  const secureStorage = MobileSecureStorage.MobileSecureStorage.of({
    getItem: (key) => Effect.sync(() => secure.get(key) ?? null),
    setItem: (key, value) => Effect.sync(() => void secure.set(key, value)),
    removeItem: (key) => Effect.sync(() => void secure.delete(key)),
  });
  const layer = MobilePreferences.layer.pipe(
    Layer.provide(Layer.succeed(MobileDatabase.MobileDatabase, database)),
    Layer.provide(Layer.succeed(MobileSecureStorage.MobileSecureStorage, secureStorage)),
  );
  return { state, layer, secure };
}

describe("MobilePreferencesStore", () => {
  it.effect(
    "keeps changes made while the database is unreadable without losing its settings",
    () => {
      const { state, layer, secure } = makeStores();
      return Effect.gen(function* () {
        const store = yield* MobilePreferences.MobilePreferencesStore;
        state.databaseReadable = false;
        yield* store.savePatch({ threadListWorkingShelfExpanded: true });
        expect(JSON.parse(state.stored.payload)).toEqual({ threadListSettledShelfExpanded: true });

        state.databaseReadable = true;
        const merged = {
          threadListSettledShelfExpanded: true,
          threadListWorkingShelfExpanded: true,
        };
        expect(yield* store.load).toEqual(merged);
        expect(JSON.parse(state.stored.payload)).toEqual(merged);
        expect(secure.size).toBe(0);
      }).pipe(Effect.provide(layer));
    },
  );
});
