import { open, type FileHandle } from 'node:fs/promises';

// YouTube's H.264 MP4s list non-IDR I-frames in `stss` as sync samples. Chrome restarts decoding
// at those after a seek, then hits a P-frame referencing a picture from before it and fails with
// PIPELINE_ERROR_DECODE, killing the <video>. Listing only IDR samples in `stss` fixes seeking;
// the freed bytes become a `free` box so no chunk offset moves. Cached sources stay untouched
// (ffmpeg's stream-copy cuts use those extra I-frames to start close to the requested time) and
// get the patch only as they are served to the browser.

interface Box {
  type: string;
  start: number; // offset of the box header within its buffer
  body: number; // offset of the payload
  end: number;
}

function* boxes(buf: Buffer, from: number, to: number): Generator<Box> {
  let pos = from;
  while (pos + 8 <= to) {
    let size = buf.readUInt32BE(pos);
    const type = buf.toString('latin1', pos + 4, pos + 8);
    let body = pos + 8;
    if (size === 1) {
      size = Number(buf.readBigUInt64BE(pos + 8));
      body = pos + 16;
    } else if (size === 0) {
      size = to - pos;
    }
    if (size < 8 || pos + size > to) return;
    yield { type, start: pos, body, end: pos + size };
    pos += size;
  }
}

const child = (buf: Buffer, parent: Box, type: string) => [...boxes(buf, parent.body, parent.end)].find((b) => b.type === type);

async function readMoov(fh: FileHandle): Promise<{ buf: Buffer; offset: number } | null> {
  const { size } = await fh.stat();
  const header = Buffer.alloc(16);
  let pos = 0;
  while (pos + 8 <= size) {
    await fh.read(header, 0, 16, pos);
    let boxSize = header.readUInt32BE(0);
    const type = header.toString('latin1', 4, 8);
    if (boxSize === 1) boxSize = Number(header.readBigUInt64BE(8));
    else if (boxSize === 0) boxSize = size - pos;
    if (boxSize < 8) return null;
    if (type === 'moov') {
      const buf = Buffer.alloc(boxSize);
      await fh.read(buf, 0, boxSize, pos);
      return { buf, offset: pos };
    }
    pos += boxSize;
  }
  return null;
}

interface VideoTables {
  stss: Box;
  syncSamples: number[];
  sampleOffsets: number[];
  sampleSizes: number[];
  lengthSize: number;
}

function videoTables(buf: Buffer, moov: Box): VideoTables | null {
  for (const trak of boxes(buf, moov.body, moov.end)) {
    if (trak.type !== 'trak') continue;
    const mdia = child(buf, trak, 'mdia');
    const hdlr = mdia && child(buf, mdia, 'hdlr');
    if (!mdia || !hdlr || buf.toString('latin1', hdlr.body + 8, hdlr.body + 12) !== 'vide') continue;
    const minf = child(buf, mdia, 'minf');
    const stbl = minf && child(buf, minf, 'stbl');
    if (!stbl) return null;

    const stsd = child(buf, stbl, 'stsd');
    const stss = child(buf, stbl, 'stss');
    const stsz = child(buf, stbl, 'stsz');
    const stsc = child(buf, stbl, 'stsc');
    const stco = child(buf, stbl, 'stco') ?? child(buf, stbl, 'co64');
    if (!stsd || !stss || !stsz || !stsc || !stco) return null;

    // stsd: version/flags(4) count(4), then the first sample entry; avc1 entries carry avcC after
    // 78 bytes of visual sample entry fields.
    const entry = [...boxes(buf, stsd.body + 8, stsd.end)][0];
    if (!entry || !['avc1', 'avc3'].includes(entry.type)) return null;
    const avcC = [...boxes(buf, entry.body + 78, entry.end)].find((b) => b.type === 'avcC');
    if (!avcC) return null;
    const lengthSize = (buf[avcC.body + 4] & 3) + 1;

    const syncCount = buf.readUInt32BE(stss.body + 4);
    const syncSamples = Array.from({ length: syncCount }, (_, i) => buf.readUInt32BE(stss.body + 8 + i * 4));

    const uniformSize = buf.readUInt32BE(stsz.body + 4);
    const sampleCount = buf.readUInt32BE(stsz.body + 8);
    const sampleSizes = Array.from({ length: sampleCount }, (_, i) =>
      uniformSize || buf.readUInt32BE(stsz.body + 12 + i * 4)
    );

    const wide = stco.type === 'co64';
    const chunkCount = buf.readUInt32BE(stco.body + 4);
    const chunkOffsets = Array.from({ length: chunkCount }, (_, i) =>
      wide ? Number(buf.readBigUInt64BE(stco.body + 8 + i * 8)) : buf.readUInt32BE(stco.body + 8 + i * 4)
    );

    const runs = Array.from({ length: buf.readUInt32BE(stsc.body + 4) }, (_, i) => ({
      firstChunk: buf.readUInt32BE(stsc.body + 8 + i * 12),
      perChunk: buf.readUInt32BE(stsc.body + 12 + i * 12),
    }));

    const sampleOffsets: number[] = [];
    for (let chunk = 1, run = 0; chunk <= chunkCount; chunk++) {
      while (run + 1 < runs.length && runs[run + 1].firstChunk <= chunk) run++;
      let offset = chunkOffsets[chunk - 1];
      for (let i = 0; i < runs[run].perChunk && sampleOffsets.length < sampleCount; i++) {
        sampleOffsets.push(offset);
        offset += sampleSizes[sampleOffsets.length - 1];
      }
    }
    return { stss, syncSamples, sampleOffsets, sampleSizes, lengthSize };
  }
  return null;
}

// Walks the length-prefixed NAL units of one sample until the first coded slice.
async function isIdr(fh: FileHandle, offset: number, size: number, lengthSize: number): Promise<boolean> {
  const header = Buffer.alloc(lengthSize + 1);
  let pos = 0;
  while (pos + lengthSize + 1 <= size) {
    await fh.read(header, 0, lengthSize + 1, offset + pos);
    const nalSize = header.readUIntBE(0, lengthSize);
    const nalType = header[lengthSize] & 0x1f;
    if (nalType === 5) return true;
    if (nalType === 1) return false;
    pos += lengthSize + nalSize;
  }
  return false;
}

export interface Patch {
  offset: number;
  bytes: Buffer;
}

// The replacement `stss` box (IDR samples only, padded with a `free` box to the original length),
// or null when the file needs nothing or isn't H.264.
export async function idrSyncPatch(file: string): Promise<Patch | null> {
  const fh = await open(file, 'r');
  try {
    const moov = await readMoov(fh);
    if (!moov) return null;
    const root = [...boxes(moov.buf, 0, moov.buf.length)][0];
    const tables = root && videoTables(moov.buf, root);
    if (!tables) return null;

    const { stss, syncSamples, sampleOffsets, sampleSizes, lengthSize } = tables;
    const idr: number[] = [];
    for (const sample of syncSamples) {
      if (await isIdr(fh, sampleOffsets[sample - 1], sampleSizes[sample - 1], lengthSize)) idr.push(sample);
    }
    // A `free` box needs at least 8 bytes, so a single fake sync sample (4 bytes) is left alone.
    if (idr.length === 0 || syncSamples.length - idr.length < 2) return null;

    const original = stss.end - stss.start;
    const bytes = Buffer.alloc(original);
    const size = 16 + idr.length * 4;
    bytes.writeUInt32BE(size, 0);
    bytes.write('stss', 4, 'latin1');
    bytes.writeUInt32BE(0, 8);
    bytes.writeUInt32BE(idr.length, 12);
    idr.forEach((sample, i) => bytes.writeUInt32BE(sample, 16 + i * 4));
    bytes.writeUInt32BE(original - size, size);
    bytes.write('free', size + 4, 'latin1');
    return { offset: moov.offset + stss.start, bytes };
  } finally {
    await fh.close();
  }
}

export async function keepOnlyIdrSyncSamples(file: string): Promise<void> {
  const patch = await idrSyncPatch(file);
  if (!patch) return;
  const fh = await open(file, 'r+');
  try {
    await fh.write(patch.bytes, 0, patch.bytes.length, patch.offset);
  } finally {
    await fh.close();
  }
}
