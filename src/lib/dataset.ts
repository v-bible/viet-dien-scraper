import { groupBy } from 'es-toolkit'
import { PLACEHOLDER, SPATIAL_SCALE } from '@/constants'

/** [char, x0, y0, x1, y1, confidence, candidates?, flag?]; "\n" ends a column */
type SpatialEntry = [string, number, number, number, number, ...unknown[]]

type Segment = {
  id: number
  source_spans: [number, number][]
  punctuated: string
  vi_phonetic?: string
  continues_to_next?: boolean
  continues_from_prev?: boolean
  include_in_translation?: boolean
}

type Translation = {
  segments: Segment[]
}

type LabelBox = {
  transcription: string
  points: [number, number][]
  difficult: boolean
}

type LabelPosition = {
  img_id: string
  box_index: number
  pos: number
  char_box_index: number
}

type Placeholder = {
  /** Offset in the row's ch_txt; undefined if the character is in no row */
  offset?: number
  label: LabelPosition
  original: string
}

type Row = {
  imageName: string
  page: number
  chText: string
  viText: string
  placeholders: Placeholder[]
  continuesToNext: boolean
  continuesFromPrev: boolean
}

type PageData = {
  boxes: LabelBox[]
  charBoxes: LabelBox[]
  rows: Row[]
  unaligned: Placeholder[]
  warnings: string[]
}

type Char = {
  raw: string
  column: number
  /** Code point offset in the page text, as used by source_spans */
  start: number
  rect: [number, number, number, number]
  excluded: boolean
  row?: Row
  offset?: number
}

const codePoints = (text: string) => Array.from(text)

function clean(text: string) {
  return text.replace(/[\s\u{FE00}-\u{FE0F}\u{E0100}-\u{E01EF}]/gu, '').normalize('NFC')
}

const stripPunctuation = (text: string) => clean(text).replace(/\p{P}/gu, '')

function countSyllables(text: string): number {
  return text.split(/[\s\-–—]+/).filter(token => /[\p{L}\p{N}]/u.test(token)).length
}

function toChars(spatial: SpatialEntry[]): Char[] {
  const chars: Char[] = []
  let column = 0
  let start = 0

  for (const [raw, x0, y0, x1, y1] of spatial) {
    if (raw === '\n') {
      column += 1
      continue
    }
    chars.push({ raw, column, start, rect: [x0, y0, x1, y1], excluded: false })
    start += codePoints(raw).length
  }

  return chars
}

/** Replaces OCR characters with the site's corrected text when both align 1-1 */
function applyCorrections(chars: Char[], punctuated: string): boolean {
  const ocr = chars.map(char => char.raw).join('')
  const corrected = codePoints(stripPunctuation(punctuated))
  if (corrected.join('') === stripPunctuation(ocr)) {
    return true
  }
  if (stripPunctuation(ocr) !== clean(ocr) || corrected.length !== codePoints(clean(ocr)).length) {
    return false
  }

  let index = 0
  for (const char of chars) {
    const length = codePoints(clean(char.raw)).length
    char.raw = corrected.slice(index, index + length).join('')
    index += length
  }
  return true
}

function buildPage({
  imageName,
  page,
  width,
  height,
  spatial,
  translation,
  keepPua,
}: {
  imageName: string
  page: number
  width: number
  height: number
  spatial: SpatialEntry[]
  translation: Translation | null
  keepPua: boolean
}): PageData {
  const chars = toChars(spatial)
  const segments = translation?.segments ?? []
  const warnings: string[] = []
  const rows: Row[] = []

  const length = chars.reduce((sum, char) => sum + codePoints(char.raw).length, 0)
  const spanEnd = Math.max(0, ...segments.flatMap(s => s.source_spans.map(([, end]) => end)))
  const spansMatch = spanEnd === length
  if (segments.length > 0 && !spansMatch) {
    warnings.push(
      `page ${page}: source_spans end at ${spanEnd} but OCR has ${length} characters; ch_txt comes from the translation and may differ from Label.txt`,
    )
  }

  const render = (raw: string) => {
    const text = clean(raw)
    return keepPua ? text : text.replace(/\p{Co}/gu, PLACEHOLDER)
  }

  for (const segment of segments) {
    const members = spansMatch
      ? chars.filter(char =>
          segment.source_spans.some(([a, b]) => char.start >= a && char.start < b),
        )
      : []

    if (segment.include_in_translation === false) {
      for (const char of members) {
        char.excluded = true
      }
      continue
    }

    if (spansMatch && !applyCorrections(members, segment.punctuated)) {
      warnings.push(
        `page ${page} segment ${segment.id}: corrected text differs in length from OCR; kept OCR characters`,
      )
    }

    const row: Row = {
      imageName,
      page,
      chText: '',
      viText: (segment.vi_phonetic ?? '').replace(/\s+/g, ' ').trim().normalize('NFC'),
      placeholders: [],
      continuesToNext: segment.continues_to_next ?? false,
      continuesFromPrev: segment.continues_from_prev ?? false,
    }

    if (spansMatch) {
      for (const char of members) {
        char.row = row
        char.offset = codePoints(row.chText).length
        row.chText += render(char.raw)
      }
    }
    else {
      row.chText = render(stripPunctuation(segment.punctuated))
    }

    if (row.chText === '' || row.viText === '') {
      warnings.push(`page ${page} segment ${segment.id}: one side is empty, row dropped`)
      for (const char of members) {
        char.row = undefined
      }
      continue
    }
    rows.push(row)
  }

  const boxes: LabelBox[] = []
  const charBoxes: LabelBox[] = []
  const unaligned: Placeholder[] = []
  let outsideRows = 0

  const toPoints = ([x0, y0, x1, y1]: Char['rect']): [number, number][] => {
    const scale = (value: number, size: number) =>
      Math.min(size, Math.max(0, Math.round((value / SPATIAL_SCALE) * size)))
    const [left, right] = [scale(x0, width), scale(x1, width)]
    const [top, bottom] = [scale(y0, height), scale(y1, height)]
    return [[left, top], [right, top], [right, bottom], [left, bottom]]
  }

  const columns = groupBy(chars.filter(char => !char.excluded), char => char.column)

  for (const members of Object.values(columns)) {
    let transcription = ''

    for (const char of members) {
      const text = render(char.raw)
      if (text === '') {
        continue
      }
      if (segments.length > 0 && spansMatch && !char.row) {
        outsideRows += 1
      }

      const originals = codePoints(clean(char.raw))
      codePoints(text).forEach((value, index) => {
        if (value !== PLACEHOLDER || originals[index] === PLACEHOLDER) {
          return
        }
        const placeholder: Placeholder = {
          label: {
            img_id: imageName,
            box_index: boxes.length,
            pos: codePoints(transcription).length + index,
            char_box_index: charBoxes.length,
          },
          original: originals[index]!,
        }
        if (char.row) {
          char.row.placeholders.push({ ...placeholder, offset: char.offset! + index })
        }
        else {
          unaligned.push(placeholder)
        }
      })

      transcription += text
      charBoxes.push({ transcription: text, points: toPoints(char.rect), difficult: false })
    }

    if (transcription === '') {
      continue
    }

    boxes.push({
      transcription,
      points: toPoints([
        Math.min(...members.map(char => char.rect[0])),
        Math.min(...members.map(char => char.rect[1])),
        Math.max(...members.map(char => char.rect[2])),
        Math.max(...members.map(char => char.rect[3])),
      ]),
      difficult: false,
    })
  }

  if (outsideRows > 0) {
    warnings.push(`page ${page}: ${outsideRows} OCR characters are in Label.txt but in no aligned row`)
  }

  return { boxes, charBoxes, rows, unaligned, warnings }
}

/** Joins sentences split by a page break and numbers rows per image */
function alignRows(rows: Row[], warnings: string[]) {
  const merged: Row[] = []

  for (const row of rows) {
    const previous = merged.at(-1)
    if (previous?.continuesToNext && row.continuesFromPrev && row.page === previous.page + 1) {
      const shift = codePoints(previous.chText).length
      previous.placeholders.push(
        ...row.placeholders.map(p => ({ ...p, offset: p.offset! + shift })),
      )
      previous.chText += row.chText
      if (row.viText.includes(previous.viText)) {
        previous.viText = row.viText
      }
      else if (!previous.viText.includes(row.viText)) {
        previous.viText = `${previous.viText} ${row.viText}`
      }
      previous.continuesToNext = row.continuesToNext
      warnings.push(`page ${previous.page}-${row.page}: joined a sentence across the page break, check it`)
      continue
    }
    merged.push({ ...row })
  }

  const counts = new Map<string, number>()

  return merged.map((row) => {
    const index = (counts.get(row.imageName) ?? 0) + 1
    counts.set(row.imageName, index)
    const sentenceId = `${row.imageName.replace(/\.jpg$/, '')}.${index}`

    const chCount = codePoints(stripPunctuation(row.chText)).length
    const viCount = countSyllables(row.viText)
    if (chCount !== viCount) {
      warnings.push(`${sentenceId}: ${chCount} characters but ${viCount} syllables`)
    }

    return { ...row, sentenceId }
  })
}

export { alignRows, buildPage, countSyllables }
export type { LabelBox, PageData, Placeholder, Row, SpatialEntry, Translation }
