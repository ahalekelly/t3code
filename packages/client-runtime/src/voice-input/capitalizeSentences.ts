const ENDS_SENTENCE = /(?:(?<!\.)\.|[?!])["”’)\]]*$/;
const ABBREVIATION =
  /^["“(]*(?:(?:\p{L}\.){2,}|(?:mr|mrs|ms|dr|st|jr|sr|prof|vs|etc|inc|ltd|corp|co|dept|approx|ave|ft|lb|oz|min|hr)\.)["”’)\]]*$/iu;
// iPhone, claude.ai, me@example.com
const KEEPS_CASE = /\p{L}.*\p{Lu}|[@/]|\.\p{L}/u;

/** MAI-Transcribe often leaves the first word of a sentence lowercase. */
export function capitalizeSentences(transcript: string): string {
  // Words sit at even indexes, the whitespace between them at odd ones.
  const parts = transcript.split(/(\s+)/);
  for (let index = 2; index < parts.length; index += 2) {
    const previous = parts[index - 2]!;
    const word = parts[index]!;
    if (!/^\p{Ll}/u.test(word) || KEEPS_CASE.test(word)) continue;
    if (!ENDS_SENTENCE.test(previous) || ABBREVIATION.test(previous)) continue;
    parts[index] = word[0]!.toUpperCase() + word.slice(1);
  }
  return parts.join("");
}
