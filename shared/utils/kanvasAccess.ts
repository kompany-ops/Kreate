// Who may use Kanvas, as the licence says (server/utils/license.ts). For now only billing-exempt organisations have it
// (Joe, 2026-12-11), as with Klip; buying it, and trials, come later.

/** how the org has Kanvas */
export type KanvasAccess = 'exempt' | 'none'

/** Kanvas access from the org's Klip access: exempt orgs get Kanvas too, nobody else yet. Pure. */
export const kanvasAccessFor = (klipAccess: string): KanvasAccess => (klipAccess === 'exempt' ? 'exempt' : 'none')
