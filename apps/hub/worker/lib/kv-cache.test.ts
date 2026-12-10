import { describeKvCacheContract } from './kv-cache.contract.ts'
import { createMemoryKvCache } from './kv-cache.ts'

describeKvCacheContract('memory', (now) => createMemoryKvCache({ now }))
