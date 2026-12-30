/** Creation modes accepted by typed callers and by parsers of external input. */
import { expect, expectTypeOf, it } from 'vitest'
import { isFsCreateMode, type FsCreateMode, type FsWriteOptions } from '@deepseek-ai/dsh-fs'

it('accepts exactly the nine ordinary permission bits', () => {
  expectTypeOf<FsWriteOptions['createMode']>().toEqualTypeOf<FsCreateMode>()
  expectTypeOf<0o000 | 0o640 | 0o755 | 0o777>().toExtend<FsCreateMode>()
  expectTypeOf<-1>().not.toExtend<FsCreateMode>()
  expectTypeOf<0.5>().not.toExtend<FsCreateMode>()
  expectTypeOf<0o1000>().not.toExtend<FsCreateMode>()
  expectTypeOf<number>().not.toExtend<FsCreateMode>()

  for (let mode = 0; mode <= 0o777; mode++) expect(isFsCreateMode(mode)).toBe(true)
  for (const mode of [-1, 0.5, 0o1000, 0o4755, NaN, Infinity, '0644', null]) {
    expect(isFsCreateMode(mode)).toBe(false)
  }
})
