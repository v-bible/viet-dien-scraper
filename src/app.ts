import { buildApplication, buildCommand } from '@stricli/core'
import { description, version } from '@/../package.json'
import { OUTPUT_BASE_DIR } from '@/constants'

const command = buildCommand({
  loader: async () => import('./impl'),
  parameters: {
    positional: {
      kind: 'array',
      parameter: {
        brief:
          'List of book ids or reader URLs (e.g., "839", "https://viet-dien.com/read/839/1")',
        parse: String,
      },
    },
    flags: {
      outDir: {
        kind: 'parsed',
        brief: `Output directory. Default to "${OUTPUT_BASE_DIR}/<book-name>"`,
        parse: String,
        optional: true,
      },
      all: {
        kind: 'boolean',
        brief: 'Scrape every book listed on the translations page',
        optional: true,
      },
      toPdf: {
        kind: 'boolean',
        brief: 'Convert downloaded images to a single PDF file',
        optional: true,
      },
      ignoreCompleted: {
        kind: 'boolean',
        brief:
          'Skip a book if its CSV, XLSX, and PDF (with --toPdf) already exist',
        optional: true,
      },
      overwrite: {
        kind: 'boolean',
        brief:
          'Download again and rewrite all files, including manual edits to Label.txt, CSV, and XLSX',
        optional: true,
      },
      fromFile: {
        kind: 'parsed',
        brief:
          'Path to a text file containing a list of book ids or reader URLs (one per line)',
        parse: String,
        optional: true,
      },
      name: {
        kind: 'parsed',
        brief: 'Book name used for folder and file names (single book only)',
        parse: String,
        optional: true,
      },
      imageSlug: {
        kind: 'parsed',
        brief:
          'Image path segment in /img/<slug>/, if detection fails (single book only)',
        parse: String,
        optional: true,
      },
      headed: {
        kind: 'boolean',
        brief:
          'Show the browser window (default on). Use --noHeaded to run headless, which Cloudflare is more likely to block',
        optional: true,
      },
      keepPua: {
        kind: 'boolean',
        brief:
          'Keep Private Use Area characters instead of replacing them with 〓',
        optional: true,
      },
    },
  },
  docs: {
    brief: description,
  },
})

export const app = buildApplication(command, {
  name: 'viet-dien-scraper',
  versionInfo: {
    currentVersion: version,
  },
})
