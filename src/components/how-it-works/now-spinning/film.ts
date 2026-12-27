/**
 * The Now Spinning film at the top of the chapter.
 *
 * Both files live in the public media bucket (media.morperhaus.org), never in this repo: the film
 * is large, and its frames show album covers. Their names carry a content hash, so a new cut is a
 * new URL. Until the finished film is published, `src` is null and the page leads with the photo instead.
 */
export interface Film {
  src: string
  /** The still shown before it plays. 16:9, like the film. */
  poster: string
  /** As a reader would say it: "1 minute 11 seconds". */
  length: string
}

export const FILM: Film | null = null

/** What happens in the film, for anyone who can't see it. Keep it in step with the final cut. */
export const FILM_IN_WORDS: string[] = [
  'A record plays on a turntable beside a dark TV. The words ask, “Didn’t we see them live?” and then, “And when was that?” The TV lights up, and the film gives its name: “Now Spinning. When we play a record, the TV tells us if we’ve heard that song live.”',
  '“We put a record on.” “Twelve seconds of the song is all it takes.” Now Spinning works out what’s playing, and a cloud of dots gathers into the song’s name: “Hold Me Now”, by Thompson Twins.',
  'Next it looks through our concert archive, drawn as rows of dots from 1984 to 2026. Every dot is a concert one or both of us went to, and this song was played at three of them.',
  'The film visits the three nights: May 12, 1984 and November 2, 1985, both at Irvine Meadows, then September 16, 2026 in Glasgow, with photos from that show. “Still playing it, 42 years later.”',
  '“The TV shows all three nights, with photos from Glasgow.” Beside the cover of Into the Gap, it says we’ve heard this one live 3 times: Glasgow together, and the two Irvine Meadows nights with just one of us there.',
  '“Some we’ve heard live, some we haven’t.” Two other records get their own answers. Social Distortion’s “Ring of Fire”: heard it six times. Jack White’s “Lazaretto”: haven’t seen live yet.',
  'It ends on the name again: “Now Spinning. It comes on whenever we play a record.” Below it: “Now Spinning, part of the Morperhaus Concert Archives.”',
]
