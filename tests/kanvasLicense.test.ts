import { describe, expect, it } from 'vitest'
import { kanvasAccessFor } from '../shared/utils/kanvasAccess'

describe('Kanvas access in the licence', () => {
  it('is for billing-exempt organisations only, for now', () => {
    expect(kanvasAccessFor('exempt')).toBe('exempt')
    for (const klip of ['purchased', 'trial', 'included', 'seat', 'none'] as const) expect(kanvasAccessFor(klip)).toBe('none')
  })
})
