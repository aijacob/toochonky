// Video and sound on the command line. Uses the ffmpeg already on the computer.
import { execFile, spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { planAudio, planVideo } from './plan.js';

const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg', FFPROBE = process.env.FFPROBE_PATH || (process.env.FFMPEG_PATH ? process.env.FFMPEG_PATH.replace(/ffmpeg(\.exe)?$/, 'ffprobe$1') : 'ffprobe');
const run = (cmd, args) => new Promise((ok, fail) => execFile(cmd, args, { maxBuffer: 5e7, windowsHide: true }, (e, out, err) => (e ? fail(Object.assign(e, { err })) : ok(out || err))));

const missing = () => Object.assign(new Error(`Videos and sound need ffmpeg, which is not installed. ${process.platform === 'win32' ? 'Install it with: winget install ffmpeg' : process.platform === 'darwin' ? 'Install it with: brew install ffmpeg' : 'Install it with your package manager, for example: sudo apt install ffmpeg'}\nOr use the web page, which needs nothing installed.`), { code: 'no-ffmpeg' });

export async function probe(path) {
  let j;
  try { j = JSON.parse(await run(FFPROBE, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', path])); } catch (e) { if (e.code === 'ENOENT') throw missing(); throw Object.assign(new Error('This file cannot be read as video or sound.'), { code: 'damaged' }); }
  const v = j.streams.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic), a = j.streams.find((s) => s.codec_type === 'audio'), rate = (x) => { const [n, d] = String(x ?? '').split('/').map(Number); return n && d ? n / d : 0; };
  const duration = +j.format.duration || +(v ?? a)?.duration || 0, bytes = +j.format.size, turned = Math.abs(+(v?.side_data_list?.find((s) => s.rotation !== undefined)?.rotation ?? v?.tags?.rotate ?? 0)) % 180 === 90, akbps = a ? (+a.bit_rate || 0) / 1000 : 0;
  if (!duration || !(v || a)) throw Object.assign(new Error('This file has no picture or sound in it.'), { code: 'damaged' });
  const total = (bytes * 8) / duration / 1000;
  return { duration, bytes, kbps: total, video: v ? { w: turned ? v.height : v.width, h: turned ? v.width : v.height, fps: rate(v.avg_frame_rate) || rate(v.r_frame_rate) || 30, codec: v.codec_name, kbps: (+v.bit_rate || 0) / 1000 || Math.max(0, total - akbps), hdr: ['smpte2084', 'arib-std-b67'].includes(v.color_transfer) } : null, audio: a ? { codec: a.codec_name, kbps: akbps || (v ? 0 : total), channels: a.channels, rate: +a.sample_rate } : null, tracks: j.streams.length };
}

let filters;
const has = async (name) => { filters ??= await run(FFMPEG, ['-hide_banner', '-filters']).catch(() => ''); return new RegExp(`\\s${name}\\s`).test(filters); };

function ffmpeg(args, seconds, onProgress) {
  return new Promise((ok, fail) => {
    const p = spawn(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-progress', 'pipe:1', ...args], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let err = '';
    p.stdout.on('data', (d) => { const m = [...String(d).matchAll(/out_time_us=(\d+)/g)].pop(); if (m) onProgress(Math.min(1, +m[1] / 1e6 / seconds)); });
    p.stderr.on('data', (d) => { err = (err + d).slice(-2000); });
    p.on('error', (e) => fail(e.code === 'ENOENT' ? missing() : e));
    p.on('close', (c) => (c ? fail(new Error(`ffmpeg stopped: ${err.trim().split('\n').pop()}`)) : ok()));
  });
}

/** Returns { bytes, type, fits, plan, info }. `path` is the file on disk. */
export async function shrinkMedia(path, { max, onProgress = () => {} } = {}) {
  const info = await probe(path), dir = await mkdtemp(join(tmpdir(), 'toochonky-')), tell = (from, to) => (f) => onProgress({ step: 'squeeze', done: from + (to - from) * f, total: 1 });
  try {
    if (!info.video) {
      const out = join(dir, 'out.mp3');
      let plan, bytes, tight = 1;
      for (let i = 0; i < 3; i++) {
        plan = planAudio({ duration: info.duration, ...info.audio }, max ?? (info.duration * 128000) / 8 + 5000, { tight });
        await ffmpeg(['-i', path, '-vn', '-map', '0:a:0', '-map_metadata', '0', '-c:a', 'libmp3lame', '-b:a', `${plan.kbps}k`, '-ac', String(plan.channels), '-ar', String(plan.rate), out], info.duration, tell(0, 1));
        const { size } = await stat(out);
        if (!max || size <= max) { bytes = await readFile(out); break; }
        tight *= (max / size) * 0.97;
      }
      return { kind: 'audio', type: 'mp3', info, plan, bytes: bytes ? new Uint8Array(bytes) : new Uint8Array(await readFile(out)), fits: !!bytes };
    }
    const src = { duration: info.duration, ...info.video, audio: info.audio }, out = join(dir, 'out.mp4'), limit = max ?? Math.min(info.bytes, ((Math.min(info.video.kbps, 6500 * ((Math.min(src.w * src.h, 2073600)) / 2073600) ** 0.85) + 128) * info.duration * 1000) / 8);
    const tone = src.hdr && (await has('zscale')) && (await has('tonemap')) ? 'zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,' : '';
    let tight = 1, plan, size = 0;
    for (let i = 0; i < 3; i++) {
      plan = planVideo(src, limit, { tight });
      if (plan.hopeless) return { kind: 'video', type: 'mp4', info, plan, bytes: null, fits: false };
      const vf = `${tone}scale=${plan.w}:${plan.h}:flags=lanczos,fps=${+plan.fps.toFixed(3)},format=yuv420p`, common = ['-i', path, '-map', '0:v:0', '-vf', vf, '-c:v', 'libx264', '-preset', 'medium', '-profile:v', 'high', '-b:v', `${plan.video}k`, '-passlogfile', join(dir, 'pass')];
      await ffmpeg([...common, '-pass', '1', '-an', '-f', 'null', process.platform === 'win32' ? 'NUL' : '/dev/null'], info.duration, tell(0, 0.4));
      await ffmpeg([...common, '-pass', '2', ...(plan.audio ? ['-map', '0:a:0?', '-c:a', 'aac', '-b:a', `${plan.audio.kbps}k`, '-ac', String(plan.audio.channels)] : ['-an']), '-map_metadata', '-1', '-movflags', '+faststart', out], info.duration, tell(0.4, 1));
      ({ size } = await stat(out));
      if (size <= limit || !max) break;
      tight *= (limit / size) * 0.97;
    }
    return { kind: 'video', type: 'mp4', info, plan, bytes: new Uint8Array(await readFile(out)), fits: !max || size <= max };
  } finally { await rm(dir, { recursive: true, force: true }).catch(() => {}); }
}

/** For callers that only have the bytes. */
export async function withFile(bytes, ext, fn) {
  const dir = await mkdtemp(join(tmpdir(), 'toochonky-')), path = join(dir, `in.${ext || 'bin'}`);
  try { await writeFile(path, bytes); return await fn(path); } finally { await rm(dir, { recursive: true, force: true }).catch(() => {}); }
}
