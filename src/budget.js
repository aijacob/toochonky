// Shares a size limit between many pictures: finds the gentlest level that fits everything,
// then hands what is left over back to the pictures that matter most.
import { TOP, manner, rung } from './raster/picture.js';
import { jobs } from './jobs.js';

export class Budget {
  /** pics: [{ now, w, h, page, skip, oneBit, at: Map }]; fixed: bytes that will not change; room: bytes allowed in total */
  constructor({ pics, fixed, room, top = TOP, source, onProgress = () => {} }) { Object.assign(this, { pics, fixed, room, top, source, onProgress }); }

  /** Bytes a picture takes at a level, encoding it on first use. */
  async size(pic, level) {
    if (pic.skip || level < 1) return pic.now;
    if (pic.at.has(level)) return pic.at.get(level)?.size ?? pic.now;
    let v = null;
    try {
      const src = await this.source(pic), p = rung(level);
      if (pic.oneBit) { const key = level >= 12 ? 'c' : level >= 9 ? 'b' : level >= 6 ? 'a' : ''; pic.ink ??= {}; v = key ? (pic.ink[key] ??= await jobs.run('ink', src, p)) : null; } else {
        src.study ??= await jobs.run('study', src);
        v = await jobs.run('picture', src, p);
      }
    } catch { pic.skip = 'failed'; }
    if (v && v.size > pic.now * 0.94) v = null; // not worth touching for a few per cent
    pic.at.set(level, v);
    return v?.size ?? pic.now;
  }

  /** Estimated bytes, corrected by how far off the estimate was where the real size is known. */
  async guess(pic, level) {
    if (pic.skip) return pic.now;
    if (pic.at.has(level) && (pic.hint?.has(level) || pic.oneBit)) return pic.at.get(level)?.size ?? pic.now;
    if (pic.oneBit) return this.size(pic, level);
    pic.hint ??= new Map();
    let src;
    try { src = await this.source(pic); src.study ??= await jobs.run('study', src); } catch { pic.skip = 'failed'; return pic.now; }
    const how = manner(src, rung(level)), alike = (l) => manner(src, rung(l)) === how, kin = (l) => manner(src, rung(l)).slice(0, 4) === how.slice(0, 4);
    if (!pic.hint.has(level)) {
      const lo = Math.floor(level), hi = Math.ceil(level);
      if (lo !== hi && alike(lo) && alike(hi)) { // in between, the curve is smooth enough to read off
        await this.guess(pic, lo); await this.guess(pic, hi);
        if (pic.skip) return pic.now;
        pic.hint.set(level, pic.hint.has(lo) && pic.hint.has(hi) ? pic.hint.get(lo) ** (hi - level) * pic.hint.get(hi) ** (level - lo) : pic.hint.get(lo) ?? pic.hint.get(hi) ?? pic.now);
      } else if ((src.study.graphic || src.study.alpha) && pic.w * pic.h < 1.3e6) { // small drawings: the real thing costs no more than an estimate
        const n = await this.size(pic, level);
        pic.hint.set(level, n);
        return n;
      } else try { pic.hint.set(level, Math.max(1, await jobs.run('guess', src, rung(level)))); } catch { pic.skip = 'failed'; return pic.now; }
    }
    // Correct the estimate by how far off it was at the closest levels that were really tried in a similar way
    let lo = null, hi = null;
    for (const l of pic.at.keys()) { if (l >= level && !pic.at.get(l)) return pic.now; if (pic.hint.has(l) && kin(l)) { if (l <= level && (lo === null || l > lo)) lo = l; if (l >= level && (hi === null || l < hi)) hi = l; } } // not worth it there, so not worth it at anything gentler
    const off = (l) => (pic.at.get(l)?.size ?? pic.now) / pic.hint.get(l);
    const k = lo !== null && hi !== null ? (lo === hi ? off(lo) : off(lo) ** ((hi - level) / (hi - lo)) * off(hi) ** ((level - lo) / (hi - lo))) : hi !== null ? off(hi) : lo !== null && pic.at.get(lo) ? off(lo) : 1;
    return Math.min(pic.now, pic.hint.get(level) * k);
  }

  async total(level) {
    const heavy = [...this.pics].sort((a, b) => b.w * b.h - a.w * a.h);
    let done = 0;
    const sizes = await Promise.all(heavy.map(async (p) => { const n = await this.size(p, level); this.onProgress({ step: 'squeeze', done: ++done, total: heavy.length, level }); return n; }));
    return sizes.reduce((a, b) => a + b, this.fixed);
  }
  async about(level) { return (await Promise.all(this.pics.map((p) => this.guess(p, level)))).reduce((a, b) => a + b, this.fixed); }

  /** Estimates do most of the searching, real encodes confirm it. Returns { level, sum, fits }. */
  async settle() {
    const { pics, room, top } = this, pixels = pics.reduce((a, p) => a + p.w * p.h, 0), fine = pixels < 1.5e8 ? 4 : 1, real = new Map();
    // Every further try costs seconds, so stop when the allowance is nearly used up, or when nobody could see a gain (level 4)
    const enough = room * (pixels > 4e7 ? 0.85 : pixels > 6e6 ? 0.89 : 0.94);
    const truth = async (l) => { if (!real.has(l)) real.set(l, await this.total(l)); return real.get(l); };
    let best = null, floor = 0;
    for (let round = 0; round < (pixels > 4e7 ? 4 : 7); round++) {
      let a = Math.max(fine, floor + 1), b = Math.round((best ?? top) * fine);
      const lo = a;
      if (a > b) break;
      while (a < b) { const m = (a + b) >> 1; if (await this.about(m / fine) <= room * (round ? 0.985 : 1)) b = m; else a = m + 1; }
      const pick = a / fine;
      if (best && pick >= best) break;
      const said = await this.about(pick); // also lets the real size correct later estimates
      const sum = await truth(pick);
      if (globalThis.process?.env?.TRACE) console.log('round', round, 'level', pick, 'guess', said | 0, 'real', sum, 'room', room | 0, pics.map((p) => `${p.src?.study ? manner(p.src, rung(pick)) : '-'}:${p.hint?.get(pick) ? (((p.at.get(pick)?.size ?? 0) / p.hint.get(pick)).toFixed(2)) : '-'}`).join(' '));
      if (sum <= room) { best = pick; if (sum > enough || a === lo || pick <= 4) break; } else { floor = a; if (pick >= top) return { level: top, sum, fits: false }; }
    }
    if (best === null) { const sum = await truth(top); return { level: top, sum, fits: sum <= room }; }
    return { level: best, sum: await truth(best), fits: true };
  }

  async solve() { const s = await this.settle(); await this.spend(s); return s; }

  /** Room is left, and the pictures could still look better: try a gentler level for the ones people see most. */
  async spend({ level, sum, fits }) {
    if (!fits || level <= 4) return;
    let left = this.room - sum;
    for (const p of [...this.pics].filter((x) => !x.skip && !x.oneBit && x.at.get(level)).sort((a, b) => b.page - a.page || b.now - a.now).slice(0, 4)) {
      if (left < this.room * 0.04) break;
      const now = p.at.get(level).size;
      for (let l = 4; l < level; l++) if ((await this.guess(p, l)) - now <= left * 0.97) { const gain = (await this.size(p, l)) - now; if (gain > 0 && gain <= left) left -= gain; break; }
    }
  }

  /** Level per picture. Single pictures get a better one while there is room, biggest on the page first. */
  share({ level, sum, fits }) {
    const at = new Map(this.pics.map((p) => [p, level])), size = (p, l) => (l ? p.at.get(l)?.size ?? p.now : p.now);
    if (fits) for (const p of [...this.pics].sort((a, b) => b.page - a.page || b.now - a.now)) {
      for (const better of [0, ...[...p.at.keys()].sort((a, b) => a - b)]) {
        if (better >= level) break;
        const gain = size(p, better) - size(p, level);
        if (gain > 0 && sum + gain <= this.room) { sum += gain; at.set(p, better); break; }
      }
    }
    return at;
  }
}
