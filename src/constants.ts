export const BASE_URL = 'https://viet-dien.com'
export const OUTPUT_BASE_DIR = './output'
export const DEFAULT_TO_PDF = true
export const DEFAULT_IGNORE_COMPLETED = true
export const DEFAULT_OVERWRITE = false
export const DEFAULT_KEEP_PUA = false
// Cloudflare challenges are more likely in headless mode and may need a click
export const DEFAULT_HEADED = true
export const BROWSER_PROFILE_DIR = './.browser-profile'
// How long to wait for a Cloudflare challenge to be solved in the browser window
export const CHALLENGE_TIMEOUT_MS = 180_000

// Page opened once so later requests run same-origin with the site cookies
export const WARMUP_PATH = '/translations'
// How long a reader page may take to fire its image, spatial and translation requests
export const READER_RESPONSE_TIMEOUT_MS = 15_000
export const DELAY_BETWEEN_REQUESTS_MS = 1000
export const MAX_RETRY_ATTEMPTS = 8

export const JPEG_QUALITY = 95
// Spatial box coordinates are normalized to this range on both axes
export const SPATIAL_SCALE = 10_000
// Consecutive missing page images that mark the end of a book
export const MAX_MISSING_PAGES = 3
export const MAX_PAGES = 2000
export const PLACEHOLDER = '〓'
