import type { Row } from '#shared/types/models'

/**
 * Plays music library tracks in the app (Joe, 2026-12-11: never a new window): one at a time,
 * streamed straight from Dropbox by a temporary link (kept for the page's life; Dropbox keeps one
 * working about four hours, so a failed play fetches a fresh one next time). Stops when the
 * component using it goes away.
 */
export function useSongPlayer() {
  const toast = useToast()
  const audio = shallowRef<HTMLAudioElement | null>(null)
  const playing = ref<string | null>(null)
  const loading = ref<string | null>(null)
  const links = new Map<string, string>()

  function stop() {
    audio.value?.pause()
    playing.value = null
  }
  async function toggle(track: Pick<Row<'music_tracks'>, 'id' | 'title' | 'path'>) {
    if (playing.value === track.id) return stop()
    stop()
    loading.value = track.id
    try {
      let link = links.get(track.id)
      if (!link) {
        link = await dropboxStreamLink(`${await dropboxRoot()}/${track.path}`)
        links.set(track.id, link)
      }
      audio.value ??= new Audio()
      audio.value.src = link
      audio.value.onended = () => { playing.value = null }
      await audio.value.play()
      playing.value = track.id
    } catch {
      links.delete(track.id)
      toast.add({ title: `Couldn't play ${track.title}`, description: 'Check that Dropbox is connected and the file is still there.', color: 'warning' })
    } finally {
      loading.value = null
    }
  }
  onBeforeUnmount(stop)
  return { playing, loading, toggle, stop }
}
