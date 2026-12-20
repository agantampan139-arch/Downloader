import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

// Keep incomplete conversions separate from extractor output and retry discovery.
export async function normalizeOutput(ctx, files, type, signal) {
  const outputs = [];
  for (const source of files) {
    if (signal?.aborted) throw ctx.error("stopped", "konversi dihentikan.");
    const folder = path.join(path.dirname(source), "normalized");
    fs.mkdirSync(folder, { recursive: true });
    if (fs.lstatSync(folder).isSymbolicLink())
      throw ctx.error("invalid_path", "folder konversi tidak valid.");
    const extension = type === "image" ? ".png" : ".mp4";
    const target = path.join(folder, path.basename(source, path.extname(source)) + extension);
    const temporary = path.join(folder, randomUUID() + extension);
    const run = async (args) =>
      ctx.run(
        ctx.config.executable("ffmpeg"),
        ["-hide_banner", "-loglevel", "error", "-y", "-i", source, ...args, temporary],
        { signal, timeout: 7200000 },
      );
    try {
      let result;
      if (type === "image") result = await run(["-frames:v", "1", "-c:v", "png", "-update", "1"]);
      else {
        result = await run([
          "-map",
          "0:v:0",
          "-map",
          "0:a?",
          "-c",
          "copy",
          "-movflags",
          "+faststart",
        ]);
        if (result.code !== 0 && !signal?.aborted)
          result = await run([
            "-map",
            "0:v:0",
            "-map",
            "0:a?",
            "-c:v",
            "libx264",
            "-crf",
            "18",
            "-preset",
            "medium",
            "-pix_fmt",
            "yuv420p",
            "-vf",
            "pad=ceil(iw/2)*2:ceil(ih/2)*2",
            "-c:a",
            "aac",
            "-b:a",
            "192k",
            "-movflags",
            "+faststart",
          ]);
      }
      if (signal?.aborted) throw ctx.error("stopped", "konversi dihentikan.");
      if (result.code !== 0 || !fs.existsSync(temporary) || !fs.statSync(temporary).size)
        throw ctx.error(
          "conversion_failed",
          `FFmpeg gagal menghasilkan ${extension.slice(1).toUpperCase()} yang lengkap.`,
        );
      fs.renameSync(temporary, target);
      outputs.push(target);
    } finally {
      fs.rmSync(temporary, { force: true });
    }
  }
  return outputs;
}
