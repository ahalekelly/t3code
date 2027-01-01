import { elevenLabsIcon, openRouterIcon, xaiIcon } from "@t3tools/client-runtime/provider-clients";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type { ReadAloudSettings } from "@t3tools/contracts/readAloud";
import { CLOUD_SPEECH_LABELS, type CloudSpeechProvider } from "@t3tools/contracts/speech";
import type { ProviderIcon } from "@t3tools/provider-core/client";
import { CpuIcon, Volume2Icon, VolumeXIcon } from "lucide-react";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { ProviderPackageIcon } from "../chat/ProviderPackageIcon";

const microsoftIcon: ProviderIcon = {
  viewBox: "0 0 21 21",
  fill: { light: "#F25022", dark: "#F25022" },
  paths: [
    { d: "M0 0h10v10H0z" },
    { d: "M11 0h10v10H11z", fill: { light: "#7FBA00", dark: "#7FBA00" } },
    { d: "M0 11h10v10H0z", fill: { light: "#00A4EF", dark: "#00A4EF" } },
    { d: "M11 11h10v10H11z", fill: { light: "#FFB900", dark: "#FFB900" } },
  ],
};

export function SpeechProviderIcon({
  provider,
}: {
  provider: CloudSpeechProvider | ReadAloudSettings["provider"];
}) {
  if (provider === "off") return <VolumeXIcon aria-hidden className="size-4 shrink-0" />;
  if (provider === "system") return <Volume2Icon aria-hidden className="size-4 shrink-0" />;
  if (provider === "local") return <CpuIcon aria-hidden className="size-4 shrink-0" />;
  if (provider === "openrouter")
    return <ProviderPackageIcon icon={openRouterIcon} aria-hidden className="size-4 shrink-0" />;
  if (provider === "elevenlabs")
    return <ProviderPackageIcon icon={elevenLabsIcon} aria-hidden className="size-4 shrink-0" />;
  if (provider === "xai")
    return <ProviderPackageIcon icon={xaiIcon} aria-hidden className="size-4 shrink-0" />;
  if (provider === "microsoft")
    return <ProviderPackageIcon icon={microsoftIcon} aria-hidden className="size-4 shrink-0" />;
  return (
    <ProviderInstanceIcon
      driverKind={ProviderDriverKind.make("codex")}
      displayName={CLOUD_SPEECH_LABELS.openai}
      iconClassName="size-4"
    />
  );
}
