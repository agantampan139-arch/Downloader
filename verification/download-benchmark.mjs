import assert from "node:assert/strict";
import { mkdir, writeFile, readdir } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const input = resolve(process.argv[2] || "target/update-runtime/proof/tiktok-owner-case.mp4");
await mkdir("target/update-benchmark", { recursive: true });
const program = String.raw`
import java.io.*; import java.nio.file.*; import java.util.*; import java.util.zip.*; import java.security.*;
class ZipBenchmark {
 public static void main(String[] args) throws Exception {
  byte[] media=Files.readAllBytes(Path.of(args[0]));
  var digest=MessageDigest.getInstance("SHA-256");
  for(int level: new int[]{-1,0}) for(int run=0;run<6;run++) {
   long begin=System.nanoTime(); var out=new ByteArrayOutputStream();
   try(var zip=new ZipOutputStream(out)) { zip.setLevel(level); zip.putNextEntry(new ZipEntry("media.mp4")); zip.write(media); zip.closeEntry(); }
   long packed=System.nanoTime(); byte[] archive=out.toByteArray();
   try(var zip=new ZipInputStream(new ByteArrayInputStream(archive))) {
    if(zip.getNextEntry()==null || !Arrays.equals(digest.digest(media),digest.digest(zip.readAllBytes()))) throw new AssertionError("media checksum mismatch");
   }
   long end=System.nanoTime();
   System.out.printf(Locale.ROOT,"{\"level\":%d,\"run\":%d,\"zipMs\":%.3f,\"verifyMs\":%.3f,\"totalMs\":%.3f,\"bytes\":%d,\"archiveBytes\":%d}%n",level,run,(packed-begin)/1e6,(end-packed)/1e6,(end-begin)/1e6,media.length,archive.length);
  }
 }
}`;
await writeFile("target/update-benchmark/ZipBenchmark.java", program);
const jdks = await readdir("tools/java");
const result = spawnSync(
  resolve("tools/java", jdks[0], "bin/java.exe"),
  ["target/update-benchmark/ZipBenchmark.java", input],
  { encoding: "utf8" },
);
assert.equal(result.status, 0, result.stderr);
const rows = result.stdout
  .trim()
  .split(/\r?\n/)
  .map((row) => JSON.parse(row));
assert.equal(rows.length, 12);
for (const row of rows) {
  assert.ok(row.zipMs >= 0);
  assert.ok(row.bytes > 0);
  assert.ok(row.totalMs >= row.zipMs);
}
const median = (values) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)];
const summary = [-1, 0].map((level) => ({
  level,
  medianZipMs: median(rows.filter((r) => r.level === level).map((r) => r.zipMs)),
  medianTotalMs: median(rows.filter((r) => r.level === level).map((r) => r.totalMs)),
  archiveBytes: rows.find((r) => r.level === level).archiveBytes,
}));
await writeFile(
  "target/update-benchmark/results.json",
  JSON.stringify(
    {
      scope:
        "local ZIP packaging + checksum verification; six runs per level; network speed not measured",
      rows,
      summary,
    },
    null,
    2,
  ),
);
console.log(JSON.stringify(summary));
