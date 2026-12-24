import type { AccessKind, ApiTokenScope, VersionSource } from '@docs-hub/db'
import type { AccessLogKind, CatalogVersionSource, TokenScope } from '@docs-hub/shared'

// The shared contracts repeat enums of @docs-hub/db so the SPA does not import the database package. This file only
// fails to compile when they drift apart (the catalog's own enums are checked in routes/pages.ts).
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false
type Expect<T extends true> = T
export type ContractEnumsMatchDb = [
  Expect<Same<TokenScope, ApiTokenScope>>,
  Expect<Same<CatalogVersionSource, VersionSource>>,
  Expect<Same<AccessLogKind, AccessKind>>,
]
