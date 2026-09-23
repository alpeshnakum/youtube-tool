import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ASSETS_DIR } from './media';
import { ClipError } from './ytdlp';

const IMAGES_DIR = path.join(ASSETS_DIR, 'images');
const MAX_BYTES = 5 * 1024 ** 2;

// Logos and stickers: PNG, JPEG or WebP, recognised by their first bytes rather than the name.
const KINDS: [string, (b: Buffer) => boolean][] = [
  ['png', (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))],
  ['jpg', (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff],
  ['webp', (b) => b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP'],
];

export const isImageId = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{16}\.(png|jpg|webp)$/.test(value);
export const imagePath = (id: string) => path.join(IMAGES_DIR, id);
export const imageExists = (id: unknown) => isImageId(id) && existsSync(imagePath(id));

export async function saveImage(body: Buffer): Promise<{ imageId: string }> {
  if (!body.length) throw new ClipError('Upload a PNG, JPEG or WebP image.', 400);
  if (body.length > MAX_BYTES) throw new ClipError('That image is larger than 5 MB.', 413);
  const kind = KINDS.find(([, test]) => test(body))?.[0];
  if (!kind) throw new ClipError('Upload a PNG, JPEG or WebP image.', 415);
  const imageId = `${randomBytes(8).toString('hex')}.${kind}`;
  await mkdir(IMAGES_DIR, { recursive: true });
  await writeFile(imagePath(imageId), body);
  return { imageId };
}
