import fs from "node:fs";
import { once } from "node:events";

const crcTable = Array.from({ length: 256 }, (_, i) => {
  for (let j = 0; j < 8; j++) i = i & 1 ? 0xedb88320 ^ (i >>> 1) : i >>> 1;
  return i >>> 0;
});
const u16 = (buffer, offset, n) => buffer.writeUInt16LE(n, offset);
const u32 = (buffer, offset, n) => buffer.writeUInt32LE(n >>> 0, offset);
const u64 = (buffer, offset, n) => buffer.writeBigUInt64LE(BigInt(n), offset);

// ZIP64 STORE keeps large media streaming and avoids recompressing already compressed files.
export async function zip(entries, destination) {
  const names = new Set();
  const items = entries.map((entry) => {
    const name = String(entry.name).replace(/\\/g, "/");
    if (
      !name ||
      name.startsWith("/") ||
      name.split("/").some((p) => p === ".." || p === "." || !p) ||
      name.includes(":") ||
      [...name].some((c) => c.charCodeAt(0) < 32) ||
      names.has(name)
    )
      throw Error("invalid or duplicate ZIP entry");
    names.add(name);
    const info = fs.lstatSync(entry.path);
    if (!info.isFile() || info.isSymbolicLink()) throw Error("invalid ZIP source");
    const bytes = Buffer.from(name);
    if (bytes.length > 65535) throw Error("ZIP entry too long");
    return { ...entry, name: bytes, size: BigInt(info.size), mtime: info.mtimeMs };
  });
  if (
    typeof destination === "string" &&
    fs.existsSync(destination) &&
    fs.lstatSync(destination).isSymbolicLink()
  )
    throw Error("invalid ZIP destination");
  const output = typeof destination === "string" ? fs.createWriteStream(destination) : destination;
  let failed;
  const closed = new Promise((resolve, reject) => {
    output.on("error", (e) => {
      failed = e;
      reject(e);
    });
    output.once("close", () => {
      if (!output.writableFinished) reject(Error("ZIP output closed"));
      else resolve();
    });
  });
  closed.catch(() => {});
  let offset = 0n;
  async function write(buffer) {
    if (failed) throw failed;
    if (output.destroyed) throw Error("ZIP output closed");
    offset += BigInt(buffer.length);
    if (!output.write(buffer)) await Promise.race([once(output, "drain"), closed]);
  }
  const central = [];
  try {
    for (const item of items) {
      const start = offset,
        header = Buffer.alloc(30),
        extra = Buffer.alloc(20);
      const date = new Date(item.mtime),
        year = Math.max(1980, Math.min(2107, date.getFullYear()));
      const dosTime = (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1),
        dosDate = ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
      u32(header, 0, 0x04034b50);
      u16(header, 4, 45);
      u16(header, 6, 0x808);
      u16(header, 10, dosTime);
      u16(header, 12, dosDate);
      u32(header, 18, 0xffffffff);
      u32(header, 22, 0xffffffff);
      u16(header, 26, item.name.length);
      u16(header, 28, 20);
      u16(extra, 0, 1);
      u16(extra, 2, 16);
      u64(extra, 4, item.size);
      u64(extra, 12, item.size);
      await write(header);
      await write(item.name);
      await write(extra);
      let crc = 0xffffffff,
        count = 0n;
      for await (const chunk of fs.createReadStream(item.path)) {
        for (const byte of chunk) crc = crcTable[(crc ^ byte) & 255] ^ (crc >>> 8);
        count += BigInt(chunk.length);
        await write(chunk);
      }
      if (count !== item.size) throw Error("ZIP source changed");
      crc = (crc ^ 0xffffffff) >>> 0;
      const descriptor = Buffer.alloc(24);
      u32(descriptor, 0, 0x08074b50);
      u32(descriptor, 4, crc);
      u64(descriptor, 8, count);
      u64(descriptor, 16, count);
      await write(descriptor);
      const cd = Buffer.alloc(46),
        cx = Buffer.alloc(28);
      u32(cd, 0, 0x02014b50);
      u16(cd, 4, 45);
      u16(cd, 6, 45);
      u16(cd, 8, 0x808);
      u16(cd, 12, dosTime);
      u16(cd, 14, dosDate);
      u32(cd, 16, crc);
      u32(cd, 20, 0xffffffff);
      u32(cd, 24, 0xffffffff);
      u16(cd, 28, item.name.length);
      u16(cd, 30, 28);
      u32(cd, 42, 0xffffffff);
      u16(cx, 0, 1);
      u16(cx, 2, 24);
      u64(cx, 4, count);
      u64(cx, 12, count);
      u64(cx, 20, start);
      central.push(Buffer.concat([cd, item.name, cx]));
    }
    const cdStart = offset;
    for (const record of central) await write(record);
    const cdSize = offset - cdStart,
      zip64Start = offset,
      end64 = Buffer.alloc(56);
    u32(end64, 0, 0x06064b50);
    u64(end64, 4, 44);
    u16(end64, 12, 45);
    u16(end64, 14, 45);
    u64(end64, 24, items.length);
    u64(end64, 32, items.length);
    u64(end64, 40, cdSize);
    u64(end64, 48, cdStart);
    await write(end64);
    const locator = Buffer.alloc(20);
    u32(locator, 0, 0x07064b50);
    u64(locator, 8, zip64Start);
    u32(locator, 16, 1);
    await write(locator);
    const end = Buffer.alloc(22);
    u32(end, 0, 0x06054b50);
    u16(end, 8, 65535);
    u16(end, 10, 65535);
    u32(end, 12, 0xffffffff);
    u32(end, 16, 0xffffffff);
    await write(end);
    const finished = once(output, "finish");
    output.end();
    await Promise.race([finished, closed]);
    if (failed) throw failed;
  } catch (e) {
    output.destroy();
    throw e;
  }
}
