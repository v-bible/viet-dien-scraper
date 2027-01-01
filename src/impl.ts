import type { LocalContext } from '@/context'
import type { BrowserClient } from '@/lib/browser'
import type {
  LabelBox,
  Placeholder,
  Row,
  SpatialEntry,
  Translation,
} from '@/lib/dataset'
import type { Book } from '@/lib/scraper'
import { Buffer } from 'node:buffer'
import { existsSync } from 'node:fs'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { stringify } from 'csv-stringify/sync'
import { PDFDocument } from 'pdf-lib'
import sharp from 'sharp'
import writeXlsxFile from 'write-excel-file/node'
import {
  BASE_URL,
  DEFAULT_HEADED,
  DEFAULT_IGNORE_COMPLETED,
  DEFAULT_KEEP_PUA,
  DEFAULT_OVERWRITE,
  DEFAULT_TO_PDF,
  JPEG_QUALITY,
  MAX_MISSING_PAGES,
  MAX_PAGES,
  OUTPUT_BASE_DIR,
} from '@/constants'
import { openBrowser } from '@/lib/browser'
import { alignRows, buildPage } from '@/lib/dataset'
import { fetchBookList, fetchReaderPage, slugify } from '@/lib/scraper'
import { logger } from '@/logger/logger'

type CommandFlags = {
  outDir?: string
  all?: boolean
  toPdf?: boolean
  ignoreCompleted?: boolean
  overwrite?: boolean
  fromFile?: string
  name?: string
  imageSlug?: string
  keepPua?: boolean
  headed?: boolean
}

type DocumentResult = {
  documentName: string
  errors: string[]
  warnings: string[]
}

type Page = {
  page: number
  imageName: string
  imagePath: string
  spatial: SpatialEntry[] | null
  translation: Translation | null
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

// Rename after writing so an interrupted run leaves no truncated file
async function writeAtomic(filePath: string, data: string | Uint8Array) {
  await writeFile(`${filePath}.part`, data)
  await rename(`${filePath}.part`, filePath)
}

function parseBookId(input: string): string {
  const id = /^(?:https:\/\/viet-dien\.com\/read\/)?(\d+)(?:\/\d+)?\/?$/.exec(
    input,
  )?.[1]
  if (id === undefined) {
    throw new Error(
      `Expected a book id or ${BASE_URL}/read/<id>/<page>, got "${input}"`,
    )
  }
  return id
}

/** Uses the saved file unless overwriting; otherwise saves what the page returned */
async function loadJson<T>(
  response: Response | null,
  filePath: string,
  overwrite: boolean,
): Promise<T | null> {
  if (!overwrite && existsSync(filePath)) {
    return JSON.parse(await readFile(filePath, 'utf-8')) as T
  }
  if (!response) {
    return null
  }
  const data = (await response.json()) as T
  await writeAtomic(filePath, JSON.stringify(data, null, 2))
  return data
}

async function downloadPages(
  client: BrowserClient,
  book: Book,
  slug: string,
  name: string,
  bookDir: string,
  overwrite: boolean,
): Promise<{ pages: Page[], slug: string }> {
  for (const dir of ['ch', 'misc', 'json/spatial', 'json/translation']) {
    await mkdir(path.join(bookDir, dir), { recursive: true })
  }

  const pages: Page[] = []
  let missing = 0
  let currentSlug = slug

  for (let page = 1; page <= MAX_PAGES; page += 1) {
    if (missing >= MAX_MISSING_PAGES && page > book.startPage) {
      break
    }

    const id = String(page).padStart(3, '0')
    const imageName = `${name}.${id}.jpg`
    const chPath = path.join(bookDir, 'ch', imageName)
    const miscPath = path.join(bookDir, 'misc', imageName)
    const spatialPath = path.join(bookDir, 'json/spatial', `${id}.json`)
    const translationPath = path.join(
      bookDir,
      'json/translation',
      `${id}.json`,
    )
    const existing = [chPath, miscPath].find(file => existsSync(file))

    // Open the reader page only when something is missing on disk
    const needsPage
      = overwrite
        || existing === undefined
        || !existsSync(spatialPath)
        || !existsSync(translationPath)
    const reader = needsPage
      ? await fetchReaderPage(client, book, page, currentSlug)
      : null
    currentSlug = reader?.slug ?? currentSlug

    let image: Buffer | null = null
    if (existing === undefined || overwrite) {
      if (!reader?.image) {
        missing += 1
        continue
      }
      image = await sharp(Buffer.from(await reader.image.arrayBuffer()))
        .jpeg({ quality: JPEG_QUALITY })
        .toBuffer()
      logger.info(`Captured ${BASE_URL}/read/${book.id}/${page}`)
    }
    missing = 0

    const spatial = await loadJson<SpatialEntry[]>(
      reader?.spatial ?? null,
      spatialPath,
      overwrite,
    )
    const translation = await loadJson<Translation>(
      reader?.translation ?? null,
      translationPath,
      overwrite,
    )

    const imagePath = spatial ? chPath : miscPath
    if (image) {
      await writeAtomic(imagePath, image)
    }
    else if (existing !== undefined && existing !== imagePath) {
      await rename(existing, imagePath)
    }

    pages.push({ page, imageName, imagePath, spatial, translation })
  }

  return { pages, slug: currentSlug }
}

async function writeDataset(
  pages: Page[],
  name: string,
  bookDir: string,
  overwrite: boolean,
  keepPua: boolean,
  warnings: string[],
) {
  const labels: Record<'Label' | 'Label_char', string[]> = {
    Label: [],
    Label_char: [],
  }
  const states: string[] = []
  const rows: Row[] = []
  const unaligned: Placeholder[] = []

  for (const page of pages) {
    if (!page.spatial) {
      warnings.push(`page ${page.page}: no OCR data, image saved to misc/`)
      continue
    }
    if (!page.translation) {
      warnings.push(`page ${page.page}: no translation`)
    }

    const { width, height } = await sharp(page.imagePath).metadata()
    const data = buildPage({
      imageName: page.imageName,
      page: page.page,
      width,
      height,
      spatial: page.spatial,
      translation: page.translation,
      keepPua,
    })
    const key = `ch/${page.imageName}`
    const line = (boxes: LabelBox[]) => `${key}\t${JSON.stringify(boxes)}\n`

    labels.Label.push(line(data.boxes))
    labels.Label_char.push(line(data.charBoxes))
    states.push(`${key}\t1\n`)
    rows.push(...data.rows)
    unaligned.push(...data.unaligned)
    warnings.push(...data.warnings)
  }

  if (pages.some((page, index) => page.page !== index + 1)) {
    warnings.push(
      'some page images are missing: image numbers differ from PDF page numbers',
    )
  }

  const aligned = alignRows(rows, warnings)

  const write = async (file: string, content: () => string) => {
    const filePath = path.join(bookDir, file)
    if (overwrite || !existsSync(filePath)) {
      await writeAtomic(filePath, content())
      logger.info(`Saved ${filePath}`)
    }
  }

  await write('ch/Label.txt', () => labels.Label.join(''))
  await write('ch/fileState.txt', () => states.join(''))
  await write('ch/Label_char.txt', () => labels.Label_char.join(''))
  await write('ch/fileState_char.txt', () => states.join(''))

  const placeholders = [
    ...aligned.flatMap(row =>
      row.placeholders.map(({ offset, label, original }) => ({
        label,
        align: { sentence_id: row.sentenceId, pos: offset! },
        original,
      })),
    ),
    ...unaligned.map(({ label, original }) => ({
      label,
      align: null,
      original,
    })),
  ]
  if (placeholders.length > 0) {
    await write(`${name}_placeholder_map.json`, () =>
      JSON.stringify(
        {
          placeholders: placeholders.map(({ label, align, original }) => ({
            label,
            align,
            unicode: null,
            ids: null,
            note: `PUA U+${original.codePointAt(0)!.toString(16).toUpperCase()} in viet-dien OCR`,
          })),
        },
        null,
        2,
      ))
  }

  const table = [
    ['img_id', 'sentence_id', 'ch_txt', 'vi_txt', 'text_diff'],
    // "null" marks a row that has not been compared yet
    ...aligned.map(row => [
      row.imageName,
      row.sentenceId,
      row.chText,
      row.viText,
      'null',
    ]),
  ]

  await write(`${name}.csv`, () => stringify(table, { bom: true }))

  const xlsxPath = path.join(bookDir, `${name}.xlsx`)
  if (overwrite || !existsSync(xlsxPath)) {
    await writeXlsxFile(
      table.map(row => row.map(value => ({ value, type: String }))),
      {
        columns: [
          { width: 36 },
          { width: 38 },
          { width: 40 },
          { width: 70 },
          { width: 12 },
        ],
      },
    ).toFile(`${xlsxPath}.part`)
    await rename(`${xlsxPath}.part`, xlsxPath)
    logger.info(`Saved ${xlsxPath}`)
  }
}

async function writePdf(pages: Page[], pdfPath: string) {
  const pdfDoc = await PDFDocument.create()

  for (const { imagePath } of pages) {
    const image = await pdfDoc.embedJpg(await readFile(imagePath))
    const page = pdfDoc.addPage([image.width, image.height])
    page.drawImage(image, {
      x: 0,
      y: 0,
      width: image.width,
      height: image.height,
    })
  }

  await writeAtomic(pdfPath, await pdfDoc.save())
  logger.info(`PDF saved to ${pdfPath}`)
}

export default async function (
  this: LocalContext,
  flags: CommandFlags,
  ...inputs: string[]
): Promise<void> {
  const outDirFlag = flags.outDir ?? OUTPUT_BASE_DIR
  const toPdfFlag = flags.toPdf ?? DEFAULT_TO_PDF
  const ignoreCompletedFlag = flags.ignoreCompleted ?? DEFAULT_IGNORE_COMPLETED
  const overwriteFlag = flags.overwrite ?? DEFAULT_OVERWRITE
  const keepPuaFlag = flags.keepPua ?? DEFAULT_KEEP_PUA
  const fromFileFlag = flags.fromFile

  let bookInputs = inputs

  if (fromFileFlag !== undefined) {
    try {
      const fileContent = await readFile(fromFileFlag, 'utf-8')
      const inputsFromFile = fileContent
        .split('\n')
        .map(line => line.trim())
        .filter(line => line.length > 0)
      bookInputs = [...bookInputs, ...inputsFromFile]
    }
    catch (error) {
      logger.error(
        `Error reading from file ${fromFileFlag}: ${getErrorMessage(error)}`,
      )
      throw error
    }
  }

  if (bookInputs.length === 0 && !flags.all) {
    logger.error('No book ids provided.')
    throw new Error('No book ids provided.')
  }

  const client = await openBrowser({ headed: flags.headed ?? DEFAULT_HEADED })

  try {
    const books = await fetchBookList(client)
    const ids = [
      ...new Set(
        flags.all ? books.map(book => book.id) : bookInputs.map(parseBookId),
      ),
    ]

    if (
      ids.length > 1
      && (flags.name !== undefined || flags.imageSlug !== undefined)
    ) {
      throw new Error('--name and --imageSlug only work with a single book.')
    }

    await mkdir(outDirFlag, { recursive: true })

    const processDocument = async (id: string): Promise<DocumentResult> => {
      const errors: string[] = []
      const warnings: string[] = []
      let documentName = id

      try {
        const book = books.find(item => item.id === id)
        if (!book) {
          throw new Error(
            `Book ${id} is not listed on ${BASE_URL}/translations`,
          )
        }

        documentName = (flags.name ?? book.title)
          .replace(/[/\\:*?"<>|]/g, ' ')
          .trim()
        const bookDir = path.join(outDirFlag, documentName)
        const pdfPath = path.join(bookDir, `${documentName}.pdf`)
        const required = [
          path.join(bookDir, `${documentName}.csv`),
          path.join(bookDir, `${documentName}.xlsx`),
          ...(toPdfFlag ? [pdfPath] : []),
        ]

        if (
          ignoreCompletedFlag
          && !overwriteFlag
          && required.every(file => existsSync(file))
        ) {
          logger.info(`${documentName} is already complete, skipping.`)
          return { documentName, errors, warnings }
        }

        const { pages, slug } = await downloadPages(
          client,
          book,
          flags.imageSlug ?? slugify(book.title),
          documentName,
          bookDir,
          overwriteFlag,
        )

        if (pages.length === 0) {
          throw new Error(
            `No page images under /img/${slug}/; set --imageSlug`,
          )
        }
        const translated = pages.filter(page => page.translation).length
        if (translated < book.translatedPages) {
          throw new Error(
            `Got ${translated}/${book.translatedPages} translated pages; run again to retry`,
          )
        }

        await writeAtomic(
          path.join(bookDir, 'manifest.json'),
          JSON.stringify(
            { ...book, imageSlug: slug, pages: pages.length },
            null,
            2,
          ),
        )
        await writeDataset(
          pages,
          documentName,
          bookDir,
          overwriteFlag,
          keepPuaFlag,
          warnings,
        )

        if (toPdfFlag && (overwriteFlag || !existsSync(pdfPath))) {
          await writePdf(pages, pdfPath)
        }
      }
      catch (error) {
        errors.push(getErrorMessage(error))
        logger.error(
          `Error processing ${documentName}: ${getErrorMessage(error)}`,
        )
      }

      return { documentName, errors, warnings }
    }

    const results: DocumentResult[] = []
    for (const id of ids) {
      const result = await processDocument(id)
      results.push(result)
    }

    const failedDocuments = results.filter(
      result => result.errors.length > 0,
    )

    const reportPath = `${outDirFlag}/crawl-report.json`
    await writeFile(
      reportPath,
      JSON.stringify(
        {
          generatedAt: new Date().toISOString(),
          totalDocuments: results.length,
          failedDocuments: failedDocuments.length,
          documents: results,
        },
        null,
        2,
      ),
      'utf-8',
    )
    logger.info(`Crawl report saved to ${reportPath}`)

    if (failedDocuments.length > 0) {
      for (const failed of failedDocuments) {
        logger.error(
          `Failed ${failed.documentName}: ${failed.errors.join(' | ')}`,
        )
      }

      throw new Error(
        `Failed to process ${failedDocuments.length}/${ids.length} documents`,
      )
    }
  }
  finally {
    await client.close()
  }
}
