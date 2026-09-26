export interface Piece {
  text: string;
  unsure: boolean;
  start: number;
  end: number;
}

/** Split `text` into plain and uncertain pieces (first match of each phrase, no overlaps). */
export function splitUncertain(text: string, uncertain: string[]): Piece[] {
  const lower = text.toLowerCase();
  const ranges: [number, number][] = [];
  for (const phrase of [...uncertain].sort((a, b) => b.length - a.length)) {
    const p = phrase.trim().toLowerCase();
    if (!p) continue;
    let from = 0;
    while (from <= lower.length) {
      const idx = lower.indexOf(p, from);
      if (idx === -1) break;
      const end = idx + p.length;
      if (!ranges.some(([s, e]) => idx < e && end > s)) {
        ranges.push([idx, end]);
        break;
      }
      from = idx + 1;
    }
  }
  ranges.sort((a, b) => a[0] - b[0]);

  const pieces: Piece[] = [];
  let cursor = 0;
  for (const [s, e] of ranges) {
    if (s > cursor) pieces.push({ text: text.slice(cursor, s), unsure: false, start: cursor, end: s });
    pieces.push({ text: text.slice(s, e), unsure: true, start: s, end: e });
    cursor = e;
  }
  if (cursor < text.length) pieces.push({ text: text.slice(cursor), unsure: false, start: cursor, end: text.length });
  return pieces;
}
