// Instant quick replies, worked out from the question itself with no model:
// "chicken or fish?" → the two options; "do you want water?" → yes / no / not sure.
// Shown the moment the other person stops talking, then replaced by the
// language model's suggestions when they arrive. Pure functions, easy to test.

const YES_NO = /^(do|does|did|are|is|was|were|can|could|would|will|shall|should|have|has|had|may|might|must|am)\b/i;
const OPENERS = /^(so|and|but|well|okay|ok|now|um|uh|hey|alright|right)[,\s]+/i;

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const clean = (s: string) =>
  s
    .replace(/[^\p{L}\p{N}', -]/gu, " ")
    .replace(/\s+or not\s*$/i, "") // "are you okay or not" is a yes/no question
    .replace(/\s+/g, " ")
    .trim();

/** The last sentence or clause, which is usually the actual question. */
function lastClause(text: string): string {
  const parts = text
    .split(/(?<=[.!?])\s+/)
    .map((p) => p.trim())
    .filter(Boolean);
  const q = [...parts].reverse().find((p) => p.endsWith("?"));
  return (q ?? parts[parts.length - 1] ?? "").replace(OPENERS, "");
}

/** Options offered with "or": "chicken or fish", "tea, coffee, or water". */
export function offeredChoices(text: string): string[] {
  const clause = clean(lastClause(text)).toLowerCase();
  if (!/\bor\b/.test(clause)) return [];
  // Keep only the part after the verb phrase: "do you want chicken or fish" → "chicken or fish".
  const tail = clause.replace(/^.*?\b(want|like|prefer|have|need|take|pick|choose|go with|get|be|is it|it)\b\s+/, "");
  let opts = tail
    .split(/\s*,\s*(?:or\s+)?|\s+or\s+/)
    .map((o) => o.replace(/^(a|an|the|some)\s+/, "").replace(/\s+(then|today|please)$/, "").trim())
    .filter(Boolean);
  if (opts.length < 2 || opts.length > 4) return [];
  // The first option often drags the question along ("rather go now" or "later"):
  // keep only as many words as the other options have.
  const k = Math.max(...opts.slice(1).map((o) => o.split(" ").length), 1);
  opts[0] = opts[0].split(" ").slice(-k).join(" ");
  opts = opts.filter((o) => o.split(" ").length <= 4);
  if (opts.length < 2) return [];
  return opts.map((o) => `${cap(o)}.`);
}

export function isYesNo(text: string): boolean {
  const clause = clean(lastClause(text)).replace(/^(and|so|but)\s+/i, "");
  return YES_NO.test(clause) && !/\bor\b/i.test(clause);
}

/** Up to 3 replies we can offer straight away, or [] if the question gives nothing to go on. */
export function instantReplies(text: string): string[] {
  const choices = offeredChoices(text);
  if (choices.length) return [...choices, "Neither, thanks."].slice(0, 3);
  if (isYesNo(text)) return ["Yes.", "No.", "I'm not sure."];
  return [];
}
