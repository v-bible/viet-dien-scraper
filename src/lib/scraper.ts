import { delay, retry } from 'es-toolkit'
import {
  BASE_URL,
  DELAY_BETWEEN_REQUESTS_MS,
  MAX_RETRY_ATTEMPTS,
} from '@/constants'

type Book = {
  id: string
  startPage: number
  title: string
  originalTitle: string
  translatedPages: number
  totalPages: number
  sourceUrl: string | null
}

async function fetchWithRetry(
  url: string,
  allowNotFound = false,
): Promise<Response> {
  let status = 0

  return retry(async () => {
    const response = await fetch(url)
    status = response.status
    if (!response.ok && !(allowNotFound && status === 404)) {
      throw new Error(`HTTP ${response.status} ${response.statusText} (${url})`)
    }
    return response
  }, {
    retries: MAX_RETRY_ATTEMPTS,
    // Exponential backoff, capped at one minute, to ride out rate limits
    delay: attempts => Math.min(DELAY_BETWEEN_REQUESTS_MS * 2 ** attempts, 60_000),
    // Client errors such as 403 or 404 do not change on retry
    shouldRetry: () => status < 400 || status >= 500 || status === 429,
  })
}

/** Returns null on 404. Waits after each request to stay polite. */
async function fetchOptional(url: string): Promise<Response | null> {
  const response = await fetchWithRetry(url, true)
  await delay(DELAY_BETWEEN_REQUESTS_MS)
  return response.status === 404 ? null : response
}

function decodeEntities(text: string): string {
  return text
    .replaceAll('&quot;', '"')
    .replaceAll('&#34;', '"')
    .replaceAll('&#39;', '\'')
    .replaceAll('&amp;', '&')
    .trim()
}

function parseBookList(html: string): Book[] {
  const books: Book[] = []

  for (const row of html.split('<tr').slice(1)) {
    const link = /href="(?:https:\/\/viet-dien\.com)?\/read\/(\d+)\/(\d+)"/.exec(row)
    const pages = />\s*(\d+)\s*\/\s*(\d+)\s*</.exec(row)
    const title = /<span class="[^"]*font-medium[^"]*">([^<]+)<\/span>/.exec(row)
    if (!link || !pages || !title) {
      continue
    }

    books.push({
      id: link[1]!,
      startPage: Number(link[2]),
      title: decodeEntities(title[1]!).normalize('NFC'),
      originalTitle: decodeEntities(
        /<span class="[^"]*font-serif[^"]*">([^<]+)<\/span>/.exec(row)?.[1] ?? '',
      ),
      translatedPages: Number(pages[1]),
      totalPages: Number(pages[2]),
      sourceUrl: /href="([^"]+)"[^>]*>source/.exec(row)?.[1] ?? null,
    })
  }

  return books
}

async function fetchBookList(): Promise<Book[]> {
  const response = await fetchWithRetry(`${BASE_URL}/translations`)
  const books = parseBookList(await response.text())
  if (books.length === 0) {
    throw new Error('No books found on the translations page; the markup may have changed')
  }
  return books
}

function slugify(title: string): string {
  return title
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replaceAll('đ', 'd')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
}

/** The reader page names the image folder; the title slug is the fallback. */
async function findImageSlug(book: Book): Promise<string> {
  const response = await fetchOptional(`${BASE_URL}/read/${book.id}/${book.startPage}`)
  const match = /\/img\/([^/"'\s?]+)\/page_/.exec((await response?.text()) ?? '')
  return match?.[1] ?? slugify(book.title)
}

export { fetchBookList, fetchOptional, fetchWithRetry, findImageSlug, parseBookList, slugify }
export type { Book }
