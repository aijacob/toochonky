// Sizes and limits in the words people use: "2mb", "200 KB", "20-50kb", "gmail".

const UNIT = { b: 1, byte: 1, bytes: 1, k: 1e3, kb: 1e3, kib: 1024, m: 1e6, mb: 1e6, mib: 1048576, g: 1e9, gb: 1e9, gib: 1073741824 };

/**
 * Limits by name, checked against each service's own help pages in December 2026.
 * Email: Gmail and Outlook.com stop at 25 MB per message, and a file grows by 37% when it is mailed.
 */
export const PLACES = {
  email: { max: 18e6, label: 'Email', why: 'Gmail and Outlook stop at 25 MB, and files grow by a third when mailed' },
  gmail: { max: 18e6 }, outlook: { max: 18e6 },
  discord: { max: 20e6, label: 'Discord', why: 'free accounts stop at 20 MB' },
  github: { max: 10e6, label: 'GitHub', why: 'pictures, GIFs and videos stop at 10 MB' },
  visa: { max: 4e6, label: 'US visa form', why: 'the visa document portal stops at 4 MB' },
};

const one = (s, fallback) => {
  const m = /^(\d+(?:[.,]\d+)?|[.,]\d+)\s*([a-z]*)$/i.exec(s.trim());
  if (!m) return null;
  const unit = (m[2] || fallback || '').toLowerCase();
  if (!(unit in UNIT)) return null;
  const n = Math.floor(parseFloat(m[1].replace(',', '.')) * UNIT[unit]);
  return n > 0 ? n : null;
};

/**
 * "2mb" -> { max: 2000000 }, "20-50kb" -> { min, max }.
 * Some sites count a megabyte as 1,000,000 bytes and some as 1,048,576. Aiming for the smaller one fits both.
 */
export function parseSize(text) {
  const s = String(text).trim().toLowerCase().replace(/^(?:under|below|max|up to|less than|<=?)\s*/, '');
  if (Object.hasOwn(PLACES, s)) return { max: PLACES[s].max };
  const range = /^(.+?)\s*(?:-|–|to|and)\s*(.+)$/.exec(s);
  if (range) {
    const max = one(range[2]), unit = /[a-z]+$/.exec(range[2])?.[0], low = one(range[1], unit);
    if (max && low && low < max) {
      // The lower end is counted the other way round, so it also holds for both kinds of site.
      const min = /kib|mib|gib/.test(range[1] + unit) ? low : Math.ceil(low * (/^k/.test(unit) ? 1.024 : /^m/.test(unit) ? 1.048576 : 1));
      return { min: Math.min(min, Math.floor(max * 0.9)), max };
    }
    return null;
  }
  const max = one(s);
  return max ? { max } : null;
}

export function formatSize(n) {
  if (n < 1000) return `${n} B`;
  if (n < 999500) return `${n < 9950 ? (n / 1e3).toFixed(1).replace(/\.0$/, '') : Math.round(n / 1e3)} KB`;
  if (n < 999.5e6) return `${n < 99.5e6 ? (n / 1e6).toFixed(n < 9.995e6 ? 2 : 1).replace(/\.?0+$/, '') : Math.round(n / 1e6)} MB`;
  return `${(n / 1e9).toFixed(2).replace(/\.?0+$/, '')} GB`;
}
