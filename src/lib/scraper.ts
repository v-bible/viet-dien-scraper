import type { BrowserClient } from '@/lib/browser'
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
  client: BrowserClient,
  url: string,
  allowNotFound = false,
): Promise<Response> {
  let status = 0

  return retry(
    async () => {
      const response = await client.fetch(url)
      status = response.status
      if (!response.ok && !(allowNotFound && status === 404)) {
        throw new Error(
          `HTTP ${response.status} ${response.statusText} (${url})`,
        )
      }
      return response
    },
    {
      retries: MAX_RETRY_ATTEMPTS,
      // Exponential backoff, capped at one minute, to ride out rate limits
      delay: attempts =>
        Math.min(DELAY_BETWEEN_REQUESTS_MS * 2 ** attempts, 60_000),
      // Client errors such as 403 or 404 do not change on retry
      shouldRetry: () => status < 400 || status >= 500 || status === 429,
    },
  )
}

/** Returns null on 404. Waits after each request to stay polite. */
async function fetchOptional(
  client: BrowserClient,
  url: string,
): Promise<Response | null> {
  const response = await fetchWithRetry(client, url, true)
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
    const link
      = /href="(?:https:\/\/viet-dien\.com)?\/read\/(\d+)\/(\d+)"/.exec(row)
    const pages = />\s*(\d+)\s*\/\s*(\d+)\s*</.exec(row)
    const title = /<span class="[^"]*font-medium[^"]*">([^<]+)<\/span>/.exec(
      row,
    )
    if (!link || !pages || !title) {
      continue
    }

    books.push({
      id: link[1]!,
      startPage: Number(link[2]),
      title: decodeEntities(title[1]!).normalize('NFC'),
      originalTitle: decodeEntities(
        /<span class="[^"]*font-serif[^"]*">([^<]+)<\/span>/.exec(row)?.[1]
        ?? '',
      ),
      translatedPages: Number(pages[1]),
      totalPages: Number(pages[2]),
      sourceUrl: /href="([^"]+)"[^>]*>source/.exec(row)?.[1] ?? null,
    })
  }

  return books
}

async function fetchBookList(client: BrowserClient): Promise<Book[]> {
  const response = await fetchWithRetry(client, `${BASE_URL}/translations`)
  const books = parseBookList(await response.text())
  if (books.length === 0) {
    throw new Error(
      'No books found on the translations page; the markup may have changed',
    )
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

type ReaderPage = {
  image: Response | null
  spatial: Response | null
  translation: Response | null
  /** Image folder seen in the page's own image request, if it fired */
  slug: string | null
}

/**
 * Loads the reader page and keeps the responses the page itself fetched.
 * A request that never fired is fetched directly; null means 404.
 */
async function fetchReaderPage(
  client: BrowserClient,
  book: Book,
  page: number,
  slug: string,
): Promise<ReaderPage> {
  const imageId = String(page).padStart(3, '0')
  let status = 0

  const capture = await retry(
    async () => {
      const result = await client.loadReader(book.id, page, imageId)
      status = result.navStatus
      if (status >= 400 && status !== 404) {
        throw new Error(`HTTP ${status} (${BASE_URL}/read/${book.id}/${page})`)
      }
      return result
    },
    {
      retries: MAX_RETRY_ATTEMPTS,
      delay: attempts =>
        Math.min(DELAY_BETWEEN_REQUESTS_MS * 2 ** attempts, 60_000),
      shouldRetry: () => status < 400 || status >= 500 || status === 429,
    },
  )
  await delay(DELAY_BETWEEN_REQUESTS_MS)

  if (capture.navStatus === 404) {
    return { image: null, spatial: null, translation: null, slug: null }
  }

  const seenSlug
    = /\/img\/([^/]+)\/page_/.exec(capture.urls.image ?? '')?.[1] ?? null
  const fallbackUrls = {
    image: `${BASE_URL}/img/${seenSlug ?? slug}/page_${imageId}.webp`,
    spatial: `${BASE_URL}/spatial/${book.id}/${page}.json`,
    translation: `${BASE_URL}/translation/${book.id}/${page}`,
  }
  const resolve = async (
    kind: keyof typeof fallbackUrls,
  ): Promise<Response | null> => {
    const seen = capture.responses[kind]
    if (seen === undefined) {
      return fetchOptional(client, fallbackUrls[kind])
    }
    if (seen.status === 404) {
      return null
    }
    if (!seen.ok) {
      throw new Error(`HTTP ${seen.status} (${capture.urls[kind]})`)
    }
    return seen
  }

  return {
    image: await resolve('image'),
    spatial: await resolve('spatial'),
    translation: await resolve('translation'),
    slug: seenSlug,
  }
}

export {
  fetchBookList,
  fetchOptional,
  fetchReaderPage,
  fetchWithRetry,
  parseBookList,
  slugify,
}
export type { Book, ReaderPage }
