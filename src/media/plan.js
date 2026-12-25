// Works out resolution, frame rate and bitrates so a clip lands just under the limit. Shared by the
// command line (ffmpeg) and the browser (WebCodecs), so both make the same choices.

const SIDES = [2160, 1440, 1080, 900, 720, 576, 480, 360, 288, 240, 180, 144];

/** Kilobits per second for a picture that still looks decent. 1080p at 30 fps needs about 2000. */
export const decent = (w, h, fps) => 2000 * ((w * h) / 2073600) ** 0.854 * (Math.max(5, fps) / 30) ** 0.5;

const even = (n) => Math.max(2, Math.round(n / 2) * 2);
export const sized = (w, h, side) => { const s = Math.min(w, h), k = Math.min(1, side / s); return [even(w * k), even(h * k)]; };

/** src: { duration, w, h, fps, audio: { kbps, channels } | null } */
export function planVideo(src, max, { tight = 1 } = {}) {
  const { duration, w, h } = src, fps = Math.min(src.fps || 30, 60), overhead = 3000 + duration * (fps * 10 + (src.audio ? 47 * 10 : 0));
  const total = (Math.max(0, max * 0.985 - overhead) * 8 * tight) / duration / 1000; // kbps for picture and sound together
  let audio = null;
  if (src.audio) {
    const want = total > 900 ? 128 : total > 420 ? 96 : total > 220 ? 64 : total > 110 ? 48 : total > 60 ? 32 : 24, kbps = Math.min(want, Math.max(24, Math.ceil(src.audio.kbps || 999)));
    audio = { kbps, channels: kbps < 64 ? 1 : Math.min(2, src.audio.channels || 2) };
  }
  const video = total - (audio?.kbps ?? 0), rates = fps > 33 ? [fps, fps / 2] : [fps];
  let pick = null;
  for (const side of [Math.min(w, h), ...SIDES.filter((s) => s < Math.min(w, h))]) {
    const [W, H] = sized(w, h, side);
    for (const f of rates) if (!pick && (f < 33 || side >= 720) && video >= decent(W, H, f) * 0.95) pick = { w: W, h: H, fps: f };
    if (pick) break;
  }
  if (!pick) { const [W, H] = sized(w, h, 144), f = Math.min(rates[rates.length - 1], video < 30 ? 10 : 15); pick = { w: W, h: H, fps: f }; }
  const short = video < decent(pick.w, pick.h, pick.fps) * 0.5;
  return { ...pick, video: Math.max(8, Math.floor(Math.min(video, decent(w, h, fps) * 6))), audio, hopeless: video < 12, rough: short || Math.min(pick.w, pick.h) < 240 };
}

/** Sound only: { duration, kbps, channels } */
export function planAudio(src, max, { tight = 1 } = {}) {
  const room = (Math.max(0, max * 0.985 - 2500) * 8 * tight) / src.duration / 1000, steps = [320, 256, 192, 160, 128, 112, 96, 80, 64, 56, 48, 40, 32, 24, 16, 8], ceiling = src.kbps && src.kbps < 400 ? src.kbps * 1.05 : 192;
  const kbps = steps.find((s) => s <= room && s <= ceiling) ?? 8;
  return { kbps, channels: kbps < 56 ? 1 : Math.min(2, src.channels || 2), rate: kbps < 24 ? 16000 : kbps < 40 ? 22050 : kbps < 64 ? 32000 : 44100, hopeless: room < 8, rough: kbps < 32 };
}
