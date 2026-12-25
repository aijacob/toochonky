// Video and sound in the browser, through its own encoder (WebCodecs). Same plan as the command line, different engine.
import { ALL_FORMATS, BlobSource, BufferSource, BufferTarget, Conversion, Input, Mp3OutputFormat, Mp4OutputFormat, Output, Quality, WebMOutputFormat, canEncodeAudio, canEncodeVideo } from 'mediabunny';
import { registerMp3Encoder } from '@mediabunny/mp3-encoder';
import { planAudio, planVideo } from './plan.js';

const fail = (code, text) => { throw Object.assign(new Error(text), { code }); };
const open = (blob) => new Input({ source: blob instanceof Blob ? new BlobSource(blob) : new BufferSource(blob.b), formats: ALL_FORMATS });

export async function measure(blob) {
  const input = open(blob);
  try {
    let v, a, duration;
    try { [v, a, duration] = [await input.getPrimaryVideoTrack(), await input.getPrimaryAudioTrack(), await input.computeDuration()]; } catch { fail('damaged', 'This file cannot be read as video or sound.'); }
    if (!duration || !(v || a)) fail('damaged', 'This file has no picture or sound in it.');
    const vs = v ? await v.computePacketStats(200) : null, as = a ? await a.computePacketStats(200) : null, total = (blob.size * 8) / duration / 1000, akbps = as ? as.averageBitrate / 1000 : 0;
    return { duration, bytes: blob.size, kbps: total, video: v ? { w: await v.getDisplayWidth?.() ?? v.displayWidth, h: await v.getDisplayHeight?.() ?? v.displayHeight, fps: vs.averagePacketRate || 30, codec: await v.getCodec?.() ?? v.codec ?? 'unknown', kbps: Math.max(0, total - akbps) } : null, audio: a ? { codec: await a.getCodec?.() ?? a.codec ?? 'unknown', kbps: akbps || (v ? 0 : total), channels: await a.getNumberOfChannels?.() ?? a.numberOfChannels, rate: await a.getSampleRate?.() ?? a.sampleRate } : null };
  } finally { input.dispose?.(); }
}

let mp3 = false;
const withMp3 = () => { if (!mp3) { registerMp3Encoder(); mp3 = true; } };

async function run(blob, format, options, onProgress, signal) {
  const input = open(blob), target = new BufferTarget(), output = new Output({ format, target });
  try {
    const job = await Conversion.init({ input, output, showWarnings: false, ...options });
    if (!job.isValid) {
      const why = job.discardedTracks.find((t) => t.reason !== 'discarded_by_user')?.reason;
      fail('unsupported', why === 'undecodable_source_codec' || why === 'unknown_source_codec' ? 'This browser cannot play this kind of video, so it cannot shrink it either. Chrome or Edge may, and the command line version can.' : 'This browser cannot save video. Try Chrome, Edge or Safari, or use the command line version.');
    }
    const lost = job.discardedTracks.filter((t) => t.reason !== 'discarded_by_user' && t.reason !== 'max_track_count_of_type_reached').map((t) => t.track.type);
    job.onProgress = onProgress;
    const stop = () => job.cancel();
    signal?.addEventListener('abort', stop, { once: true });
    try { await job.execute(); } finally { signal?.removeEventListener('abort', stop); }
    return { bytes: new Uint8Array(target.buffer), lost };
  } finally { input.dispose?.(); }
}

const kb = (n) => new Quality({ bitrate: Math.round(n * 1000), bitrateMode: 'variable' });

/** Returns { bytes, type, fits, plan, info }, like the ffmpeg version. */
export async function shrinkMedia(blob, { max, onProgress = () => {}, signal } = {}) {
  const info = await measure(blob), tell = (n, total) => (f) => onProgress({ step: 'squeeze', done: Math.min(1, (n + f) / total), total: 1 });
  if (!info.video) {
    withMp3();
    let plan, r, tight = 1;
    for (let i = 0; i < 3; i++) {
      plan = planAudio({ duration: info.duration, ...info.audio }, max ?? (info.duration * 128000) / 8 + 5000, { tight });
      if (plan.hopeless && max) return { kind: 'audio', type: 'mp3', info, plan, bytes: null, fits: false };
      r = await run(blob, new Mp3OutputFormat(), { video: { discard: true }, audio: { codec: 'mp3', quality: kb(plan.kbps), numberOfChannels: plan.channels, sampleRate: plan.rate, forceTranscode: true } }, tell(0, 1), signal);
      if (!max || r.bytes.length <= max) break;
      tight *= (max / r.bytes.length) * 0.97;
    }
    return { kind: 'audio', type: 'mp3', info, plan, bytes: r.bytes, fits: !max || r.bytes.length <= max };
  }

  const src = { duration: info.duration, ...info.video, audio: info.audio }, limit = max ?? Math.min(blob.size, ((Math.min(info.video.kbps, 6500 * (Math.min(src.w * src.h, 2073600) / 2073600) ** 0.85) + 128) * info.duration * 1000) / 8);
  const first = planVideo(src, limit), avc = await canEncodeVideo('avc', { width: first.w, height: first.h, quality: kb(first.video) }), type = avc ? 'mp4' : 'webm';
  if (first.hopeless) return { kind: 'video', type, info, plan: first, bytes: null, fits: false };
  let sound = avc ? 'aac' : 'opus';
  if (avc && info.audio && !(await canEncodeAudio('aac', { numberOfChannels: first.audio.channels, sampleRate: 48000, quality: kb(first.audio.kbps) }))) { withMp3(); sound = 'mp3'; }
  let tight = 1, best = null, r, plan;
  for (let i = 0; i < 4; i++) {
    plan = planVideo(src, limit, { tight });
    if (plan.hopeless) break;
    const copy = plan.audio && info.audio.codec === sound && info.audio.kbps <= plan.audio.kbps * 1.15;
    r = await run(blob, avc ? new Mp4OutputFormat({ fastStart: 'in-memory' }) : new WebMOutputFormat(), {
      video: { codec: avc ? 'avc' : 'vp9', width: plan.w, height: plan.h, fit: 'fill', frameRate: plan.fps < src.fps - 1 ? plan.fps : undefined, quality: kb(plan.video), allowTransformationMetadata: false, forceTranscode: true, keyFrameInterval: 5 },
      audio: !plan.audio ? { discard: true } : copy ? {} : { codec: sound, quality: kb(plan.audio.kbps), numberOfChannels: plan.audio.channels, sampleRate: 48000, forceTranscode: true },
    }, tell(i, i + 1), signal);
    const n = r.bytes.length, got = { bytes: r.bytes, plan, lost: r.lost };
    if (!max || n <= limit) {
      if (!best || n > best.bytes.length) best = got;
      // Browser encoders often use far less than they are allowed. Short clips get one more try with the room that is left.
      if (!max || i > 1 || n > limit * 0.8 || info.duration > 180 || (plan.w === Math.max(2, Math.round(src.w / 2) * 2) && plan.video > 6000)) break;
      tight *= Math.min(1.5, (limit / n) * 0.95);
    } else { if (best) break; tight *= Math.min(0.95, (limit / n) * 0.95); }
  }
  const pick = best ?? { bytes: r?.bytes ?? null, plan, lost: [] };
  return { kind: 'video', type, info, plan: pick.plan, bytes: pick.bytes, fits: !!best, silent: pick.lost?.includes('audio') };
}
