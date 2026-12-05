// Source cards have a fixed viewport, but their full queue is part of the first
// page response. CSS decides how many rows fit; the data layer must not paint a
// short preview and replace it after hydration because that creates a visible
// layout/content jump and one request per card.
export const TRENDS_FULL_ITEMS_PER_SOURCE = 30;

// One stable key retires old multi-hour browser/CDN responses. Never use a
// timestamp here: that would defeat all server-side request coalescing.
export const TRANSLATION_CACHE_REVISION = "2";

// Render two desktop rows initially. Later rows are appended as the reader
// approaches them, so SSR and hydration never build every topic card at once.
export const SOURCE_RENDER_BATCH_SIZE = 8;

// A card's viewport shows about a dozen rows; the rest of its queue is
// added once the page is interactive, so the server sends and the browser
// hydrates a third of the rows and the card still scrolls to the full list.
export const INITIAL_CARD_ROWS = 12;
