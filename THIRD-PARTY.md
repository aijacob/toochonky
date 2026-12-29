# Third-party parts

toochonky itself is under the [Apache 2.0 licence](LICENSE). The built web page and the npm package contain these parts, unchanged unless noted. The full texts are in [`licenses/`](licenses).

| Part | What it does here | Licence |
| --- | --- | --- |
| [PDFium](https://pdfium.googlesource.com/pdfium/), built by [EmbedPDF](https://github.com/embedpdf/embed-pdf-viewer) | Draws PDF pages to compare them, opens locked PDFs | [BSD and Apache 2.0](licenses/pdfium.txt), [MIT](licenses/embedpdf.txt) |
| [MozJPEG](https://github.com/mozilla/mozjpeg), built by [jSquash](https://github.com/jamsinclair/jSquash) | Reads and writes JPG | [IJG, BSD and zlib](licenses/mozjpeg.md), [Apache 2.0](licenses/jsquash.txt) |
| [libwebp](https://chromium.googlesource.com/webm/libwebp), built by [jSquash](https://github.com/jamsinclair/jSquash) | Reads and writes WebP | [BSD](licenses/libwebp.md), [Apache 2.0](licenses/jsquash.txt) |
| [libheif](https://github.com/strukturag/libheif) and libde265, built by [libheif-js](https://github.com/catdad-experiments/libheif-js) | Reads HEIC photos | [LGPL 3.0](licenses/libheif-lgpl-3.0.txt) with [GPL 3.0](licenses/gpl-3.0.txt) |
| [Mediabunny](https://github.com/Vanilagy/mediabunny) | Video and sound in the browser | [MPL 2.0](licenses/mediabunny-mpl-2.0.txt) |
| [LAME](https://lame.sourceforge.io), built by Mediabunny | Writes MP3 in the browser | [LGPL](licenses/lame-lgpl.txt), see [the note](licenses/lame.txt) |
| [fflate](https://github.com/101arrowz/fflate) | Unpacks data in the browser | [MIT](licenses/fflate.txt) |
| [Anybody](https://github.com/Etcetera-Type-Co/Anybody) and [Schibsted Grotesk](https://github.com/schibsted/schibsted-grotesk) | The fonts of the web page, cut down to the letters it needs | SIL Open Font License: [Anybody](licenses/anybody-OFL.txt), [Schibsted Grotesk](licenses/schibsted-OFL.txt) |

The exact versions are in [`package.json`](package.json). To use your own build of any of them, for example of the LGPL parts, change the version or the path in [`scripts/build.js`](scripts/build.js) and run `npm run build`. libheif is also a separate file, `codecs/libheif.gz`, that you can replace without building anything.

The command line version uses the [ffmpeg](https://ffmpeg.org) on your computer. It is not included.
