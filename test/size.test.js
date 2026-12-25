import test from 'node:test';
import assert from 'node:assert/strict';
import { formatSize, parseSize } from '../src/size.js';

test('sizes are read the way people write them', () => {
  for (const [text, max] of [['2mb', 2e6], ['200 KB', 2e5], ['1.5MB', 15e5], ['1,5 mb', 15e5], ['2 MiB', 2097152], ['under 2mb', 2e6], ['email', 18e6], ['Discord', 20e6], ['github', 10e6], ['visa', 4e6]]) assert.equal(parseSize(text)?.max, max, text);
  for (const bad of ['abc', '0mb', '', 'constructor', '50-20kb', '5 parsecs', '-3mb']) assert.equal(parseSize(bad), null, bad);
});

test('a range holds for sites that count a kilobyte as 1,000 bytes and for those that count 1,024', () => {
  const { min, max } = parseSize('20-50kb');
  assert.equal(min, 20480);
  assert.equal(max, 50000);
  assert.deepEqual(parseSize('20 kb to 50 kb'), { min, max });
});

test('sizes are written short', () => {
  for (const [n, text] of [[512, '512 B'], [1000, '1 KB'], [48213, '48 KB'], [999600, '1 MB'], [1234567, '1.23 MB'], [10e6, '10 MB'], [2.5e9, '2.5 GB']]) assert.equal(formatSize(n), text);
});
