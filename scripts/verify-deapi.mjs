// Checks every external call Unmute depends on, end to end, before you build on it.
// Run with:  npm run verify
// Needs DEAPI_API_KEY (and optionally GEMINI_API_KEY) in .env.local.
//
// 1. Lists deAPI models and confirms the ones Unmute uses exist.
// 2. Generates a test clip with a preset voice (text → speech, on a preset-voice model).
// 3. Transcribes that clip back with word confidence (speech → text).
// 4. Clones a voice from that clip and speaks a new sentence (voice clone).
// 5. Speaks a very short phrase ("Yes.") in the cloned voice (min-length padding).
// 6. Designs a brand-new voice from a text description.
// 7. Asks Gemini to reconstruct a disfluent sentence.
// Raw responses are saved to ./fixtures so you can see the real shapes.

import { mkdir, writeFile } from "node:fs/promises";

const BASE = (process.env.DEAPI_BASE_URL || "https://api.deapi.ai/api/v2").replace(/\/$/, "");
const KEY = process.env.DEAPI_API_KEY;
const ASR = process.env.DEAPI_TRANSCRIBE_MODEL || "WhisperLargeV3Ct2";
const TTS = process.env.DEAPI_TTS_MODEL || "Qwen3_TTS_12Hz_1_7B_Base";
const GEMINI_MODELS = [
  process.env.GEMINI_MODEL || "gemini-3.8-flash",
  ...(process.env.GEMINI_FALLBACK_MODELS ?? "gemini-3.5-flash,gemini-3.1-flash-lite").split(","),
].map((m) => m.trim()).filter((m, i, a) => m && a.indexOf(m) === i);
// A clip long enough to clone from (the clone model wants 5–15 s of reference audio).
const TEST_TEXT = "Hello, this is a short test recording. I am checking that the voice service works from start to finish, one careful step at a time.";

const ok = (m) => console.log(`  \x1b[32m✓\x1b[0m ${m}`);
const bad = (m) => console.log(`  \x1b[31m✗\x1b[0m ${m}`);
const info = (m) => console.log(`    ${m}`);
const head = (m) => console.log(`\n\x1b[1m${m}\x1b[0m`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

await mkdir("fixtures", { recursive: true });
const save = (name, data) => writeFile(`fixtures/${name}`, typeof data === "string" ? data : JSON.stringify(data, null, 2));

let polls = 0;

async function call(path, init = {}) {
  const res = await fetch(`${BASE}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${KEY}`, Accept: "application/json", ...(init.headers || {}) },
  });
  const limit = res.headers.get("x-ratelimit-limit");
  const remaining = res.headers.get("x-ratelimit-remaining");
  const text = await res.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    body = text;
  }
  return { status: res.status, body, limit, remaining };
}

async function waitFor(id, label) {
  const t0 = Date.now();
  for (let i = 0; i < 200; i++) {
    await sleep(i < 3 ? 1000 : 2000);
    polls++;
    const r = await call(`/jobs/${id}`);
    const d = r.body?.data ?? r.body;
    const s = String(d?.status ?? "").toLowerCase();
    if (s === "done" || s === "completed") {
      info(`${label} finished in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
      return d;
    }
    if (s === "error" || s === "failed") throw new Error(`${label} failed: ${JSON.stringify(d)}`);
    if (r.status === 429) info("rate-limited while polling; waiting…");
  }
  throw new Error(`${label} timed out`);
}

let failures = 0;
const fail = (m) => {
  failures++;
  bad(m);
};

// ── 0. Keys ────────────────────────────────────────────────
head("Keys");
if (!KEY) {
  bad("DEAPI_API_KEY is missing from .env.local");
  process.exit(1);
}
ok("DEAPI_API_KEY found");
process.env.GEMINI_API_KEY ? ok("GEMINI_API_KEY found") : info("GEMINI_API_KEY not set — the Gemini check will be skipped");

// ── 1. Models ──────────────────────────────────────────────
head("1. deAPI models");
const models = [];
for (let page = 1; page <= 6; page++) {
  const r = await call(`/models?limit=50&page=${page}`);
  if (r.status !== 200) {
    fail(`GET /models returned ${r.status}: ${JSON.stringify(r.body).slice(0, 200)}`);
    break;
  }
  if (page === 1 && r.limit) info(`rate limit on this endpoint: ${r.remaining}/${r.limit} left`);
  const data = Array.isArray(r.body.data) ? r.body.data : [];
  models.push(...data);
  if (page >= (r.body.meta?.last_page ?? page) || !data.length) break;
}
await save("models.json", models);
info(`${models.length} models (saved to fixtures/models.json)`);

const asrModel = models.find((m) => m.slug === ASR);
const ttsModel = models.find((m) => m.slug === TTS);
asrModel ? ok(`transcription model ${ASR} exists`) : fail(`transcription model ${ASR} not found`);
ttsModel ? ok(`TTS model ${TTS} exists`) : fail(`TTS model ${TTS} not found`);
if (!asrModel || !ttsModel) {
  const types = (m) => (Array.isArray(m.inference_types) ? m.inference_types : Object.keys(m.inference_types ?? {}));
  info("Audio models available:");
  for (const m of models.filter((m) => types(m).some((t) => /audio|speech|trans/.test(t)))) info(`  ${m.slug}  [${types(m).join(", ")}]`);
}
const tsLevels = asrModel?.info?.limits?.timestamp_levels;
if (tsLevels) info(`${ASR} timestamp levels: ${JSON.stringify(tsLevels)}`);
const en = ttsModel?.languages?.find((l) => /^en/i.test(l.slug) || /english/i.test(l.name));
const lang = process.env.DEAPI_TTS_LANG || en?.slug || "English";
info(`TTS lang slug: "${lang}"${en ? ` (${en.name})` : " (guessed)"}`);
const cloneLimits = ttsModel?.info?.limits;
if (cloneLimits?.min_ref_audio_duration) info(`voice sample must be ${cloneLimits.min_ref_audio_duration}–${cloneLimits.max_ref_audio_duration} s`);

// The clone model has no preset voices, so the test clip comes from a model that does.
const presetModel =
  ["Qwen3_TTS_12Hz_1_7B_CustomVoice", "Kokoro", "Chatterbox"].map((s) => models.find((m) => m.slug === s)).find(Boolean) ??
  models.find((m) => m.info?.features?.supports_custom_voice);
const presetLang = presetModel?.languages?.find((l) => /^en/i.test(l.slug) || /english/i.test(l.name));
const presetVoice = presetLang?.voices?.find((v) => /ryan|eric|heart|default/i.test(v.slug))?.slug ?? presetLang?.voices?.[0]?.slug;
info(`test clip from: ${presetModel?.slug ?? "none found"} · voice ${presetVoice ?? "default"}`);

// ── 2. Preset-voice TTS (to get a test clip) ───────────────
head("2. Text → speech (preset voice, to make a test clip)");
let clip = null;
{
  const form = new FormData();
  form.append("model", presetModel?.slug ?? "Kokoro");
  form.append("text", TEST_TEXT);
  form.append("lang", presetLang?.slug ?? "en-us");
  form.append("format", "mp3");
  form.append("speed", "1");
  form.append("sample_rate", "24000");
  if (presetModel?.info?.features?.supports_custom_voice) form.append("mode", "custom_voice");
  if (presetVoice) form.append("voice", presetVoice);
  const r = await call("/audio/speech", { method: "POST", body: form });
  if (r.status >= 300) {
    fail(`POST /audio/speech (custom_voice) → ${r.status}: ${JSON.stringify(r.body).slice(0, 300)}`);
  } else {
    try {
      const job = await waitFor(r.body.data.request_id, "TTS");
      await save("speech-job.json", job);
      const audio = await fetch(job.result_url);
      clip = new Blob([await audio.arrayBuffer()], { type: "audio/mpeg" });
      await writeFile("fixtures/test-clip.mp3", Buffer.from(await clip.arrayBuffer()));
      ok(`got ${(clip.size / 1024).toFixed(0)} KB of audio (fixtures/test-clip.mp3)`);
    } catch (e) {
      fail(e.message);
    }
  }
}

// ── 3. Transcription with word confidence ──────────────────
head("3. Speech → text with word confidence");
if (clip) {
  const form = new FormData();
  form.append("model", ASR);
  form.append("source_file", clip, "test-clip.mp3");
  form.append("include_ts", "true");
  form.append("ts_level", tsLevels && !tsLevels.includes("word") ? "segment" : "word");
  form.append("lang", "en");
  form.append("return_result_in_response", "true");
  const r = await call("/audio/transcriptions", { method: "POST", body: form });
  if (r.status >= 300) {
    fail(`POST /audio/transcriptions → ${r.status}: ${JSON.stringify(r.body).slice(0, 300)}`);
  } else {
    try {
      const job = await waitFor(r.body.data.request_id, "Transcription");
      await save("transcription-job.json", job);
      let result = job.result;
      if ((result == null || result === "") && job.result_url) result = await (await fetch(job.result_url)).text();
      await save("transcription-result.json", typeof result === "string" ? result : JSON.stringify(result, null, 2));
      const parsed = typeof result === "string" ? (() => { try { return JSON.parse(result); } catch { return null; } })() : result;
      const words = parsed?.segments?.flatMap((s) => s.words ?? []) ?? [];
      const text = parsed?.text ?? (typeof result === "string" ? result : "");
      ok(`heard: "${String(text).trim().slice(0, 120)}"`);
      words.length && words.some((w) => typeof w.score === "number")
        ? ok(`${words.length} words with confidence scores (e.g. "${words[0].word}" = ${words[0].score})`)
        : fail("no per-word confidence in the result — check fixtures/transcription-result.json");
    } catch (e) {
      fail(e.message);
    }
  }
} else info("skipped (no test clip)");

// ── 4. Voice clone ─────────────────────────────────────────
head("4. Voice clone (speak a new sentence in the test clip's voice)");
if (clip) {
  const form = new FormData();
  form.append("model", TTS);
  form.append("mode", "voice_clone");
  form.append("text", "If you can hear this in the same voice, voice cloning works.");
  form.append("lang", lang);
  form.append("format", "mp3");
  form.append("speed", "1");
  form.append("sample_rate", "24000");
  form.append("ref_audio", clip, "voice.mp3");
  form.append("ref_text", TEST_TEXT);
  const t0 = Date.now();
  const r = await call("/audio/speech", { method: "POST", body: form });
  if (r.status >= 300) {
    fail(`POST /audio/speech (voice_clone) → ${r.status}: ${JSON.stringify(r.body).slice(0, 300)}`);
  } else {
    try {
      const job = await waitFor(r.body.data.request_id, "Voice clone");
      const audio = await fetch(job.result_url);
      await writeFile("fixtures/cloned.mp3", Buffer.from(await audio.arrayBuffer()));
      ok(`cloned speech saved to fixtures/cloned.mp3 — listen to it (${((Date.now() - t0) / 1000).toFixed(1)}s end to end)`);
      if (job.price) info(`cost: ${JSON.stringify(job.price)}`);
    } catch (e) {
      fail(e.message);
    }
  }
} else info("skipped (no test clip)");

// ── 5. Short phrase ────────────────────────────────────────
head('5. Short phrase ("Yes.") in the cloned voice');
const minText = ttsModel?.info?.limits?.min_text ?? 10;
let shortText = "Yes.";
while (shortText.length < minText) shortText += " ...";
info(`model minimum is ${minText} characters; sending "${shortText}" (same padding the app uses)`);
if (clip) {
  const form = new FormData();
  form.append("model", TTS);
  form.append("mode", "voice_clone");
  form.append("text", shortText);
  form.append("lang", lang);
  form.append("format", "mp3");
  form.append("speed", "1");
  form.append("sample_rate", "24000");
  form.append("ref_audio", clip, "voice.mp3");
  form.append("ref_text", TEST_TEXT);
  const r = await call("/audio/speech", { method: "POST", body: form });
  if (r.status >= 300) fail(`short phrase → ${r.status}: ${JSON.stringify(r.body).slice(0, 300)}`);
  else {
    try {
      const job = await waitFor(r.body.data.request_id, "Short phrase");
      await writeFile("fixtures/short-yes.mp3", Buffer.from(await (await fetch(job.result_url)).arrayBuffer()));
      ok('saved fixtures/short-yes.mp3 — listen: it should just say "Yes" (no "dot dot dot")');
    } catch (e) {
      fail(e.message);
    }
  }
} else info("skipped (no test clip)");

// ── 6. Voice design ────────────────────────────────────────
head("6. Design a new voice from a description");
{
  const DESIGN = process.env.DEAPI_DESIGN_MODEL || "Qwen3_TTS_12Hz_1_7B_VoiceDesign";
  const designModel = models.find((m) => m.slug === DESIGN);
  if (!designModel) fail(`voice design model ${DESIGN} not found`);
  else {
    const dl = designModel.languages?.find((l) => /^en/i.test(l.slug) || /english/i.test(l.name));
    const form = new FormData();
    form.append("model", DESIGN);
    form.append("mode", "voice_design");
    form.append("instruct", "A warm, calm, lower-pitched voice of a man in his fifties");
    form.append("text", "When the sunlight strikes raindrops in the air, they act as a prism and form a rainbow.");
    form.append("lang", dl?.slug ?? "English");
    form.append("format", "mp3");
    form.append("speed", "1");
    form.append("sample_rate", "24000");
    const r = await call("/audio/speech", { method: "POST", body: form });
    if (r.status >= 300) fail(`voice design → ${r.status}: ${JSON.stringify(r.body).slice(0, 300)}`);
    else {
      try {
        const job = await waitFor(r.body.data.request_id, "Voice design");
        await writeFile("fixtures/designed.mp3", Buffer.from(await (await fetch(job.result_url)).arrayBuffer()));
        ok("saved fixtures/designed.mp3 — listen: a warm, lower-pitched man's voice");
      } catch (e) {
        fail(e.message);
      }
    }
  }
}

// ── 7. Gemini ──────────────────────────────────────────────
head("7. Gemini reconstruction (primary, then fallbacks)");
if (process.env.GEMINI_API_KEY) {
  let working = 0;
  for (const model of GEMINI_MODELS) {
    const t0 = Date.now();
    try {
      const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": process.env.GEMINI_API_KEY },
        body: JSON.stringify({
          contents: [{ parts: [{ text: 'A speech recognizer heard a person with dysarthria say: "I I wan to mo the meeting to thurs day". Reply with JSON only: {"candidates":[{"text":"..."}]} giving 3 guesses at what they meant.' }] }],
          generationConfig: { responseMimeType: "application/json", thinkingConfig: { thinkingLevel: "low" } },
        }),
        signal: AbortSignal.timeout(20000),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg = body?.error?.message ?? JSON.stringify(body).slice(0, 160);
        (res.status === 503 || res.status === 429 ? info : bad)(`${model} → ${res.status}: ${msg}`);
        continue;
      }
      const text = body.candidates?.[0]?.content?.parts?.map((p) => p.text).join("") ?? "";
      ok(`${model} replied in ${((Date.now() - t0) / 1000).toFixed(1)}s: ${text.replace(/\s+/g, " ").slice(0, 140)}`);
      working++;
    } catch (e) {
      info(`${model} → ${e.message}`);
    }
  }
  if (!working) fail("no Gemini model answered — the app will fall back to basic cleanup until one does");
  else info(`${working}/${GEMINI_MODELS.length} models answered; the app tries them in this order`);
} else info("skipped (no GEMINI_API_KEY)");

// ── 8. Video message (optional: pass a photo) ──────────────
// npm run verify -- --video path/to/your-face.jpg
{
  const at = process.argv.indexOf("--video");
  const photoPath = at > -1 ? process.argv[at + 1] : null;
  head("8. Video message (lip-synced video from a photo)");
  if (!photoPath) info('skipped — run "npm run verify -- --video path/to/photo.jpg" to test it (costs more than the other checks)');
  else {
    const { readFile } = await import("node:fs/promises");
    const VIDEO = process.env.DEAPI_VIDEO_MODEL || "Ltx2_5_22B_Dist_INT8";
    const vm = models.find((m) => m.slug === VIDEO);
    if (!vm) fail(`video model ${VIDEO} not found`);
    let audioBytes = null;
    try {
      audioBytes = await readFile("fixtures/cloned.mp3");
    } catch {
      fail("fixtures/cloned.mp3 is missing — check 4 has to pass first");
    }
    if (vm && audioBytes) {
      const ext = photoPath.toLowerCase().split(".").pop();
      const type = ext === "png" ? "image/png" : ext === "webp" ? "image/webp" : "image/jpeg";
      const form = new FormData();
      form.append("model", VIDEO);
      form.append("prompt", "A close-up of the person in the photo speaking directly to the camera, lips moving in sync with the speech.");
      form.append("width", "576");
      form.append("height", "1024");
      form.append("frames", "121");
      form.append("fps", String(vm.info?.defaults?.fps ?? 24));
      form.append("seed", "42");
      form.append("audio", new Blob([audioBytes], { type: "audio/mpeg" }), "speech.mp3");
      form.append("first_frame_image", new Blob([await readFile(photoPath)], { type }), `face.${ext}`);
      const t0 = Date.now();
      const r = await call("/videos/audio-syncs", { method: "POST", body: form });
      if (r.status >= 300) fail(`POST /videos/audio-syncs → ${r.status}: ${JSON.stringify(r.body).slice(0, 300)}`);
      else {
        try {
          const job = await waitFor(r.body.data.request_id, "Video");
          await writeFile("fixtures/video.mp4", Buffer.from(await (await fetch(job.result_url)).arrayBuffer()));
          ok(`saved fixtures/video.mp4 in ${((Date.now() - t0) / 1000).toFixed(0)}s — watch it: your photo saying the cloned sentence`);
          if (job.price) info(`cost: ${JSON.stringify(job.price)}`);
        } catch (e) {
          fail(e.message);
        }
      }
    }
  }
}

head(failures ? `${failures} check(s) failed` : "All checks passed");
info(`jobs endpoint polled ${polls} times (counts toward your daily limit on the free tier)`);
process.exit(failures ? 1 : 0);
