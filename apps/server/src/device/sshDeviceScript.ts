import { deviceToolMaintenanceScript } from "./deviceToolMaintenance.ts";
import {
  AGENT_DEVICE_VERSION,
  DEVICE_HUB_VERSION,
  DeviceToolchainInstallError,
  NPM_ERROR_CODE,
} from "./DeviceToolchain.ts";
import { rawAsset } from "../rawAsset.ts";

export const quoteRemoteArg = (value: string) => `'${value.replaceAll("'", "'\"'\"'")}'`;

export const remoteDeviceEnvironment = `export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
if [ -z "$ANDROID_HOME" ]; then
  if [ -n "$ANDROID_SDK_ROOT" ]; then export ANDROID_HOME="$ANDROID_SDK_ROOT";
  elif [ -d "$HOME/Library/Android/sdk" ]; then export ANDROID_HOME="$HOME/Library/Android/sdk";
  elif [ -d "$HOME/Android/Sdk" ]; then export ANDROID_HOME="$HOME/Android/Sdk"; fi
fi
if [ -n "$ANDROID_HOME" ]; then export PATH="$ANDROID_HOME/platform-tools:$ANDROID_HOME/emulator:$PATH"; fi
if [ -z "$JAVA_HOME" ] && ! java -version >/dev/null 2>&1; then
  for device_java_home in "$HOME/.local/opt/android-studio/jbr" /opt/android-studio/jbr /Applications/Android\\ Studio.app/Contents/jbr/Contents/Home "$HOME/Applications/Android Studio.app/Contents/jbr/Contents/Home"; do
    if [ -x "$device_java_home/bin/java" ]; then export JAVA_HOME="$device_java_home"; break; fi
  done
fi
if [ -n "$JAVA_HOME" ]; then export PATH="$JAVA_HOME/bin:$PATH"; fi
`;

const sshDeviceSource = rawAsset("device/sshDevice.raw.cjs");

const REMOTE_INSTALL_FAILURE =
  /^Installing (\S+) with npm failed(?: \(npm error code (E[A-Z0-9]+)\))?\.$/mu;

/** Reads the line the script's install() prints when npm fails. */
export const remoteInstallError = (stderr: string, cause: unknown) => {
  const match = REMOTE_INSTALL_FAILURE.exec(stderr);
  if (!match) return undefined;
  return new DeviceToolchainInstallError({
    tool: match[1]!,
    step: "running npm install",
    npmCode: match[2],
    cause,
  });
};

/** Runs on the host and returns host-local paths. */
export const remoteDeviceScript = (
  owner: string,
  mode: "probe" | "start" | "agent-start" | "stop-agent" | "stop",
) =>
  `
const owner = ${JSON.stringify(owner)};
const mode = ${JSON.stringify(mode)};
const hubVersion = ${JSON.stringify(DEVICE_HUB_VERSION)};
const agentVersion = ${JSON.stringify(AGENT_DEVICE_VERSION)};
const npmErrorCode = ${NPM_ERROR_CODE};
` +
  deviceToolMaintenanceScript +
  sshDeviceSource;
