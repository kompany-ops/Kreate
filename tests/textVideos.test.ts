import { describe, expect, it } from 'vitest'
import { cleanTextLines, cleanTextShots, emphasisMatches, musicFileName, nextTextCode, openverseTracks, parseTextLines, parseTextShots, trackLength } from '../shared/utils/textVideos'

describe('text lines', () => {
  it('cleans lines: trims, drops blanks, keeps only emphasis found in its line', () => {
    expect(cleanTextLines([
      { text: '  Stop   scrolling ', role: 'hook', emphasis: ['stop', 'nowhere'] },
      { text: '   ' },
      { text: 'Try this', hold: 2.5 }
    ])).toEqual([
      { text: 'Stop scrolling', role: 'hook', emphasis: ['stop'] },
      { text: 'Try this', hold: 2.5 }
    ])
  })
  it('refuses no lines, too many and a bad hold', () => {
    expect(() => cleanTextLines([{ text: ' ' }])).toThrow('at least one line')
    expect(() => cleanTextLines(Array.from({ length: 21 }, () => ({ text: 'x' })))).toThrow('At most 20')
    expect(() => cleanTextLines([{ text: 'x', hold: 0 }])).toThrow('hold')
  })
  it('matches emphasis as whole words, ignoring case', () => {
    expect(emphasisMatches('Stop scrolling now', 'STOP')).toBe(true)
    expect(emphasisMatches('Stop scrolling now', 'scroll')).toBe(false)
    expect(emphasisMatches('Stop scrolling now', 'scrolling now')).toBe(true)
    expect(emphasisMatches('Price: $20 (today)', '$20')).toBe(true)
  })
  it('parses stored lines without throwing', () => {
    expect(parseTextLines([{ text: 'a', role: 'vo', hold: -1, emphasis: ['a', 3] }, 'junk', { text: '' }])).toEqual([{ text: 'a', emphasis: ['a'] }])
    expect(parseTextLines(null)).toEqual([])
  })
})

describe('text format shots', () => {
  it('cleans shots and defaults the kind to clip', () => {
    expect(cleanTextShots([{ description: ' pan ', kind: 'still', seconds: 3 }, { description: 'hero' }, { description: '' }]))
      .toEqual([{ description: 'pan', kind: 'still', seconds: 3 }, { description: 'hero', kind: 'clip' }])
    expect(() => cleanTextShots([])).toThrow('at least one shot')
    expect(() => cleanTextShots([{ description: 'a', seconds: 61 }])).toThrow('seconds')
  })
  it('parses stored shots without throwing', () => {
    expect(parseTextShots([{ description: 'a', kind: 'gif', seconds: 0 }])).toEqual([{ description: 'a', kind: 'clip' }])
  })
})

describe('codes and names', () => {
  it('gives the next free code per prefix', () => {
    expect(nextTextCode('T', ['T01', 'T07', 'TF09'])).toBe('T08')
    expect(nextTextCode('TF', ['T01', 'TF09'])).toBe('TF10')
    expect(nextTextCode('TF', [])).toBe('TF01')
  })
  it('names music files', () => {
    expect(musicFileName('Chill Lo-Fi Beat!', 'af2267a7-9f25', 'MP3')).toBe('chill-lo-fi-beat-af2267a7.mp3')
    expect(trackLength(65.4)).toBe('1:05')
  })
})

describe('Openverse results', () => {
  const result = (fields: Record<string, unknown>) => ({
    id: 'af2267a7-9f25-46b4-b5a2-4faf5a1c7c49',
    title: 'Upbeat loop',
    creator: 'someone',
    url: 'https://cdn.freesound.org/previews/1/1-hq.mp3',
    foreign_landing_url: 'https://freesound.org/people/someone/sounds/1',
    license: 'cc0',
    license_url: 'https://creativecommons.org/publicdomain/zero/1.0/',
    duration: 57640,
    filetype: 'mp3',
    provider: 'freesound',
    ...fields
  })
  it('keeps CC0 and public domain tracks long enough for a video, in seconds', () => {
    const [track] = openverseTracks({ results: [result({})] })
    expect(track).toMatchObject({ title: 'Upbeat loop', artist: 'someone', licence: 'cc0', duration: 57.6, provider: 'freesound' })
    expect(openverseTracks({ results: [result({ license: 'pdm', license_url: '' })] })[0]!.licence_url).toBe('https://creativecommons.org/publicdomain/mark/1.0/')
  })
  it('drops attribution licences, short clips, mature ones and anything without a file or page', () => {
    expect(openverseTracks({
      results: [
        result({ license: 'by' }),
        result({ license: 'by-nc' }),
        result({ duration: 4000 }),
        result({ mature: true }),
        result({ url: 'http://insecure/a.mp3' }),
        result({ foreign_landing_url: null }),
        'junk'
      ]
    })).toEqual([])
    expect(openverseTracks(null)).toEqual([])
  })
})
