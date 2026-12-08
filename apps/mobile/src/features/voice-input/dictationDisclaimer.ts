const DICTATION_DISCLAIMER = "\n\n(voice transcription, may contain errors)";

export function withDictationDisclaimer(text: string): string {
  return text.split(DICTATION_DISCLAIMER).join("") + DICTATION_DISCLAIMER;
}
