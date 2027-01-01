<div align="center">

  <h1>viet-dien-scraper</h1>

  <p>
    Viet Dien Scraper
  </p>

</div>

<br />

<!-- Table of Contents -->

## :notebook_with_decorative_cover: Table of Contents

- [About the Project](#star2-about-the-project)
  - [Environment Variables](#key-environment-variables)
- [Getting Started](#toolbox-getting-started)
  - [Prerequisites](#bangbang-prerequisites)
  - [Run Locally](#running-run-locally)
- [Usage](#eyes-usage)
- [Contributing](#wave-contributing)
  - [Code of Conduct](#scroll-code-of-conduct)
- [License](#warning-license)
- [Contact](#handshake-contact)

<!-- About the Project -->

## :star2: About the Project

Crawls the AI-translated books on [viet-dien.com](https://viet-dien.com/translations)
and builds a Hán Nôm / Quốc ngữ parallel dataset for each book.

Output per book:

```
output/<book>/
  ch/<book>.001.jpg ...       page images (converted from WebP)
  ch/Label.txt, fileState.txt             PPOCRLabel, one box per column
  ch/Label_char.txt, fileState_char.txt   PPOCRLabel, one box per character
  misc/                       page images without OCR data
  json/spatial/001.json       box OCR as served
  json/translation/001.json   translation as served
  <book>.csv, <book>.xlsx     aligned rows
  <book>.pdf                  all page images
  <book>_placeholder_map.json  positions of 〓, if any
  manifest.json
output/crawl-report.json      errors and warnings per book
```

Requests go through real Chrome driven by [Patchright](https://github.com/Kaliiiiiiiiii-Vinyzu/patchright)
(a Playwright fork), not Node `fetch`, because plain HTTP clients get `HTTP 403`
from viet-dien.com and headless automation triggers a Cloudflare challenge.

- Google Chrome must be installed.
- The browser window is shown by default. If Cloudflare asks for a check, solve
  it in the window; the scraper waits up to 3 minutes and continues.
- The profile in `./.browser-profile` keeps the Cloudflare cookie, so later runs
  usually skip the check. Delete the folder to start clean.
- `--noHeaded` runs headless, which Cloudflare is more likely to block.

The scraper opens `/translations` once, then loads `/read/<id>/<page>` for every
page and keeps the image, box OCR, and translation responses that the page itself
requests. A request the page did not fire is fetched from the same page as a
fallback. A book whose files are all on disk is not loaded again.

Data rules:

- `ch_txt` is taken from the OCR boxes through `source_spans`, so it matches
  `Label.txt`. No punctuation is added to the Nôm text.
- `vi_txt` is `vi_phonetic` (1-1 transliteration). `vi`, `en`, and `zh` stay in
  `json/translation/`.
- `text_diff` is `null` in every row. Fill it before submitting, and colour the
  XLSX from it.
- Private Use Area characters become `〓`. Use `--keepPua` to keep them. The
  original characters stay in `json/spatial/`.
- `Label.txt`, CSV, and XLSX are not rewritten once they exist, except with
  `--overwrite`, which discards manual edits.
- Check the `warnings` in `crawl-report.json`: sentences joined across pages,
  syllable count mismatches, and characters outside any row.

<!-- Env Variables -->

### :key: Environment Variables

To run this project, you will need to add the following environment variables to
your `.env` file:

- **App configs:**
  - `LOG_LEVEL`: Log level.
  - `LOG_FILE_PATH`: (Optional) File path to save logs. Default to `scraper.log`.

E.g:

```
# .env
LOG_LEVEL=info
```

You can also check out the file `.env.example` to see all required environment
variables.

<!-- Getting Started -->

## :toolbox: Getting Started

<!-- Prerequisites -->

### :bangbang: Prerequisites

- This project uses [pnpm](https://pnpm.io/) as package manager:

  ```bash
  npm install --global pnpm
  ```

  <!-- Run Locally -->

### :running: Run Locally

Clone the project:

```bash
git clone https://github.com/v-bible/viet-dien-scraper.git
```

Go to the project directory:

```bash
cd viet-dien-scraper
```

Install dependencies:

```bash
pnpm install
```

Build the project:

```bash
pnpm build
```

<!-- Usage -->

## :eyes: Usage

```bash
USAGE
  viet-dien-scraper [--outDir value] [--all] [--toPdf] [--ignoreCompleted] [--overwrite] [--fromFile value] [--name value] [--imageSlug value] [--headed] [--keepPua] <args>...
  viet-dien-scraper --help
  viet-dien-scraper --version

Viet Dien Scraper

FLAGS
     [--outDir]                               Output directory. Default to "./output/<book-name>"
     [--all/--noAll]                          Scrape every book listed on the translations page
     [--toPdf/--noToPdf]                      Convert downloaded images to a single PDF file
     [--ignoreCompleted/--noIgnoreCompleted]  Skip a book if its CSV, XLSX, and PDF (with --toPdf) already exist
     [--overwrite/--noOverwrite]              Download again and rewrite all files, including manual edits to Label.txt, CSV, and XLSX
     [--fromFile]                             Path to a text file containing a list of book ids or reader URLs (one per line)
     [--name]                                 Book name used for folder and file names (single book only)
     [--imageSlug]                            Image path segment in /img/<slug>/, if detection fails (single book only)
     [--headed/--noHeaded]                    Show the browser window (default on). Use --noHeaded to run headless, which Cloudflare is more likely to block
     [--keepPua/--noKeepPua]                  Keep Private Use Area characters instead of replacing them with 〓
  -h  --help                                  Print help information and exit
  -v  --version                               Print version information and exit

ARGUMENTS
  args...  List of book ids or reader URLs (e.g., "839", "https://viet-dien.com/read/839/1")
```

**Example**:

```bash
pnpm build && ./dist/cli.mjs 839

pnpm build && ./dist/cli.mjs --outDir ./my-output https://viet-dien.com/read/843/1 838

pnpm build && ./dist/cli.mjs --all
```

<!-- Contributing -->

## :wave: Contributing

<a href="https://github.com/v-bible/viet-dien-scraper/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=v-bible/viet-dien-scraper" alt="contributors" />
</a>

Contributions are always welcome!

Please read the [contribution guidelines](./CONTRIBUTING.md).

<!-- Code of Conduct -->

### :scroll: Code of Conduct

Please read the [Code of Conduct](./CODE_OF_CONDUCT.md).

<!-- License -->

## :warning: License

This project is licensed under the **Creative Commons Attribution-NonCommercial-ShareAlike 4.0 International (CC BY-NC-SA 4.0)** License.

[![License: CC BY-NC-SA 4.0](https://licensebuttons.net/l/by-nc-sa/4.0/88x31.png)](https://creativecommons.org/licenses/by-nc-sa/4.0/).

See the **[LICENSE.md](./LICENSE.md)** file for full details.

<!-- Contact -->

## :handshake: Contact

Duong Vinh - [@duckymomo20012](https://twitter.com/duckymomo20012) -
tienvinh.duong4@gmail.com

Project Link:
[https://github.com/v-bible/viet-dien-scraper](https://github.com/v-bible/viet-dien-scraper).
