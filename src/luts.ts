import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ASSETS_DIR } from './media';
import { ClipError } from './ytdlp';

const LUTS_DIR = path.join(ASSETS_DIR, 'luts');
const MAX_BYTES = 20 * 1024 ** 2;
const MAX_SIZE = 65;

export const isLutId = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{16}$/.test(value);
export const lutPath = (id: string) => path.join(LUTS_DIR, `${id}.cube`);
export const lutExists = (id: unknown) => isLutId(id) && existsSync(lutPath(id));

// Adobe/Resolve .cube 3D LUTs, rewritten in a plain form both the page and ffmpeg's lut3d read:
// LUT_3D_SIZE, the default 0–1 domain, then N³ "r g b" rows, red changing fastest.
export async function saveLut(text: string): Promise<{ lutId: string; size: number }> {
  if (text.length > MAX_BYTES) throw new ClipError('That LUT is larger than 20 MB.', 413);
  let size = 0;
  let min = [0, 0, 0];
  let max = [1, 1, 1];
  const rows: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || /^TITLE\b/i.test(line)) continue;
    const [key, ...rest] = line.split(/\s+/);
    if (/^LUT_3D_SIZE$/i.test(key)) size = Number(rest[0]);
    else if (/^DOMAIN_MIN$/i.test(key)) min = rest.map(Number);
    else if (/^DOMAIN_MAX$/i.test(key)) max = rest.map(Number);
    else if (/^LUT_1D_SIZE$/i.test(key)) throw new ClipError('Only 3D LUTs are supported.', 400);
    else if (/^-?[\d.]/.test(key)) {
      const values = [key, ...rest].map(Number);
      if (values.length !== 3 || !values.every(Number.isFinite)) throw new ClipError('That .cube file has a malformed row.', 400);
      rows.push(values.map((v) => v.toFixed(6)).join(' '));
    }
  }
  if (!Number.isInteger(size) || size < 2 || size > MAX_SIZE) throw new ClipError('Not a 3D .cube LUT (LUT_3D_SIZE 2–65).', 400);
  if (rows.length !== size ** 3) throw new ClipError(`Expected ${size ** 3} rows, found ${rows.length}.`, 400);
  if (min.some((v) => v !== 0) || max.some((v) => v !== 1)) throw new ClipError('Only LUTs with the default 0–1 domain are supported.', 400);
  const lutId = randomBytes(8).toString('hex');
  await mkdir(LUTS_DIR, { recursive: true });
  await writeFile(lutPath(lutId), `LUT_3D_SIZE ${size}\n${rows.join('\n')}\n`);
  return { lutId, size };
}
