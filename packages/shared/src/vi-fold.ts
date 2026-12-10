/**
 * Folds text for accent-insensitive Vietnamese search (D-23): NFD, combining marks removed, đ → d, lower case,
 * runs of whitespace collapsed. "Cài đặt  Máy" → "cai dat may". The hub stores it in `pages.search_text` and the
 * client folds the query the same way.
 */
export function viFold(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').replace(/[đĐ]/g, 'd').toLowerCase().replace(/\s+/g, ' ').trim()
}
