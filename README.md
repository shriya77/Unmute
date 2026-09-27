# Unmute

Be heard clearly, in your own voice.

Unmute is a web app for people whose speech is hard for others (and for machines) to understand: dysarthria from Parkinson's, ALS, stroke, MS or cerebral palsy, stutters, and aphasia. You say something however it comes out. Unmute works out what you meant, shows you its best guess to confirm or fix, then speaks it clearly in a cloned copy of your own voice.

Built for LovHack Season 3.

## Run it

```bash
npm install
cp .env.example .env.local   # add keys (optional, see below)
npm run dev                  # http://localhost:3000
```

With no keys, the app runs in **demo mode**: canned transcripts, canned reconstructions, and your browser's built-in voice. Every screen works, so you can develop the UI without spending API quota.

| Key | Where | What it enables |
| --- | --- | --- |
| `DEAPI_API_KEY` | [deapi.ai](https://deapi.ai) → Dashboard → Settings → API Keys | Real transcription and voice cloning |
| `GEMINI_API_KEY` | [aistudio.google.com/apikey](https://aistudio.google.com/apikey) | Real sentence reconstruction (free tier is fine) |

Once you have a deAPI key, run this before anything else:

```bash
npm run verify
```

It checks every external call end to end with no input files (it makes its own test clip), and saves the raw API responses to `fixtures/` so you can see their real shapes. Listen to `fixtures/cloned.mp3` to hear voice cloning work.

## How it works

```
record ──► clean up audio ──► deAPI Whisper ──► Gemini ──► YOU CONFIRM ──► deAPI voice clone ──► play
          (browser, WAV)     (word confidence)  (3 guesses)  (or fix it)     (your voice)
```

1. **Voice sample.** Three ways in: read the Rainbow Passage (the standard text speech therapists use), upload an older recording (like a voicemail from before someone's speech changed), or **design a new voice from a description** with deAPI's `Qwen3_TTS_12Hz_1_7B_VoiceDesign`, for people who never had a recording to clone. The app keeps the clearest 12 seconds (the clone model accepts 5–15). A designed voice is saved as a sample and cloned from then on, so it sounds identical every time.
2. **Hearing.** Audio is trimmed and normalized in the browser, then sent to deAPI's `WhisperLargeV3Ct2`, which returns a confidence score for every word.
3. **Understanding.** Gemini gets the transcript with low-confidence words marked, the conversation topic, the last few things said, the person's **own words** (names, medications, places that recognizers mangle), and their correction history. It returns three candidate sentences and flags which words it guessed.
4. **The gate.** Nothing is ever spoken without the person's approval. Guessed words are underlined; tapping one opens the editor with that word selected.
5. **Speaking.** deAPI's `Qwen3_TTS_12Hz_1_7B_Base` in `voice_clone` mode speaks the approved sentence in the person's voice. The most likely sentence is synthesized in the background while they're still reading it, so "Say it" usually plays instantly. Audio for sentences they've said before is kept on the device and never regenerated.
6. **Learning.** Every confirmed sentence is saved with what the recognizer heard. Recognizers mishear the same person in consistent ways, so that history is used twice: as evidence for Gemini in step 3, and for instant recall below.

**Instant recall** (`lib/recall.ts`). Before asking Gemini anything, the new transcript is compared against every sentence the person has confirmed before, and against every way the recognizer has heard it. Matching is phonetic and runs in the browser in a few milliseconds: fillers, stutters and repeats are stripped, words are reduced to a consonant skeleton with word breaks removed (recognizers split words unpredictably: "I need" comes back as "and eat"), and voiced/unvoiced pairs like b/p and d/t are merged, since blurred voicing is one of the most common features of dysarthric speech. A confident match is shown straight away with a "Remembered" label, skipping the language model, and its audio is already stored on the device, so it plays with no generation wait. Short utterances need a closer match. Closer-but-not-certain matches are passed to Gemini as hints and always offered as an alternative. Nothing is ever spoken without confirmation.

**Teach a sentence.** Type an important sentence once ("I need my inhaler"), then say it two or three times the way it usually comes out. Each take's transcript is stored, and the sentence is made in the person's voice right away, so it's recognized and played instantly from then on. The same panel lists everything Unmute recognizes, with a way to forget any of it.

**Conversation mode.** Switch from "Just me" to "Conversation" and Unmute listens to the other person too. Tap **Listen** (or press L) and their words appear as live captions, using the browser's own speech recognition (Chrome, Edge, Safari), which handles typical speech well, streams word by word and costs nothing; it stops by itself when they pause. Browsers without it record their turn and transcribe it with deAPI instead. Two things then happen:

- **One-tap replies.** Three likely answers appear as big buttons (or keys 1–3). Simple questions get instant ones worked out from the question itself ("chicken or fish?" → Chicken / Fish; yes-or-no questions → Yes / No / I'm not sure), replaced a moment later by Gemini's suggestions for the conversation so far. The likeliest reply is made in the person's voice in the background, so tapping it plays straight away. For bad-fatigue days, a whole conversation can be held without speaking.
- **Context for decoding.** When the person does speak, what the other person just said goes to Gemini with the transcript. A garbled one-word answer right after "chicken or fish?" becomes easy to decode. The confirm screen shows what they're replying to.

After the person's sentence plays, Unmute listens for the reply automatically (can be switched off). The conversation lives only in memory and is gone when the page closes. Turn-taking is explicit (Listen vs. My turn), so there's no need to tell voices apart after the fact.

**First-run tour.** The first time someone reaches the main screen, a short spotlight tour walks through it one feature at a time (talking, context and personal words, teaching sentences, conversation mode, quick phrases, history and video, the voice menu). It can be skipped at any point, works with the keyboard (→, ←, Esc) and screen readers, pauses the app's own shortcuts while open, and can be replayed from the voice menu.

**Quick phrases.** One-tap phrases ("I need help", "I have a speech disability, please be patient", "Yes", "No") are made once in the person's voice in the background and stored on the device, so they play the instant they're tapped. They're editable, and urgent ones are highlighted. The voice models need at least 10 characters, so very short phrases get a trailing pause added on the server.

**Video messages.** Any sentence in the session history can become a short video of the person saying it: their photo is the first frame and the sentence, in their cloned voice, drives the lip-sync (deAPI's `Ltx2_5_22B_Dist_INT8`, `/videos/audio-syncs`). Generation takes a minute or two, so it's pitched as messages to send to family, not live calls. The browser polls for progress, so no request is held open, and the finished video streams through the app so it can be downloaded or shared. The photo stays on the device, a consent checkbox confirms it's the person's own face, and every video is labeled as made with AI. The model accepts up to 10 seconds of audio, so longer sentences are refused before anything is uploaded.

**Clarity log** (`/log`). Every sentence spoken aloud and confirmed is logged with the recognizer's average confidence and whether the first guess was right. The log charts this by day or week, and can be printed or saved as a PDF, downloaded as a CSV, or copied as a plain-text summary to share with a speech therapist. It is framed strictly as a log of recognizer confidence, not a clinical measure, and says so on the page and in every export.

### Safety

The things that could be passed off as a real person are checked before anything is generated, and nothing is made if a check fails or can't run:

- **Video messages.** Three checks run on the server: the sentence; what the audio actually says (transcribed again, so a harmless sentence can't be paired with different audio); and the photo. Gemini reviews them against a written policy. Blocked: threats, harassment, slurs, sexual content, encouraging violence or self-harm, and anything built to deceive, such as asking for money, gift cards, codes or account details, posing as a bank, the police or someone else, fake emergencies, or political statements. Photos must be a real photo of one adult's face: no children, nudity, violence, groups, drawings, or screenshots of TV or IDs. Classic voice-scam wording ("gift cards", "wire the money", "verification code") is blocked instantly, with no model involved. The photo is also checked when it's first chosen, and the person confirms it's their own face and that they're an adult. Every video is labeled as made with AI.
- **Designed voices.** Descriptions that ask to imitate a real, named person, or that are sexual or hateful, are refused.
- **Cloning from a file.** The person must confirm an uploaded recording is their own voice before it's used.

**Deliberately not filtered: what the person says in their own voice.** Unmute is how they talk. Filtering it would mean deciding what a disabled person is allowed to say, and communication-aid practice is clear that the user's words are theirs, including swearing, anger, and hard medical or emotional topics. Rate limits and the same-origin check still apply to every route.

Limits: automated checks aren't perfect; the AI label is shown in the app and on sharing, but isn't burned into the video file itself.

### Privacy

The voice sample, face photo, correction history, learned sentences and their audio, personal words, quick phrases and their audio, the clarity log, and the session log live only in the browser (IndexedDB). The server stores nothing. Audio goes to deAPI and text goes to Gemini only to process each request.

## Developing without spending deAPI quota

deAPI's free tier allows only a few transcriptions a day. For development, transcription can run on Whisper large-v3 on your own computer, the same model deAPI serves:

```bash
pip install faster-whisper
python scripts/whisper_server.py     # first run downloads the model (~3 GB); keep it running
```

Then add `UNMUTE_LOCAL_WHISPER=1` to `.env.local` and restart `npm run dev`. A "Dev · local Whisper" pill in the footer shows it's on. Voice cloning, quick-phrase audio and video still use deAPI. Remove the line before the demo so everything goes through deAPI. `npm run deapi:check` shows whether deAPI is answering.

## Benchmark on real dysarthric speech

`npm run bench` measures the pipeline on the [TORGO database](https://www.cs.toronto.edu/~complingweb/data/TORGO/torgo.html) (University of Toronto), using the app's own code: the same deAPI transcription, Gemini prompt and recall matcher.

```bash
npm run bench:fetch          # once: streams TORGO and keeps only mic audio + prompts (bench/torgo)
npm run bench -- --dry-run   # the plan and how many API calls it will make
npm run bench                # run it; writes bench/results/latest.md
```

For each speaker with dysarthria it finds sentences they recorded at least twice. The first recording becomes their history (what the recognizer heard, paired with what they meant, plus a few other sentences as distractors). The second is scored three ways: Whisper alone, Unmute the first time (no history), and Unmute when the sentence has been said once before. Transcripts and model replies are cached in `bench/cache`, so re-runs are free. Options: `--per-speaker`, `--distractors`, `--speakers F03,M05`, `--min-words`, `--rpm`, and `--local` to transcribe with local Whisper (see above) instead of deAPI; the report says which was used, and the two are cached separately. On deAPI's free tier, keep it small and slow (`npm run bench -- --speakers F01,F03,M02,M05 --per-speaker 4 --distractors 3`; the default pace is one transcription a minute); if the daily limit runs out, the run stops, reports what it finished, and the same command resumes later from the cache.

TORGO is free for academic, non-profit use; cite Rudzicz, Namasivayam & Wolff (2012), *Language Resources and Evaluation* 46(4), when publishing results. The audio stays on your machine and isn't committed.

## Project layout

```
app/
  page.tsx               app shell: first-run voice setup, or the main screen
  api/transcribe         audio → transcript (deAPI)
  api/reconstruct        transcript → 3 candidate sentences (Gemini)
  api/replies            what the other person said → 3 quick replies (Gemini)
  api/speak              sentence → audio in the cloned voice (deAPI)
  api/design-voice       description → a new voice sample (deAPI)
  api/video              photo + spoken audio → safety checks → lip-synced video job (deAPI)
  api/check-photo        safety check for a photo before it's saved
  api/video/[id]         progress of a video job; /file streams the finished video
  api/status             which services are in demo mode
components/
  Studio.tsx             main loop: idle → recording → working → confirm → speaking
  Enroll.tsx             voice setup
  Header.tsx             on-air lamp, voice and learning menu
  ContextBar.tsx         conversation topic and personal words
  Conversation.tsx       conversation mode: thread, quick replies, live captions view
  QuickPhrases.tsx       one-tap phrases, pre-made in the person's voice
  TeachPhrase.tsx        teach a sentence by saying it a few times; list and forget learned ones
  Tour.tsx               first-run spotlight tour of the main screen
  VideoMessage.tsx       photo, consent, progress, playback, share/download
  ClarityLog.tsx         the clarity log page: stats, chart, table, sharing
  ClarityChart.tsx       single-series SVG line chart with hover and keyboard detail
  app/log/               the /log route
  MicButton, LiveBars, WaveThumb, Sentence, Heard
lib/
  server/deapi.ts        deAPI client: submit, poll with backoff, rate-limit handling
  server/gemini.ts       prompt and response parsing
  server/mock.ts         demo-mode data and the no-model fallback
  server/ratelimit.ts    per-visitor and daily limits, same-origin check
  server/safety.ts       safety checks for video messages and designed voices
  client/audio.ts        recording, decoding, trimming, WAV encoding, playback
  client/store.ts        IndexedDB storage
  recall.ts              instant recall: phonetic matching against sentences said before
  replies.ts             instant replies from the question itself (options, yes/no)
  client/captions.ts     live captions of the other person (browser speech recognition)
  transcript.ts          normalizes every deAPI transcript shape
  clarity.ts             clarity log bucketing, summaries, CSV and text export
scripts/verify-deapi.mjs end-to-end API check
scripts/torgo-fetch.ts   downloads TORGO audio and prompts for the benchmark
scripts/benchmark.ts     Whisper alone vs Unmute vs Unmute with history, on TORGO
scripts/whisper_server.py local Whisper large-v3 for development (UNMUTE_LOCAL_WHISPER=1)
scripts/deapi-check.mjs  is deAPI answering? (npm run deapi:check)
```

## Keyboard

| Key | Action |
| --- | --- |
| Space | Start / stop talking |
| Enter | Say the top guess |
| 2, 3 | Say an alternative |
| E | Edit |
| R | Record again |
| T | Type instead |
| L | Listen to them (conversation mode) |
| 1, 2, 3 | Say a quick reply (conversation mode) |
| Esc | Cancel |

## Rate limits

The three API routes that spend quota are protected (`lib/server/ratelimit.ts`):

| Route | Per visitor / min | Per visitor / day | All visitors / day |
| --- | --- | --- | --- |
| `/api/transcribe` | 12 | 150 | 1,500 |
| `/api/reconstruct` | 15 | 200 | 2,000 |
| `/api/replies` | 15 | 200 | 2,000 |
| `/api/speak` | 20 | 250 | 2,500 |
| `/api/design-voice` | 5 | 30 | 300 |
| `/api/video` | 2 | 12 | 150 |
| `/api/check-photo` | 6 | 40 | 400 |
| `/api/video/[id]` (progress, file) | 40 | 2,000 | 40,000 |

In production, requests must come from the app's own pages (matching `Origin`), so other sites and bare scripts are refused. Counters are kept in memory by default, which is approximate on Vercel because instances aren't shared. Add Upstash Redis (Vercel → Marketplace, free tier) and the same counters become exact across instances with no code change. If Redis is unreachable, limiting falls back to memory rather than failing. Set `UNMUTE_RATE_LIMIT=off` to disable.

## Notes

- deAPI's free tier allows only a few requests per minute across your whole key, which is why per-visitor limits matter: one heavy user can't starve everyone else. Polling uses backoff to save quota. On a 429 the app waits and retries once, then tells the user how long to wait.
- If Gemini is overloaded, the app retries, then falls back to `gemini-3.5-flash` and `gemini-3.1-flash-lite`. If all are down, it shows a basic cleanup of the transcript instead of an error.
- Recognition accuracy on strongly disordered speech is the core limitation. The confirm step exists because of it.
