// Filming shots together (Joe, 2026-12-12; migration 20261231000000): b-roll shots stay their own
// shots in the planner, but shots in one film group show on the checklist as one card, and a clip
// added there fills every shot in the group on that channel. Only shots filmed the same way can be
// grouped (the database checks it too): structured videos' shots together, text videos' shots
// together, stills only with stills, never a library shot. Pure: shared by the planner, the
// checklist and the AI connector.

export interface FilmShot {
  id: string
  shoot_id?: string
  film_group: string | null
  text_format_id?: string | null
  still?: boolean | null
  from_library?: boolean | null
}

/** Can these two shots be filmed together? */
export const canFilmTogether = (a: FilmShot, b: FilmShot) =>
  a.id !== b.id && !a.from_library && !b.from_library
  && !!a.text_format_id === !!b.text_format_id && !!a.still === !!b.still

/** The shots filmed with this one (itself included), in the order given. */
export const filmGroupOf = <S extends FilmShot>(shots: S[], shot: S): S[] =>
  shot.film_group ? shots.filter(other => other.film_group === shot.film_group) : [shot]

/**
 * Film `shot` together with exactly `withIds` (none: on its own again). A shot picked from another
 * group moves into this one; a group left with one shot is no group. Returns the shots whose
 * film_group changes, and to what.
 */
export function filmTogether<S extends FilmShot>(shots: S[], shot: S, withIds: string[], newId: () => string): Map<string, string | null> {
  const wanted = shots.filter(other => withIds.includes(other.id) && canFilmTogether(shot, other))
  const next = new Map(shots.map(entry => [entry.id, entry.film_group]))
  const current = filmGroupOf(shots, shot).filter(other => other.id !== shot.id)
  if (!wanted.length) {
    // on its own again: the others stay together
    next.set(shot.id, null)
  } else {
    const group = shot.film_group ?? newId()
    for (const entry of [shot, ...wanted]) next.set(entry.id, group)
    // the shots it was with and no longer is come out
    for (const other of current) if (!wanted.some(entry => entry.id === other.id)) next.set(other.id, null)
  }
  // a group with one shot left in it is no group
  const sizes = new Map<string, number>()
  for (const group of next.values()) if (group) sizes.set(group, (sizes.get(group) ?? 0) + 1)
  for (const [id, group] of next) if (group && sizes.get(group) === 1) next.set(id, null)
  return new Map([...next].filter(([id, group]) => shots.find(entry => entry.id === id)!.film_group !== group))
}
