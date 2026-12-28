/**
 * The Now Spinning film at the top of the chapter.
 *
 * Both files live in the public media bucket (media.morperhaus.org), never in this repo: the film
 * is large, and its frames show album covers. Their names carry a content hash, so a new cut is a
 * new URL.
 */
export interface Film {
  src: string
  /** The still shown before it plays. 16:9, like the film. */
  poster: string
  /** As a reader would say it: "1 minute 11 seconds". */
  length: string
}

export const FILM: Film = {
  src: 'https://media.morperhaus.org/site/now-spinning-4527fa6e5e97.mp4',
  poster: 'https://media.morperhaus.org/site/now-spinning-75d730d7d3f6.jpg',
  length: '1 minute 17 seconds',
}

/** What happens in the film, for anyone who can't see it. Keep it in step with the final cut. */
export const FILM_IN_WORDS: string[] = [
  'A record plays on a turntable. The words ask, “How many times have we heard this song live?” and then, “Between the two of us.” A TV appears beside the turntable with a glowing ring and dot on its screen, and the film gives its name: “Now Spinning. When we play a record, the TV tells us if we’ve heard that song live.”',
  '“We put a record on.” “Twelve seconds of the song is all it takes.” Now Spinning works out what’s playing, and dots gather into the song’s name: “Hold Me Now”, by Thompson Twins.',
  'Next it looks through our concert archive, drawn as rows of dots from 1984 to 2026. “Every dot is a concert one or both of us went to.” Three of them light up.',
  'The film visits those three nights: May 12, 1984 and November 2, 1985, both at Irvine Meadows, then September 16, 2026 in Glasgow, with photos from that show. “Still playing it, 42 years later.”',
  'The living-room TV has the answer: “Three times, between the two of us. The TV shows each night, with photos from Glasgow.” Beside the cover of Into the Gap, the screen lists Glasgow, where we were together, and the two Irvine Meadows nights, with just one of us there.',
  'It ends on the name again: “Now Spinning. It comes on whenever we play a record.” Below it: “Now Spinning, part of the Morperhaus Concert Archives.”',
]
