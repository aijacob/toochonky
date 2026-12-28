<h1 align="center">
  <a href="https://aijacob.github.io/toochonky/">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="assets/logo-dark.svg">
      <img src="assets/logo.svg" width="380" alt="toochonky, the file compressor that hits an exact size">
    </picture>
  </a>
</h1>

<h3 align="center">Make any file fit the upload limit, and see what made it so big.</h3>

<p align="center">Compress a PDF, PowerPoint, Word or Excel file, photo, GIF or video to the exact size you need.<br>Free, open source, and nothing is uploaded.</p>

<p align="center">
  <a href="https://github.com/aijacob/toochonky/actions/workflows/ci.yml"><img src="https://github.com/aijacob/toochonky/actions/workflows/ci.yml/badge.svg?branch=main" alt="Test status"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache_2.0-3a0519" alt="Apache 2.0 licence"></a>
  <a href="package.json"><img src="https://img.shields.io/badge/runtime_dependencies-0-3a0519" alt="No runtime dependencies"></a>
</p>

<p align="center">
  <a href="https://aijacob.github.io/toochonky/"><b>Open the web app</b></a> &nbsp;|&nbsp;
  <a href="#what-people-use-it-for">What for</a> &nbsp;|&nbsp;
  <a href="#what-it-does-to-your-file">What it does</a> &nbsp;|&nbsp;
  <a href="#command-line">Command line</a> &nbsp;|&nbsp;
  <a href="#stop-saying-file-too-large-on-your-own-site">For your website</a> &nbsp;|&nbsp;
  <a href="#agent-skill">Agent skill</a> &nbsp;|&nbsp;
  <a href="#questions">Questions</a>
</p>

![A 6.61 MB PowerPoint deck is dropped on the page. The number gets narrower as the file shrinks to 963 KB, the page turns green, and a slider compares a photo before and after.](assets/demo.gif)

"File too large. Maximum size: 2 MB." So you try three websites with ads, upload your contract to a stranger, pick "medium compression" and hope.

Type the number instead. toochonky is a free, open source file compressor that works to an exact size, in your browser or in a terminal. It takes a PDF, a PowerPoint, Word or Excel file, a photo, a GIF, a video or a zip, and gives you the same file back, just under the limit. It shows what made the file so big, and compares the result with the original before it tells you that it looks the same.

It all happens on your device. Nothing is uploaded.

## Try it

**In your browser:** [aijacob.github.io/toochonky](https://aijacob.github.io/toochonky/). There are two sample files if you have none at hand. On a phone, add it to your home screen and you can share files to it from any app (Android). After the first use it works without internet.

**In a terminal:**

```bash
npx toochonky deck.pptx 10mb
```

## What people use it for

| You want to | Type this |
| --- | --- |
| Compress a PDF to 100 KB, 200 KB or 1 MB for an upload form | `npx toochonky application.pdf 200kb` |
| Reduce the size of a PowerPoint so it can be emailed | `npx toochonky deck.pptx email` |
| Get a passport photo or signature between 20 and 50 KB | `npx toochonky photo.jpg 20-50kb` |
| Turn an iPhone HEIC photo into a small JPG | `npx toochonky IMG_2041.heic 500kb` |
| Compress a video for Discord | `npx toochonky clip.mp4 discord` |
| Get a GIF under GitHub's 10 MB for a README | `npx toochonky demo.gif github` |
| Find out why a Word, Excel or PDF file is so large | `npx toochonky report.docx` |

The [web app](https://aijacob.github.io/toochonky/) does all of this too: type the size, then drop the file.

## The same page at the same size

A scanned contract has to get below 100 KB. In the middle is the best result a plain JPEG can give at that size. On the right is toochonky.

![Three crops of a scanned contract. The original at 3.76 MB, a plain JPEG at 94 KB with blurry letters and coloured blocks, and toochonky at 94 KB with crisp letters and clean paper.](assets/same-size.png)

It takes the page apart. The writing is kept as sharp black and white with up to 300 dots an inch, and the paper behind it as a small soft picture. Letters are never swapped for similar looking ones, which is [the mistake that once changed numbers on copied pages](https://www.dkriesel.com/en/blog/2013/0802_xerox-workcentres_are_switching_written_numbers_when_scanning).

## What it does to your file

| File | What happens |
| --- | --- |
| PDF | Scans are split into writing and paper. Pictures are resized to how large they are shown. Fonts are cut down to the letters in use. Old versions, thumbnails and app data go. Then the pages are drawn and compared with the original (all of them up to 60 pages, a spread of 60 in longer files) |
| PowerPoint, Word, Excel | Pictures are resized to how large they are shown. Copies of the same picture are stored once, unused leftovers go. Text, charts, animations and formulas are not touched and can still be edited. OpenDocument and EPUB files work too |
| JPG, PNG, WebP, HEIC, BMP | Quality goes down a little first, then the number of pixels. HEIC becomes JPG, because many websites refuse HEIC. Print colours (CMYK) become screen colours for the same reason. Screenshots stay sharp PNGs. Camera details, such as where a photo was taken, are left out |
| GIF | Pixels that barely change are not stored again. Then fewer colours, a smaller picture and fewer frames. Speed and looping stay the same |
| Video and sound | Picture size and frame rate are chosen to suit the limit, so a long clip turns soft instead of blocky. Saved as MP4 or MP3 |
| Zip | Everything inside gets smaller. Names and folders stay the same |

Some websites want a photo *between* two sizes. Type `20-50 KB` and it lands between them.

Try it with the [two sample files](docs/samples):

| Sample | Before | Limit | After | Verdict |
| --- | --- | --- | --- | --- |
| Deck with three photos | 6.61 MB | 1 MB | 967 KB | You will not see a difference |
| Scanned contract, three pages | 3.76 MB | 500 KB | 336 KB | You will not see a difference |
| The same contract | 3.76 MB | 100 KB | 94 KB | Looks the same until you zoom in |

## Command line

Needs Node 20.12 or newer. Video and sound also need [ffmpeg](https://ffmpeg.org). There is nothing else to install.

![The terminal report for a PowerPoint deck. Bars show that pictures take up 6.56 MB, and a list names the slides with the heaviest ones. A second command makes the deck fit 1 MB.](assets/terminal.png)

Leave out the limit to see what makes a file big. Add one to make it fit. Your originals are never changed.

```bash
npx toochonky report.pdf                  # why is it so big?
npx toochonky report.pdf 2mb              # make it fit
npx toochonky passport.jpg 20-50kb        # between two sizes, for upload forms
npx toochonky clip.mov discord            # email, discord, github and visa work as limits
npx toochonky report.pdf slim             # as small as it gets without looking different
npx toochonky photos/ email --together    # one total for a whole folder
```

| Option | What it does |
| --- | --- |
| `--together` | The limit is for all files added up |
| `--to jpg` | Save pictures as `jpg`, `png` or `webp` |
| `--keep` | Never change the file type |
| `--out <folder>` | Save there. Without it, `deck.pptx` becomes `deck-small.pptx` next to the original |
| `--password <word>` | Open a locked PDF. The new file has no password |
| `--anyway` | Shrink a file even if that breaks its digital signature or lifts the author's block on changes |
| `--json` | Output for scripts |

It exits with 0 when everything fits, 1 when something could not get small enough, and 2 when a file could not be read.

## Stop saying "file too large" on your own site

Two lines, and whatever your visitors pick is made to fit in their browser before your form sends it.

```html
<script src="https://cdn.jsdelivr.net/npm/toochonky@1/dist/fit.js"></script>
<input type="file" data-fit="2mb">
```

- Your own `change` listeners only see the file once it fits. If someone presses Send too early, the form waits.
- `accept` is respected: a field that only takes PNG gets a PNG.
- While it works, the input has `data-fit-state="working"`, then `done` or `failed`. A short note appears below it. Style `.toochonky-note`, or add `data-fit-quiet` to hide it.
- The script is 7 KB. The engine loads when someone picks a file that is too big, and not before.
- Keep checking sizes on your server. Anyone can skip a script.

With a bundler or a drop zone, call it yourself:

```js
import { fit } from 'toochonky/browser';

const { file, fits, looks } = await fit(picked, '2mb');   // looks: "You will not see a difference."
```

The engine comes from jsDelivr by default. To host it yourself, copy `node_modules/toochonky/dist` and call `configure({ base: '/toochonky/' })`. If your site has a content security policy, allow `blob:` workers and `wasm-unsafe-eval`.

<details>
<summary>Use it from Node</summary>

```bash
npm install toochonky
```

```js
import { writeFile } from 'node:fs/promises';
import { fit, explain } from 'toochonky';

const why = await explain('deck.pptx');      // why.headline, why.parts, why.big
const r = await fit('deck.pptx', '10mb');    // a path or the bytes
if (r.fits) await writeFile(r.name, r.bytes);
```

Problems that a person can solve arrive as errors with a `code`, such as `locked`, `signed` or `damaged`, and a message you can show.

</details>

## Agent skill

Coding agents hit upload limits too: a demo GIF for a README, a deck for an email, a scan for a form. This teaches them to use it.

```bash
npx skills add aijacob/toochonky
```

## How it finds the right size

1. **Free savings first.** Leftovers, duplicate pictures, unused letters in fonts, loosely packed data. Often that is enough, and nothing you can see has changed.
2. **Measure.** For every picture: how large is it shown, how much detail does it hold, is it a photo, a drawing or a page of writing?
3. **Predict.** Encoding a big picture takes seconds, so small patches of it are encoded instead to predict the size at each quality.
4. **Share.** All pictures share one budget. The gentlest quality that fits everything wins, and what is left over goes to the pictures people see most.
5. **Check.** PDF pages are drawn before and after with the engine inside Chrome, and compared for looks, colour and selectable text. If a page came out wrong, its pictures are treated more carefully and it starts over. If it still looks off, you are told which page to look at.

## Questions

<details>
<summary><b>How do I compress a PDF to 100 KB?</b></summary>

Open the [web app](https://aijacob.github.io/toochonky/), type 100 KB and drop the PDF, or run `npx toochonky file.pdf 100kb`. The three page scan in this repository goes from 3.76 MB to 94 KB. If a file cannot get that small, you get the smallest version it could make, and it tells you so.

</details>

<details>
<summary><b>How do I make a PowerPoint file smaller without losing quality?</b></summary>

Most of a heavy deck is photos with far more pixels than the slide can show. toochonky resizes those to what is visible and leaves text, charts and animations alone, so the deck can still be edited. The sample deck goes from 6.61 MB to 967 KB with no difference you can see.

</details>

<details>
<summary><b>Can I compress confidential files without uploading them?</b></summary>

Yes. Everything runs on your device, in the browser and on the command line. After the first use the web app works with the internet switched off.

</details>

<details>
<summary><b>Will it look worse?</b></summary>

Often not. A phone photo on a slide usually has several times more pixels than a screen can show there, and that goes first. When the limit is so tight that you can see it, the result says so in plain words, and in the web app you can compare both versions with a slider.

</details>

<details>
<summary><b>How is this different from online compressors?</b></summary>

Most of them upload your file and let you choose between low, medium and high. Here you type the number, and the file stays with you. The page's own security policy only lets it load its own parts, and there is no server that could receive a file.

If you like to tune one picture by hand, [Squoosh](https://squoosh.app) is lovely. For long videos, use [HandBrake](https://handbrake.fr).

</details>

<details>
<summary><b>Why does 2 MB come out as 1.99 MB and not 2.09 MB?</b></summary>

Some websites count a megabyte as 1,000,000 bytes and others as 1,048,576. toochonky aims for the smaller one, so the file passes on both.

</details>

<details>
<summary><b>Why is the limit for email 18 MB?</b></summary>

[Gmail](https://support.google.com/mail/answer/6584) and [Outlook.com](https://support.microsoft.com/en-us/office/9e1f02c0-ac68-4e7b-b6fe-7a4075976e42) stop at 25 MB for a message. Files grow by about 37% on their way through email, so 18 MB is the most that arrives.

</details>

<details>
<summary><b>What happens to a signed file?</b></summary>

Any change breaks a digital signature, so it stops and asks you first. If you go ahead, keep the original.

</details>

## How it was tested

69 tests run on every push, on Linux and Windows, and a browser test clicks through the page with real files.

Before the release, the engine also went through public collections of real, odd and deliberately broken files. The task was to get every file down to 40% of its size. Then other programs compared the results with the originals.

| Collection | Result |
| --- | --- |
| 1,134 PDFs from [pdf.js](https://github.com/mozilla/pdf.js) | 155 MB became 75 MB. 1,108 look right next to the original, with all their text. 22 could not be drawn even before, and 4 are too odd to compare: one looks different every time it is drawn. [MuPDF](https://mupdf.com) found no lost link, bookmark, form field, comment or attachment |
| 621 Office files from [Apache POI](https://github.com/apache/poi) | 570 came out right. The others are damaged, locked or not Office files, and it says so. Apart from pictures, thumbnails and the lists that point to them, every part inside is the same byte for byte. Microsoft's [Open XML SDK](https://github.com/dotnet/Open-XML-SDK) found no new errors. 97 were also drawn with LibreOffice before and after: no text lost, softer photos at worst |
| 679 pictures from [Pillow](https://github.com/python-pillow/Pillow) and [pillow_heif](https://github.com/bigcat88/pillow_heif) | Everything it could open came out with the right shape, colours and transparency, checked with Pillow and Chrome. 27 are animated PNG or WebP files, which are not supported yet |

The results have not been opened in Microsoft Office itself. If something looks off there, please [open an issue](https://github.com/aijacob/toochonky/issues).

## What it cannot do

- It cannot shrink videos that sit inside a PowerPoint file, or fonts packed into an Office file. It tells you when they are the problem.
- Old `.doc`, `.xls` and `.ppt` files need to be saved in the new format first. TIFF, camera raw, and animated PNG and WebP files are not supported.
- In the browser, video needs one that can encode H.264, such as Chrome, Edge or Firefox. The command line has no such limit.
- It was tested in Chrome, Firefox and WebKit, the engine inside Safari, but not yet on a real Mac or iPhone. If something is off there, please [open an issue](https://github.com/aijacob/toochonky/issues).
- It judges looks, not meaning. Before you send a tightly squeezed scan, read the small print once.

## Contributing

```bash
npm install
npm test
npm run build                     # writes docs/ and dist/
node test/browser/click.mjs       # clicks through the page, needs Playwright
```

Found a file that comes out wrong, or bigger than it should? That is the most useful bug report there is. Please don't attach private documents, issues are public.

If toochonky got your file through, a star helps the next person find it.

## Licence

[Apache 2.0](LICENSE). Made by [Athul Iyju Jacob](https://athuliyjujacob.com). It stands on the work of others, above all PDFium, MozJPEG, libwebp, libheif and Mediabunny. Their licences are in [THIRD-PARTY.md](THIRD-PARTY.md). The pictures in the samples were rendered for this project.

**Using toochonky in your own project?** If you share it or something built on it, keep the [NOTICE](https://github.com/aijacob/toochonky/blob/main/NOTICE) file with it, as the licence asks. A visible credit is optional and always welcome:

```md
[![Made with toochonky](https://img.shields.io/badge/made_with-toochonky-3a0519)](https://github.com/aijacob/toochonky)
```
