// One request to deAPI, to see whether it's answering: prints the status and,
// if its firewall is blocking you, the reason it gives. Never prints your key.
//   npm run deapi:check
try {
  process.loadEnvFile(".env.local");
} catch {
  /* use the environment */
}
const key = process.env.DEAPI_API_KEY;
if (!key) {
  console.log("DEAPI_API_KEY isn't set in .env.local.");
  process.exit(1);
}
const base = process.env.DEAPI_BASE_URL ?? "https://api.deapi.ai/api/v2";
const res = await fetch(`${base}/models?limit=1`, { headers: { Authorization: `Bearer ${key}`, Accept: "application/json" } });
const text = await res.text();
const title = /<title>([^<]*)<\/title>/i.exec(text)?.[1]?.trim();
const code = /error code:?\s*(\d{3,4})|error (\d{4})/i.exec(text);
const ray = /ray id:?\s*(?:<[^>]*>)?\s*([0-9a-f]{16})/i.exec(text)?.[1];
if (res.ok) console.log(`OK (${res.status}): deAPI is answering.`);
else if (title || /<html/i.test(text)) {
  console.log(`Blocked by deAPI's firewall (${res.status})${title ? `: ${title}` : ""}${code ? `, error ${code[1] ?? code[2]}` : ""}${ray ? `, Ray ID ${ray}` : ""}.`);
  console.log("Error 1015 means rate-limited (wait an hour or so). 1020 or 1010 means blocked: contact deAPI support with the Ray ID.");
} else console.log(`deAPI answered ${res.status}: ${text.slice(0, 200)}`);
console.log(`Retry-After: ${res.headers.get("retry-after") ?? "none"}`);
