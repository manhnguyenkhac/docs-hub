import { expect, it } from 'vitest'
import { createFakeContentRepo } from './fake-content-repo.ts'

// The expected ids were made by git itself (`git write-tree` on the same files).
it('gives the same tree ids as git, also where git sorts a folder after a file', async () => {
  const content = createFakeContentRepo()
  await content.push('Hai trang', {
    a: { meta: '{"t":1}', site: 'x', files: { 'site/b/c.js': 'y', 'site/b.js': 'z', 'site/b-c.js': 'k' } },
    'a-b': { meta: '{"t":2}' },
  })
  expect(content.shaAt('pages/a/site')).toBe('617bbb3b4c1845734b2e2b07f85f1772b1913645')
  expect(content.shaAt('pages')).toBe('be0b9eea9727b9d02f16555f72b9d1dbd5971e36')
})
