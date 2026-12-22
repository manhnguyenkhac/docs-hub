import type { CatalogSearch } from '@docs-hub/shared'

let last: CatalogSearch = {}

/** The catalog keeps its search and filters here, so that "Danh mục" on another screen leads back to the same list. */
export function rememberCatalogSearch(search: CatalogSearch): void {
  last = search
}

export function lastCatalogSearch(): CatalogSearch {
  return last
}
