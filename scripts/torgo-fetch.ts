// Downloads the audio and prompts from the TORGO database of dysarthric speech
// (University of Toronto) into bench/torgo/, for `npm run bench`.
//
//   npm run bench:fetch            # females and males with dysarthria (F, M)
//   npm run bench:fetch -- F       # just one set
//
// The archives are large (TORGO is 18 GB unpacked, mostly articulograph data),
// so they're streamed straight through bzip2 and only the microphone audio and
// the prompt text are written to disk. Nothing else is kept.
//
// TORGO is free for academic, non-profit use. If you publish results, cite:
//   Rudzicz, F., Namasivayam, A.K., Wolff, T. (2012) The TORGO database of
//   acoustic and articulatory speech from speakers with dysarthria.
//   Language Resources and Evaluation, 46(4):523–541.

import { spawn } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";

const BASE = process.env.TORGO_BASE_URL ?? "https://www.cs.toronto.edu/~complingweb/data/TORGO";
const OUT = join(process.cwd(), "bench", "torgo");
const SETS = process.argv.slice(2).filter((a) => /^(F|M|FC|MC)$/.test(a));
const WANTED = /(?:^|\/)([FM]C?\d\d)\/(Session[^/]+)\/(wav_headMic|wav_arrayMic|prompts)\/([^/]+\.(?:wav|txt))$/i;

const mb = (n: number) => `${(n / 1_048_576).toFixed(0)} MB`;

/** Minimal streaming tar reader: calls `onFile` for regular files, skipping everything it doesn't want. */
class TarReader {
  private buf: Buffer = Buffer.alloc(0);
  private file: { name: string; left: number; pad: number; out: ReturnType<typeof createWriteStream> | null } | null = null;
  private longName: string | null = null;
  private skip = 0;
  kept = 0;
  seen = 0;

  constructor(private want: (name: string) => string | null) {}

  push(chunk: Buffer): void {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    for (;;) {
      if (this.skip > 0) {
        const n = Math.min(this.skip, this.buf.length);
        this.buf = this.buf.subarray(n);
        this.skip -= n;
        if (this.skip > 0) return;
      }
      if (this.file) {
        const n = Math.min(this.file.left, this.buf.length);
        if (n > 0) this.file.out?.write(this.buf.subarray(0, n));
        this.buf = this.buf.subarray(n);
        this.file.left -= n;
        if (this.file.left > 0) return;
        this.file.out?.end();
        this.skip = this.file.pad;
        this.file = null;
        continue;
      }
      if (this.buf.length < 512) return;
      const h = this.buf.subarray(0, 512);
      this.buf = this.buf.subarray(512);
      if (h.every((b) => b === 0)) continue; // end-of-archive padding

      const str = (a: number, b: number) => h.subarray(a, b).toString("utf8").replace(/\0.*$/s, "");
      const size = parseInt(str(124, 136).trim() || "0", 8);
      const type = String.fromCharCode(h[156] || 48);
      const prefix = h.subarray(257, 262).toString() === "ustar" ? str(345, 500) : "";
      const pad = (512 - (size % 512)) % 512;
      let name = this.longName ?? (prefix ? `${prefix}/${str(0, 100)}` : str(0, 100));

      if (type === "L" || type === "x") {
        // A long name (GNU) or extended header (pax) for the next entry: read it whole.
        if (this.buf.length < size + pad) {
          this.buf = Buffer.concat([h, this.buf]); // wait for more data
          return;
        }
        const body = this.buf.subarray(0, size).toString("utf8");
        this.buf = this.buf.subarray(size + pad);
        if (type === "L") this.longName = body.replace(/\0.*$/s, "");
        else this.longName = /\d+ path=([^\n]+)\n/.exec(body)?.[1] ?? null;
        continue;
      }
      this.longName = null;
      if (type !== "0" && type !== "\0") {
        this.skip = size + pad; // directories, links, global headers
        continue;
      }
      this.seen++;
      name = name.replace(/^\.\//, "");
      const dest = this.want(name);
      if (dest) {
        mkdirSync(dirname(dest), { recursive: true });
        this.kept++;
      }
      this.file = { name, left: size, pad, out: dest ? createWriteStream(dest) : null };
    }
  }
}

async function fetchSet(set: string): Promise<void> {
  const marker = join(OUT, `.${set}.done`);
  if (existsSync(marker)) {
    console.log(`${set}: already downloaded (delete ${marker} to fetch again)`);
    return;
  }
  const url = `${BASE}/${set}.tar.bz2`;
  console.log(`${set}: streaming ${url}`);
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error(`${url} → HTTP ${res.status}`);
  const total = Number(res.headers.get("content-length")) || 0;

  const bz = spawn("bzip2", ["-dc"], { stdio: ["pipe", "pipe", "inherit"] });
  const tar = new TarReader((name) => {
    const m = WANTED.exec(name);
    return m ? join(OUT, m[1], m[2], m[3], m[4]) : null;
  });

  let got = 0;
  const started = Date.now();
  const tick = setInterval(() => {
    const pct = total ? ` of ${mb(total)} (${Math.round((got / total) * 100)}%)` : "";
    const rate = got / 1_048_576 / Math.max(1, (Date.now() - started) / 1000);
    console.log(`  ${mb(got)}${pct} · ${rate.toFixed(1)} MB/s · kept ${tar.kept} files`);
  }, 5000);

  const done = new Promise<void>((resolve, reject) => {
    bz.stdout.on("data", (c: Buffer) => tar.push(c));
    bz.stdout.on("end", () => resolve());
    bz.on("error", reject);
    bz.on("exit", (code) => (code ? reject(new Error(`bzip2 exited with ${code}`)) : undefined));
  });

  const src = Readable.fromWeb(res.body as import("node:stream/web").ReadableStream);
  src.on("data", (c: Buffer) => (got += c.length));
  src.pipe(bz.stdin);
  try {
    await done;
  } finally {
    clearInterval(tick);
  }
  writeFileSync(marker, new Date().toISOString());
  console.log(`${set}: done. Kept ${tar.kept} of ${tar.seen} files.`);
}

async function main(): Promise<void> {
  mkdirSync(OUT, { recursive: true });
  const sets = SETS.length ? SETS : ["F", "M"];
  console.log(`Fetching TORGO ${sets.join(", ")} into bench/torgo (audio and prompts only).`);
  console.log("TORGO is free for academic, non-profit use. Cite it if you publish results (see the top of this file).\n");
  for (const s of sets) await fetchSet(s);
  console.log("\nNext: npm run bench");
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
