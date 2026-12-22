// For the gate, which depends on this package and not on zod itself. The full zod would add 90 KB to the 50 KB that
// every page request loads; of zod/mini only the parts used are bundled (17 KB).
export * from 'zod/mini'
