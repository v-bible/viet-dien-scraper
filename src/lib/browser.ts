import type {
  BrowserContext,
  Page,
  Response as PageResponse,
} from 'patchright'
import { Buffer } from 'node:buffer'
import { delay } from 'es-toolkit'
import { chromium } from 'patchright'
import {
  BASE_URL,
  BROWSER_PROFILE_DIR,
  CHALLENGE_TIMEOUT_MS,
  READER_RESPONSE_TIMEOUT_MS,
  WARMUP_PATH,
} from '@/constants'
import { logger } from '@/logger/logger'

export type ReaderKind = 'image' | 'spatial' | 'translation'

export type ReaderCapture = {
  /** Status of the reader page itself; 0 if navigation failed */
  navStatus: number
  /** Responses the page fired on its own, by kind; a kind that never fired is absent */
  responses: Partial<Record<ReaderKind, Response>>
  urls: Partial<Record<ReaderKind, string>>
}

export type BrowserClient = {
  /** Opens /read/<book>/<page> and captures the requests the page itself makes */
  loadReader: (
    bookId: string,
    page: number,
    imageId: string,
  ) => Promise<ReaderCapture>
  /** Same-origin GET through Chromium's own network stack (cookies, TLS, headers) */
  fetch: (url: string) => Promise<Response>
  close: () => Promise<void>
}

type PageFetchResult = {
  status: number
  statusText: string
  contentType: string
  base64: string
}

/** Runs inside the page: fetch, then ship the body back as base64 */
async function pageFetch(url: string): Promise<PageFetchResult> {
  const response = await fetch(url, { credentials: 'include' })
  const bytes = new Uint8Array(await response.arrayBuffer())
  let binary = ''
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000))
  }
  return {
    status: response.status,
    statusText: response.statusText,
    contentType: response.headers.get('content-type') ?? '',
    base64: btoa(binary),
  }
}

async function isChallenge(page: Page): Promise<boolean> {
  const title = await page.title().catch(() => '')
  if (/just a moment|attention required|verify you are human/i.test(title)) {
    return true
  }
  return (
    (await page
      .locator('iframe[src*="challenges.cloudflare.com"]')
      .count()
      .catch(() => 0)) > 0
  )
}

/** Opens the URL; if Cloudflare shows a challenge, waits for it to be solved in the window */
async function gotoPassingChallenge(page: Page, url: string): Promise<number> {
  let response = await page.goto(url, { waitUntil: 'load' }).catch(() => null)

  if (await isChallenge(page)) {
    logger.warn(
      `Cloudflare challenge at ${url}; solve it in the browser window (waiting up to ${CHALLENGE_TIMEOUT_MS / 1000}s)`,
    )
    const deadline = Date.now() + CHALLENGE_TIMEOUT_MS
    while (Date.now() < deadline && (await isChallenge(page))) {
      await delay(1000)
    }
    // The solved challenge redirects on its own; load once more to read the real status
    response = await page.goto(url, { waitUntil: 'load' }).catch(() => null)
  }

  return response?.status() ?? 0
}

async function warmUp(page: Page) {
  const status = await gotoPassingChallenge(page, `${BASE_URL}${WARMUP_PATH}`)
  if (status === 0 || status >= 400) {
    throw new Error(
      `HTTP ${status} when opening ${BASE_URL}${WARMUP_PATH} in the browser; the Cloudflare challenge was not solved`,
    )
  }
}

function readerMatchers(
  bookId: string,
  page: number,
  imageId: string,
): Record<ReaderKind, (pathname: string) => boolean> {
  const image = new RegExp(`^/img/[^/]+/page_${imageId}\\.webp$`)
  return {
    image: pathname => image.test(pathname),
    spatial: pathname => pathname === `/spatial/${bookId}/${page}.json`,
    translation: pathname => pathname === `/translation/${bookId}/${page}`,
  }
}

async function openBrowser(
  options: { headed?: boolean } = {},
): Promise<BrowserClient> {
  // Patchright advises real Chrome, a persistent profile, and no custom user agent or viewport.
  // The profile keeps the Cloudflare clearance cookie between runs.
  const context: BrowserContext = await chromium.launchPersistentContext(
    BROWSER_PROFILE_DIR,
    {
      channel: 'chrome',
      headless: !options.headed,
      viewport: null,
    },
  )
  const close = async () => {
    await context.close()
  }

  try {
    const page = context.pages()[0] ?? (await context.newPage())
    // A real page load first, so every later request is same-origin with site cookies
    await warmUp(page)

    return {
      async loadReader(bookId, pageNumber, imageId) {
        const matchers = readerMatchers(bookId, pageNumber, imageId)
        const seen: Partial<Record<ReaderKind, PageResponse>> = {}
        const onResponse = (response: PageResponse) => {
          const { pathname } = new URL(response.url())
          for (const kind of Object.keys(matchers) as ReaderKind[]) {
            if (seen[kind] === undefined && matchers[kind](pathname)) {
              seen[kind] = response
            }
          }
        }

        page.on('response', onResponse)
        let navStatus = 0
        try {
          navStatus = await gotoPassingChallenge(
            page,
            `${BASE_URL}/read/${bookId}/${pageNumber}`,
          )

          // A missing page never fires its requests, so only wait for pages that loaded
          const deadline = Date.now() + READER_RESPONSE_TIMEOUT_MS
          if (navStatus > 0 && navStatus < 400) {
            while (Date.now() < deadline && Object.keys(seen).length < 3) {
              await delay(100)
            }
          }
        }
        finally {
          page.off('response', onResponse)
        }

        const capture: ReaderCapture = { navStatus, responses: {}, urls: {} }
        for (const kind of Object.keys(seen) as ReaderKind[]) {
          const response = seen[kind]!
          const body = [204, 205, 304].includes(response.status())
            ? null
            : await response.body().catch(() => undefined)
          // No body means the browser dropped it; treat the request as not observed
          if (body !== undefined) {
            capture.responses[kind] = new Response(body, {
              status: response.status(),
            })
            capture.urls[kind] = response.url()
          }
        }
        return capture
      },
      async fetch(url) {
        const result = await page.evaluate(pageFetch, url)
        return new Response(
          // 204, 205 and 304 must not carry a body
          [204, 205, 304].includes(result.status)
            ? null
            : Buffer.from(result.base64, 'base64'),
          {
            status: result.status,
            statusText: result.statusText,
            headers: { 'content-type': result.contentType },
          },
        )
      },
      close,
    }
  }
  catch (error) {
    await close()
    throw error
  }
}

export { openBrowser }
