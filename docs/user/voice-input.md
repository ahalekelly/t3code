# Voice input

Dictate into the composer, citation comments, diff/file annotations, PR comments, and desktop browser annotations. Transcripts land in your draft for review—nothing is sent to an agent until you submit. A microphone marks messages you dictated, and the agent is told to expect misheard words.

## Send a recording

Turn on **Settings → Voice → Raw audio** on this device to record a message for a model that accepts audio. Press **Send** while recording to stop and send in one step. To review the recording first, press **Stop**. You can remove it or keep typing. When you send, your text and recording go together in one message. The recording skips transcription and transcript cleanup. Once sent, it stays in the thread for playback.

Dictation is the default. It still applies to other editors and models that don’t advertise audio support. You can also attach an existing `.wav` or `.m4a` file.

- With a ChatGPT sharing connection, Codex uses dictation even when **Raw audio** is on. With a Codex CLI connection, you can send recordings to models that support audio.
- [Antigravity](./providers-antigravity.md#skills-and-attachments) supports WAV and other audio formats up to 20 MiB per file.
- [ACP Registry and local ACP agents](./providers-acp.md) that advertise audio prompts receive up to 10 MiB of WAV audio per message. If FFmpeg is available on the host, T3 Code can convert AAC recordings in M4A files to WAV within that limit. Other files remain available by path.

## Choose where audio goes

These destinations apply to dictation. With **Raw audio**, the recording can upload to the thread’s environment as soon as it’s attached. The agent receives it when you send the message.

- **Web and desktop**: When T3 Code runs on the computer you are using (the desktop app, or a browser on `localhost`), the first microphone press picks that computer, downloads its speech model once, and keeps your audio there. Anywhere else, dictation waits until you choose a destination in **Settings → Voice → Transcribe with**, which is also where you change it:
  - **On this Mac (Apple Speech)** (macOS 26+ desktop): Transcribes locally on your Mac (silence filtering and filler removal unavailable; dictionary applies only with cleanup enabled).
  - **A connected environment**: Sends audio over your authenticated connection to transcribe locally on that host and discards the audio. Never silently fails over to another host.
  - **Cloud providers (OpenAI, Grok Voice Transcribe, OpenRouter, ElevenLabs)**: Configure an API key (or [secret reference](./secrets.md)) on an environment to forward recordings to that provider. For OpenRouter you can choose **Sign in with OpenRouter** instead of pasting a key. Dictation starts on the latest MAI-Transcribe model; each user can pick another from its live STT catalog in **Settings → Voice**, and T3 Code requests zero data retention.
- **Mobile (iOS and Android)**: Transcribes on-device by default (iOS 26+ or Android 12+ with compatible Google speech services; first use may download a speech model, then works offline). To transcribe on a paired environment or cloud provider instead, configure **Settings → Voice → Transcribe on**. Keep T3 Code open while dictating on Android. OpenAI's GPT Transcribe and Microsoft's latest MAI-Transcribe upload straight from the phone with a key from **Settings → Voice → Advanced → API keys** (OpenAI is the default once its key is stored). Keys stay in the device's secure storage. MAI services take Azure Speech keys from West US 2 resources; add a free F0 key, a paid S0 key, or both, and T3 Code uses F0 until its monthly quota runs out.

When a client sends an M4A recording for local transcription, the host needs FFmpeg on its PATH to decode it. Cloud dictation can forward M4A without FFmpeg.

## Where settings live

To hide the microphone and disable the shortcut, open **Settings → Voice**. On web and desktop, set **Transcribe with** to **Off** and turn off **Raw audio**. If you leave **Raw audio** on, you can still record for supported models. On mobile, turning off **Enable dictation** disables both modes. Read aloud stays available.

**Settings → Voice** shows what most people change: **Transcribe with**, the model in use (with a **Download** button if it isn't on disk yet), **Language**, **Your dictionary**, **Clean up transcripts**, and **Raw audio** (off by default). Everything else is under **Advanced**: Microphone, Recognition, Models, the project dictionary, and cleanup options. Settings search opens **Advanced** for you.

## Set up a local transcription model

The **Model** line downloads the selected model. To pick another, open **Advanced → Models**, filter by language, download a model, and select **Use model** (reuses matching files from Handy or the Hugging Face cache, or link an existing file via **Use existing**—Core ML/ONNX/MLX builds aren't supported).

- **Advanced → Recognition**: Configure GPU/CPU (**Auto** falls back to CPU once on GPU error), idle unload timeout, and **Streaming transcription** (transcribes while you record so the text is ready sooner; turn it off if your machine falls behind).
- **Unload now** in **Advanced → Recognition** (on mobile, **Settings → Voice → Advanced → Model memory**) frees the loaded model from memory while the engine is idle. The model stays downloaded and selected. Hovering over or focusing the microphone, or returning to a mobile composer, can load it again before you record. Choose **Immediately** to skip automatic preloading.

## Dictate and shortcuts

- You can keep typing, paste text, or mention files in the chat composer while you dictate. Cancelling dictation keeps your edits.
- Press the microphone button or `mod+shift+d` to start (`Esc` discards; max recording length: **5 minutes**). While you record, press the checkmark or the shortcut again to put the transcript in your draft without sending, or the **X** to discard the recording.
- Configure tap vs. hold behavior in **Settings → Voice → Advanced → Dictation shortcut** (**Auto**, **Hold**, or **Toggle**), or remap the chord in [Keybindings](./keybindings.md).
- Pressing **Send** (or Save/Comment/Submit) while recording finishes transcription and submits automatically.

## Dictate on mobile

- On iPhone, recordings continue with the phone locked; a call, Siri, or an alarm ends the recording and adds what was captured without sending.
- Failed transcriptions keep the recording so you can retry. Canceling discards it and keeps your draft. Dictation continues on other screens; use the floating controls to finish or cancel.
- If dictation fails or gets stuck, **Settings → Diagnostics → Copy voice input log** copies each step's timing and errors, without what you said.
- iPhone dictates in your first preferred language that Apple's speech model supports, else the app's language.

## Improve recognition and cleanup

- **Language & translation**: Pick a language or **Auto** (plus **Translate to English** where supported).
- **Personal & project dictionaries**: Add custom terms and common misspelling aliases in **Settings → Voice** (device-level) or scoped to a project/environment under **Advanced → Dictionary** (up to 100 combined entries; a project's dictionary adds to its environment's shared one and takes priority). The shared dictionary starts with Claude and GPT model names, which you can remove. The mobile app uses the shared and project dictionaries, which you edit on web or desktop.
- **Words from the thread**: Dictation also picks up product names, acronyms, and identifiers from the thread's recent messages, so they need no dictionary entry. They go to the service that transcribes your recording. Messages you dictated are skipped. Apple Speech, some OpenRouter models, and some local models can't use them.
- **Silence filtering & filler removal**: Skip silence (on by default) and strip hesitation words.
- **Transcript cleanup** (off by default): Sends the finished transcript and surrounding draft text (never audio) to your [text generation model](./text-generation.md) (or a dedicated **Cleanup model**) to fix punctuation, numbers, and spoken self-corrections (optionally using a custom **Correction cue** like "scratch that"). Press **Skip** during cleanup to insert raw text.

## Microphones and testing

- **Microphone priority**: Rank built-in, wired, Bluetooth, and CarPlay (iOS) devices—T3 Code uses the first connected device in the list. The list is in **Settings → Voice → Advanced**. On mobile, the phone's own microphone ranks above headsets by default, so headphones keep their full sound quality.
- **Test**: Use **Test microphone** (local 10-second loopback, no transcription) to verify input, and **Test model** to preview raw transcription without cleanup.
- Browser recording requires **HTTPS** or `localhost`—for plain-HTTP remote servers, use the desktop app.
