import { describe, expect, it } from 'vitest'
import { canFilmTogether, filmGroupOf, filmTogether } from '../shared/utils/filmGroups'

const shot = (id: string, film_group: string | null = null, extra: { text_format_id?: string | null, still?: boolean, from_library?: boolean } = {}) =>
  ({ id, film_group, text_format_id: null, still: false, from_library: false, ...extra })
let n = 0
const newId = () => `g${++n}`

describe('filming shots together', () => {
  it('only groups shots filmed the same way', () => {
    expect(canFilmTogether(shot('a'), shot('b'))).toBe(true)
    // structured with structured, text with text (across text formats too)
    expect(canFilmTogether(shot('a'), shot('t', null, { text_format_id: 'TF1' }))).toBe(false)
    expect(canFilmTogether(shot('t1', null, { text_format_id: 'TF1' }), shot('t2', null, { text_format_id: 'TF2' }))).toBe(true)
    // stills only with stills, never a library shot, never itself
    expect(canFilmTogether(shot('s1', null, { text_format_id: 'TF1', still: true }), shot('t2', null, { text_format_id: 'TF1' }))).toBe(false)
    expect(canFilmTogether(shot('a'), shot('lib', null, { from_library: true }))).toBe(false)
    expect(canFilmTogether(shot('a'), shot('a'))).toBe(false)
  })

  it('starts a group, adds to it and takes shots out, leaving no group of one', () => {
    n = 0
    const shots = [shot('a'), shot('b'), shot('c'), shot('t', null, { text_format_id: 'TF1' })]
    // a with b and c; t isn't the same kind, so it's left out
    expect(filmTogether(shots, shots[0]!, ['b', 'c', 't'], newId)).toEqual(new Map([['a', 'g1'], ['b', 'g1'], ['c', 'g1']]))

    const grouped = [shot('a', 'g1'), shot('b', 'g1'), shot('c', 'g1')]
    expect(filmGroupOf(grouped, grouped[1]!).map(entry => entry.id)).toEqual(['a', 'b', 'c'])
    // c leaves: a and b stay together
    expect(filmTogether(grouped, grouped[0]!, ['b'], newId)).toEqual(new Map([['c', null]]))
    // a on its own again: b and c stay together
    expect(filmTogether(grouped, grouped[0]!, [], newId)).toEqual(new Map([['a', null]]))

    const pair = [shot('a', 'g1'), shot('b', 'g1')]
    // one of a pair leaving: neither is in a group
    expect(filmTogether(pair, pair[0]!, [], newId)).toEqual(new Map([['a', null], ['b', null]]))
  })

  it('moves a shot from another group, which is left with one, into this one', () => {
    n = 10
    const shots = [shot('a'), shot('b', 'g9'), shot('c', 'g9')]
    expect(filmTogether(shots, shots[0]!, ['b'], newId)).toEqual(new Map([['a', 'g11'], ['b', 'g11'], ['c', null]]))
  })
})
