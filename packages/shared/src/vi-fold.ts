/**
 * Folds text for accent-insensitive Vietnamese search (D-23): NFD, combining marks removed, đ → d, lower case,
 * runs of whitespace collapsed. "Cài đặt  Máy" → "cai dat may". The hub stores it in `pages.search_text` and the
 * client folds the query the same way.
 */
export function viFold(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').replace(/[đĐ]/g, 'd').toLowerCase().replace(/\s+/g, ' ').trim()
}

/**
 * Catalog search (D-49): true when every word of `query`, accent-folded, occurs in `searchText` (already folded by
 * the reconcile). "cai dat", "Cài đặt" and "dat cai" all find "Cài đặt máy chủ"; an empty query matches everything.
 */
export function matchesSearch(searchText: string, query: string): boolean {
  const words = viFold(query).split(' ').filter(Boolean)
  return words.every((word) => searchText.includes(word))
}
