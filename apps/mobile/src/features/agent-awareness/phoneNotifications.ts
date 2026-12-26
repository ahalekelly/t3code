import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import * as Effect from "effect/Effect";
import Constants from "expo-constants";
import * as Notifications from "expo-notifications";
import { AppState, Platform } from "react-native";

import { runtime } from "../../lib/runtime";
import * as MobileStorage from "../../persistence/mobile-storage";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentServerConfigsAtom, serverEnvironment } from "../../state/server";
import { requestAgentNotificationPermission } from "./notificationPermissions";
import { resolveApsEnvironment } from "./registrationPayload";

const teamId: unknown = Constants.expoConfig?.extra?.iosPersonalTeam;
const bundleId = Constants.expoConfig?.ios?.bundleIdentifier;

/** Personal iOS builds are signed by the user's own team, so their servers push to Apple directly. */
export const supportsPhoneNotifications = Platform.OS === "ios" && typeof teamId === "string";

const registeredTokens = new Map<EnvironmentId, string>();
let pushToken: string | null = null;
let registering = false;
let registerAgain = false;

async function registerOnce(): Promise<void> {
  if (typeof teamId !== "string" || !bundleId) return;
  const { granted } = await Notifications.getPermissionsAsync();
  if (!granted) return;
  if (pushToken === null) {
    const token = await Notifications.getDevicePushTokenAsync();
    if (typeof token.data !== "string") return;
    pushToken = token.data;
  }
  const token = pushToken;
  const deviceId = await runtime.runPromise(
    Effect.flatMap(
      MobileStorage.MobileStorage,
      (storage) => storage.loadOrCreateAgentAwarenessDeviceId,
    ),
  );
  const configs = appAtomRegistry.get(environmentServerConfigsAtom);
  await Promise.all(
    [...configs].map(async ([environmentId, config]) => {
      if (
        config.environment.capabilities.phoneNotifications !== true ||
        registeredTokens.get(environmentId) === token
      ) {
        return;
      }
      const result = await runAtomCommand(
        appAtomRegistry,
        serverEnvironment.registerPhone,
        {
          environmentId,
          input: {
            deviceId,
            pushToken: token,
            bundleId,
            teamId,
            apnsEnvironment: resolveApsEnvironment(Constants.expoConfig?.extra?.appVariant),
          },
        },
        { reportFailure: false },
      );
      if (AsyncResult.isSuccess(result)) registeredTokens.set(environmentId, token);
    }),
  );
}

/** Tells every connected server how to reach this phone. A server missed here gets the next try. */
async function registerPhone(): Promise<void> {
  if (registering) {
    registerAgain = true;
    return;
  }
  registering = true;
  try {
    do {
      registerAgain = false;
      await registerOnce();
    } while (registerAgain);
  } catch (error) {
    console.warn("[notifications] could not register this phone", error);
  } finally {
    registering = false;
  }
}

/** App-lifetime: registers on launch, on return to the app, and when a server or token appears. */
export function installPhoneNotificationRegistration(): () => void {
  if (!supportsPhoneNotifications) return () => {};
  const unsubscribe = appAtomRegistry.subscribe(
    environmentServerConfigsAtom,
    () => void registerPhone(),
    { immediate: true },
  );
  const tokens = Notifications.addPushTokenListener((token) => {
    if (typeof token.data !== "string" || token.data === pushToken) return;
    pushToken = token.data;
    void registerPhone();
  });
  const appState = AppState.addEventListener("change", (state) => {
    if (state === "active") void registerPhone();
  });
  return () => {
    unsubscribe();
    tokens.remove();
    appState.remove();
  };
}

export type SetThreadNotificationsResult = "saved" | "denied" | "failed";

export async function setThreadNotifications(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly enabled: boolean;
}): Promise<SetThreadNotificationsResult> {
  if (input.enabled) {
    const permission = await runtime
      .runPromise(requestAgentNotificationPermission)
      .catch(() => null);
    if (permission === null) return "failed";
    if (permission.type !== "granted") return "denied";
    void registerPhone();
  }
  const config = appAtomRegistry.get(environmentServerConfigsAtom).get(input.environmentId);
  if (!config) return "failed";
  const others = config.settings.phoneNotificationThreadIds.filter((id) => id !== input.threadId);
  const result = await runAtomCommand(
    appAtomRegistry,
    serverEnvironment.updateSettings,
    {
      environmentId: input.environmentId,
      input: {
        patch: {
          phoneNotificationThreadIds: input.enabled ? [...others, input.threadId] : others,
        },
      },
    },
    { reportFailure: false },
  );
  return AsyncResult.isSuccess(result) ? "saved" : "failed";
}
