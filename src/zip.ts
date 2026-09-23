import { createReadStream, createWriteStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { crc32 } from 'node:zlib';
import { finished } from 'node:stream/promises';

// A plain "stored" ZIP (no compression: the entries are already-compressed MP4s), written as a
// stream so the clips never sit in memory together. Entries stay under 4 GB, so no ZIP64.
export async function writeZip(out: string, entries: { name: string; file: string }[]): Promise<void> {
  const zip = createWriteStream(out);
  const central: Buffer[] = [];
  let offset = 0;
  const write = (buffer: Buffer) => {
    offset += buffer.length;
    return zip.write(buffer) ? Promise.resolve() : new Promise<void>((resolve) => zip.once('drain', resolve));
  };

  for (const { name, file } of entries) {
    const { size } = await stat(file);
    let crc = 0;
    for await (const chunk of createReadStream(file) as AsyncIterable<Buffer>) crc = crc32(chunk, crc);
    const nameBytes = Buffer.from(name, 'utf8');
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(0x0800, 6); // UTF-8 names
    header.writeUInt32LE(crc >>> 0, 14);
    header.writeUInt32LE(size, 18);
    header.writeUInt32LE(size, 22);
    header.writeUInt16LE(nameBytes.length, 26);
    const at = offset;
    await write(header);
    await write(nameBytes);
    for await (const chunk of createReadStream(file) as AsyncIterable<Buffer>) await write(chunk);

    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(0x0800, 8);
    entry.writeUInt32LE(crc >>> 0, 16);
    entry.writeUInt32LE(size, 20);
    entry.writeUInt32LE(size, 24);
    entry.writeUInt16LE(nameBytes.length, 28);
    entry.writeUInt32LE(at, 42);
    central.push(entry, nameBytes);
  }

  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  await write(directory);
  await write(end);
  zip.end();
  await finished(zip);
}
