// Evidence writer: canonical JSON files + manifest with sha256 checksums, with a hard secret/token redaction gate.
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const SECRET_KEY = /\bS[A-Z2-7]{55}\b/;

export function stable(v: unknown): string {
  return JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? x.toString() : x), 2) + '\n';
}

export interface EvidenceFile {
  path: string;
  sha256: string;
  bytes: number;
}

/** Write files under `dir`; throws (writing nothing) if any content contains a secret key or a forbidden token. */
export function writeEvidence(
  dir: string,
  files: Record<string, unknown>,
  forbidden: string[],
): EvidenceFile[] {
  const rendered = Object.entries(files).map(
    ([name, content]) => [name, typeof content === 'string' ? content : stable(content)] as const,
  );
  for (const [name, text] of rendered) {
    if (SECRET_KEY.test(text))
      throw new Error(`redaction gate: ${name} contains something shaped like a Stellar secret key`);
    for (const f of forbidden)
      if (f && text.includes(f)) throw new Error(`redaction gate: ${name} contains a forbidden token`);
  }
  const out: EvidenceFile[] = [];
  for (const [name, text] of rendered) {
    const full = join(dir, name);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, text);
    out.push({
      path: name,
      sha256: createHash('sha256').update(text).digest('hex'),
      bytes: Buffer.byteLength(text),
    });
  }
  return out.sort((a, b) => a.path.localeCompare(b.path));
}
