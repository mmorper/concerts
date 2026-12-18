/**
 * Canonical payload, provenance and tags (#329, #327).
 *
 * The tag tests carry the most weight here. "Detector tags never publish" is a
 * rule the spec states three times, and `#full-circle` on a public timeline is
 * both meaningless to a reader and an instant tell that a machine wrote the
 * post — so it is asserted rather than assumed.
 */

import { describe, it, expect } from "vitest";
import { buildPayload, resolveAnchorConcert, cardAlt, cardConcert, hookOffCard, SITE_URL } from "../../scripts/syndication/payload.ts";
import { classifyImageUrl } from "../../scripts/syndication/provenance.ts";
import { entityTags, tagsForChannel, toHashtag } from "../../scripts/syndication/tags.ts";
import { isPublishableTier } from "../../scripts/syndication/types.ts";
import { withUtm } from "../../scripts/syndication/utm.ts";
import { CAPTION_MAX, HOOK_MAX } from "../../scripts/syndication/budgets.ts";
import type { Concert } from "../../src/types/concert.ts";
import type { LinerNotesPost } from "../../src/types/liner-notes.ts";

const CONCERT = {
  id: "concert-1",
  date: "1986-07-31",
  headliner: "The Art of Noise",
  headlinerNormalized: "the-art-of-noise",
  openers: [],
  venue: "Pacific Amphitheatre",
  venueNormalized: "pacific-amphitheatre",
  city: "Costa Mesa",
  state: "California",
  year: 1986,
} as unknown as Concert;

function post(overrides: Partial<LinerNotesPost> = {}): LinerNotesPost {
  return {
    id: "note",
    slug: "forty-years-since-the-art-of-noise",
    category: "cultural",
    temporality: "evergreen",
    headline: "July 31: 40 Years Since The Art of Noise",
    prose: "Prose.",
    image: {
      url: "https://r2.theaudiodb.com/images/media/artist/thumb/x.jpg",
      alt: "The Art of Noise",
      source: "artist",
    },
    artists: ["the-art-of-noise"],
    venues: ["pacific-amphitheatre"],
    years: [1986],
    // Detector taxonomy. It must never reach a payload.
    tags: ["#calendar-anniversary", "#full-circle"],
    deepLinks: [],
    relatedSlugs: [],
    score: 40,
    detector: "calendar-anniversary",
    publishedAt: "2026-07-31T00:00:00.000Z",
    social: {
      hook: "Forty years to the day, in the same amphitheatre.",
      caption: "I was seventeen and I have been coming back to this room ever since.",
      authoredAt: "2026-07-31T00:00:00.000Z",
    },
    ...overrides,
  } as LinerNotesPost;
}

const sources = {
  concerts: [CONCERT],
  artistsMetadata: { "the-art-of-noise": { name: "The Art of Noise" } },
  // `state` carries the region the card prints after the city — "Costa Mesa, CA".
  venuesMetadata: {
    "pacific-amphitheatre": { name: "Pacific Amphitheatre", city: "Costa Mesa", state: "California" },
  },
  cardExists: () => true,
};

describe("provenance", () => {
  it.each([
    ["https://coverartarchive.org/release-group/x/front-500.jpg", 2, "cover-art"],
    ["https://is1-ssl.mzstatic.com/image/thumb/x/600x600bb.jpg", 2, "album-itunes"],
    ["https://r2.theaudiodb.com/images/media/artist/thumb/x.jpg", 2, "artist-audiodb"],
    ["https://e-cdns-images.dzcdn.net/images/artist/x.jpg", 2, "artist-deezer"],
    ["https://places.googleapis.com/v1/photo/x", 2, "venue-places"],
    ["https://upload.wikimedia.org/wikipedia/commons/x.jpg", 2, "wikimedia"],
    // The path #340's media-index schema names. Classified before that work
    // lands, so real photography is never mistaken for the generic fallback.
    ["/images/shows/2026-07-31-nile-rodgers-01.jpg", 1, "personal"],
    ["/images/personal/nile-rodgers-2026.jpg", 1, "personal"],
    ["/images/generative/constellation.png", 3, "generative"],
    ["/images/material/ticket-stub.png", 3, "material"],
    ["/images/venues/fallback-active.jpg", 3, "site-fallback"],
  ])("classifies %s as tier %i / %s", (url, tier, source) => {
    expect(classifyImageUrl(url)).toEqual({ tier, source });
  });

  it("returns undefined for an unknown host rather than guessing a label", () => {
    // An unclassified image must be visible in the run log, not promoted.
    expect(classifyImageUrl("https://some-new-cdn.example/x.jpg")).toBeUndefined();
  });

  it("leaves an unrecognised LOCAL path unclassified rather than suppressing it", () => {
    // Classifying it as site-fallback would never publish it and would say
    // nothing about why. Suppression is fine; silent suppression is not.
    expect(classifyImageUrl("/images/somewhere-new/x.jpg")).toBeUndefined();
  });

  it("puts the generic site fallback below the tier-3 floor", () => {
    const asset = { source: "site-fallback" } as Parameters<typeof isPublishableTier>[0];
    expect(isPublishableTier(asset)).toBe(false);
  });
});

describe("tags", () => {
  it("CamelCases so a screen reader finds the word boundaries", () => {
    expect(toHashtag("Nile Rodgers")).toBe("NileRodgers");
    expect(toHashtag("Los Angeles")).toBe("LosAngeles");
  });

  it("folds diacritics, because a hashtag is an index key", () => {
    expect(toHashtag("Björk")).toBe("Bjork");
    expect(toHashtag("Sigur Rós")).toBe("SigurRos");
  });

  it("leaves an acronym and an existing mixed case alone", () => {
    expect(toHashtag("REM")).toBe("REM");
    expect(toHashtag("McCartney")).toBe("McCartney");
  });

  it("orders artists first, so a tight budget keeps the tag a fan follows", () => {
    const tags = entityTags({
      artists: ["Nile Rodgers", "Duran Duran"],
      venues: ["Pacific Amphitheatre"],
      city: "Costa Mesa",
      date: "2026-07-31",
    });
    expect(tags).toEqual([
      "NileRodgers",
      "DuranDuran",
      "PacificAmphitheatre",
      "CostaMesa",
      "2020s",
    ]);
  });

  it("puts the genre second, so Bluesky's two tags are the artist and the genre", () => {
    const tags = entityTags({
      artists: ["The Roots", "Living Colour", "Public Enemy"],
      venues: ["Greek Theatre"],
      city: "Washington",
      date: "2016-09-24",
      genre: "Alternative Hip Hop",
    });
    expect(tags.slice(0, 2)).toEqual(["TheRoots", "HipHop"]);
    expect(tags).toContain("LivingColour");
  });

  it("adds no genre tag for a genre nobody curated", () => {
    // Guessing `#GulfAndWesternCountryRock` would be authoring a tag.
    const tags = entityTags({ artists: ["X"], venues: [], city: "LA", date: "1990-01-01", genre: "Gulf and Western Country Rock" });
    expect(tags).toEqual(["X", "LA", "1990s"]);
  });

  it("drops venue and city tags over 20 characters, never an artist's", () => {
    const tags = entityTags({
      artists: ["The Brian Setzer Orchestra"],
      venues: ["National Museum of African American History and Culture"],
      city: "Washington",
      date: "2016-09-24",
    });
    expect(tags).toContain("TheBrianSetzerOrchestra");
    expect(tags.some((t) => t.startsWith("NationalMuseum"))).toBe(false);
  });

  it("applies each channel's own answer", () => {
    const tags = ["A", "B", "C", "D", "E", "F"];
    expect(tagsForChannel(tags, "bluesky")).toEqual(["#A", "#B"]);
    expect(tagsForChannel(tags, "mastodon")).toEqual(["#A", "#B", "#C", "#D", "#E"]);
    expect(tagsForChannel(tags, "instagram")).toEqual(["#A", "#B", "#C", "#D", "#E"]);
    expect(tagsForChannel(tags, "x")).toEqual([]);
  });

  it("under-supplies rather than inventing a tag to hit a minimum", () => {
    expect(tagsForChannel(["A", "B"], "mastodon")).toEqual(["#A", "#B"]);
  });
});

describe("buildPayload", () => {
  it("builds an eligible payload from a published note", () => {
    const payload = buildPayload(post(), sources);
    expect(payload.eligible).toBe(true);
    expect(payload.ineligibleReasons).toEqual([]);
    expect(payload.url).toBe(`${SITE_URL}/liner-notes/forty-years-since-the-art-of-noise`);
    // `credit` stays SINGULAR — it is furniture naming one show on the card. Only the tag
    // list went plural, because tags are discovery and a post can span venues.
    expect(payload.credit).toEqual({
      artists: ["The Art of Noise"],
      onCard: ["The Art of Noise"],
      song: undefined,
      venue: "Pacific Amphitheatre",
      region: "CA",
      city: "Costa Mesa",
      date: "1986-07-31",
    });
  });

  it("never carries a detector tag", () => {
    const payload = buildPayload(post(), sources);
    expect(payload.tags).toEqual([
      "TheArtOfNoise",
      "PacificAmphitheatre",
      "CostaMesa",
      "1980s",
    ]);
    for (const tag of payload.tags) {
      expect(tag).not.toMatch(/full|circle|calendar|anniversary/i);
    }
  });

  it("blocks a note that has no authored social text", () => {
    const payload = buildPayload(post({ social: undefined }), sources);
    expect(payload.eligible).toBe(false);
    expect(payload.ineligibleReasons.join()).toMatch(/no authored social text/);
  });

  it("blocks copy that overruns a measured budget", () => {
    const payload = buildPayload(
      post({
        social: { hook: "x".repeat(HOOK_MAX + 1), caption: "y", authoredAt: "" },
      }),
      sources
    );
    expect(payload.eligible).toBe(false);
    expect(payload.ineligibleReasons.join()).toMatch(new RegExp(`hook ${HOOK_MAX + 1} chars`));
  });

  it("blocks a caption over the budget the tightest channel implies", () => {
    const payload = buildPayload(
      post({ social: { hook: "h", caption: "y".repeat(CAPTION_MAX + 1), authoredAt: "" } }),
      sources
    );
    expect(payload.ineligibleReasons.join()).toMatch(/caption 201 chars/);
  });

  it("blocks a note whose only image is the generic site fallback", () => {
    const payload = buildPayload(
      post({ image: { url: "/images/venues/fallback-active.jpg", alt: "A venue", source: "placeholder" } }),
      sources
    );
    expect(payload.eligible).toBe(false);
    expect(payload.ineligibleReasons.join()).toMatch(/below the tier-3 floor/);
  });

  it("blocks a note whose card fell back to a solid ground", () => {
    // The subtle case: the card exists, and the image URL still classifies as
    // a perfectly good tier-2 source. Only the flag records that the fetch
    // failed at render time and the card is actually type on a solid ground.
    const payload = buildPayload(
      post({
        image: {
          url: "https://r2.theaudiodb.com/images/media/artist/thumb/x.jpg",
          alt: "The Art of Noise",
          source: "artist",
          cardFallback: true,
        },
      }),
      sources
    );
    expect(payload.eligible).toBe(false);
    expect(payload.ineligibleReasons.join()).toMatch(/fell back to a solid ground/);
  });

  it("blocks a note whose card has not been rendered — never bare type", () => {
    const payload = buildPayload(post(), { ...sources, cardExists: () => false });
    expect(payload.eligible).toBe(false);
    expect(payload.ineligibleReasons.join()).toMatch(/card not rendered/);
  });

  it("names an unclassified host in the reason rather than shipping it", () => {
    const payload = buildPayload(
      post({ image: { url: "https://new-cdn.example/x.jpg", alt: "x", source: "artist" } }),
      sources
    );
    expect(payload.ineligibleReasons.join()).toMatch(/unclassified image host: new-cdn.example/);
  });

  it("publishes personal photography at the path #340 will write to", () => {
    const payload = buildPayload(
      post({
        image: {
          url: "/images/shows/1986-07-31-art-of-noise-01.jpg",
          alt: "The stage",
          source: "artist",
          credit: "Mike Morper \u00b7 31 July 1986",
        },
      }),
      sources
    );
    expect(payload.eligible).toBe(true);
    expect(payload.media[0]).toMatchObject({ tier: 1, source: "personal" });
  });

  it("carries a byline on tier 1 only", () => {
    const tierTwo = buildPayload(post(), sources);
    expect(tierTwo.media[0].byline).toBeUndefined();

    const tierOne = buildPayload(
      post({
        image: {
          url: "/images/personal/aon-1986.jpg",
          alt: "The stage",
          source: "artist",
          credit: "Mike Morper · July 2026, not the 1986 night",
        },
      }),
      sources
    );
    expect(tierOne.media[0].tier).toBe(1);
    expect(tierOne.media[0].byline).toBe("Mike Morper · July 2026, not the 1986 night");
  });

  // 🔴 "Card reads:" QUOTES THE HOOK, because the hook is what the card sets in
  // display type. This asserted the headline for the whole life of the feature,
  // which is how every published card told a screen-reader user it said something
  // it did not — the one reader who cannot check.
  // 🔴 THE SITE IS EDITABLE AND SOCIAL IS NOT. A note deleted here leaves its
  // copies standing on servers we do not control, so a claim that is true today
  // and false later belongs in one place and not the other. Blancmange is the
  // case: "Caught Once, Never Again" is accurate as written, and they open for
  // Thompson Twins on 2026-09-16, after which it is not.
  it("holds a post marked doNotSyndicate, whatever else is right about it", () => {
    const held = buildPayload({ ...post(), doNotSyndicate: "perishable — see 2026-09-16" }, sources);
    expect(held.eligible).toBe(false);
    expect(held.ineligibleReasons.join()).toMatch(/held: perishable/);

    // And the same post without the mark is eligible, so this is the hold doing
    // the work rather than something else already wrong with the fixture.
    expect(buildPayload(post(), sources).eligible).toBe(true);
  });

  it("writes alt text describing the card, not the source photograph", () => {
    const credit = {
      artists: ["The Art of Noise"],
      venue: "Pacific Amphitheatre",
      city: "Costa Mesa",
      date: "1986-07-31",
    };
    const subject = post();
    const alt = cardAlt(subject, credit);

    expect(alt).toBe(
      "The Art of Noise at Pacific Amphitheatre, Costa Mesa, 31 July 1986. " +
        `Card reads: ${subject.social!.hook}.`
    );
    // The headline is NOT on the card, so it must not be in the alt.
    expect(alt).not.toContain(subject.headline);
  });

  it("falls back to the headline only when there is no authored hook", () => {
    const alt = cardAlt({ ...post(), social: undefined }, {
      artists: ["The Art of Noise"],
      venue: "Pacific Amphitheatre",
      city: "Costa Mesa",
      date: "1986-07-31",
    });
    expect(alt).toContain("Card reads: July 31: 40 Years Since The Art of Noise.");
  });
});

describe("resolveAnchorConcert", () => {
  it("prefers the ?show= deep link, which is the night itself", () => {
    const other = { ...CONCERT, id: "concert-2", date: "1990-01-01", year: 1990 } as Concert;
    const resolved = resolveAnchorConcert(
      post({
        years: [1986, 1990],
        deepLinks: [
          { label: "x", type: "setlist", url: "/?scene=artists&artist=the-art-of-noise&show=1990-01-01" },
        ],
      }),
      [CONCERT, other]
    );
    expect(resolved?.date).toBe("1990-01-01");
  });

  it("anchors a span to its earliest night", () => {
    const later = { ...CONCERT, id: "concert-2", date: "2006-07-31", year: 2006 } as Concert;
    const resolved = resolveAnchorConcert(post({ years: [1986, 2006] }), [later, CONCERT]);
    expect(resolved?.date).toBe("1986-07-31");
  });

  it("returns undefined rather than guessing when nothing matches", () => {
    expect(resolveAnchorConcert(post({ artists: ["nobody"] }), [CONCERT])).toBeUndefined();
  });
});

describe("utm", () => {
  it("distinguishes the channel and the content stream", () => {
    expect(withUtm("https://x.org/a", "bluesky", "liner-note")).toBe(
      "https://x.org/a?utm_source=bluesky&utm_medium=social&utm_campaign=liner-note"
    );
    expect(withUtm("https://x.org/a", "mastodon", "on-this-day")).toContain(
      "utm_campaign=on-this-day"
    );
  });
});

/**
 * A note about a span puts ONE night on its card. Everything on the card has to describe that
 * night — the photograph, the act line, the venue and the date — or the card describes a show
 * that never happened. Modelled on `three-long-gaps-and-the-busy-year-after-the-third`, which
 * went out on 2026-12-17 as `BIG AUDIO DYNAMITE · JIMMY BUFFETT +8 MORE` over a photograph of
 * Danny Elfman at the Hollywood Bowl.
 */
describe("a span note's card describes one night", () => {
  const night = (date: string, headliner: string, slug: string, venue: string, venueSlug: string, openers: string[] = []) =>
    ({
      id: date, date, headliner, headlinerNormalized: slug, openers,
      venue, venueNormalized: venueSlug, city: "Los Angeles", state: "California", year: Number(date.slice(0, 4)),
    }) as unknown as Concert;
  const BAD = night("1995-10-01", "Big Audio Dynamite", "big-audio-dynamite", "The Galaxy Theatre", "the-galaxy-theatre");
  const NEW_ORDER = night("2022-10-07", "New Order", "new-order", "Kia Forum", "kia-forum", ["Pet Shop Boys"]);
  const ELFMAN = night("2022-10-28", "Danny Elfman", "danny-elfman", "Hollywood Bowl", "hollywood-bowl");
  const spanSources = {
    concerts: [BAD, NEW_ORDER, ELFMAN],
    artistsMetadata: {
      "big-audio-dynamite": { name: "Big Audio Dynamite" },
      "new-order": { name: "New Order" },
      "pet-shop-boys": { name: "Pet Shop Boys" },
      "danny-elfman": { name: "Danny Elfman" },
    },
    venuesMetadata: {
      "hollywood-bowl": { name: "Hollywood Bowl", city: "Hollywood", state: "California" },
      "kia-forum": { name: "Kia Forum", city: "Inglewood", state: "California" },
    },
    cardExists: () => true,
  };
  const span = (image: Partial<LinerNotesPost["image"]>, extra: Partial<LinerNotesPost> = {}) =>
    post({
      slug: "three-long-gaps",
      detector: "story",
      artists: ["big-audio-dynamite", "new-order", "danny-elfman"],
      venues: ["the-galaxy-theatre", "kia-forum", "hollywood-bowl"],
      years: [1995, 2022],
      image: { url: "/images/shows/x.jpg", alt: "x", source: "show", ...image } as LinerNotesPost["image"],
      // The story pipeline links the newest nights' setlists. The FIRST is not the photo's.
      deepLinks: [
        { label: "New Order setlist", url: "/?scene=artists&artist=new-order&show=2022-10-07", type: "setlist" },
        { label: "Danny Elfman setlist", url: "/?scene=artists&artist=danny-elfman&show=2022-10-28", type: "setlist" },
      ],
      ...extra,
    });

  it("names only the acts that played the card's night, not the whole note", () => {
    const payload = buildPayload(span({ ref: "danny-elfman", shotOn: "2022-10-28" }), spanSources);
    expect(payload.credit.onCard).toEqual(["Danny Elfman"]);
    expect(payload.credit.venue).toBe("Hollywood Bowl");
    expect(payload.credit.date).toBe("2022-10-28");
    // Tags are discovery and still cover every act the note is about.
    expect(payload.credit.artists).toEqual(["Big Audio Dynamite", "New Order", "Danny Elfman"]);
  });

  it("follows the photograph, not the first setlist link", () => {
    const concert = cardConcert(span({ ref: "danny-elfman", shotOn: "2022-10-28" }), spanSources.concerts, "2022-10-28");
    expect(concert?.date).toBe("2022-10-28");
  });

  it("leads with the act in the frame even when it opened", () => {
    const payload = buildPayload(span({ ref: "pet-shop-boys", shotOn: "2022-10-07" }), spanSources);
    expect(payload.credit.onCard).toEqual(["Pet Shop Boys", "New Order"]);
    expect(payload.credit.venue).toBe("Kia Forum");
  });

  it("tells a screen reader the same night the card shows", () => {
    const payload = buildPayload(span({ ref: "danny-elfman", shotOn: "2022-10-28" }), spanSources);
    expect(payload.media[0].alt).toContain("Danny Elfman at Hollywood Bowl, Hollywood, 28 October 2022.");
  });

  it("still reads a single-night note's setlist link as its night", () => {
    const one = post({
      years: [2022], venues: ["kia-forum"], artists: ["new-order"],
      image: { url: "/images/shows/x.jpg", alt: "x", source: "show", ref: "danny-elfman", shotOn: "2022-10-28" } as LinerNotesPost["image"],
      deepLinks: [{ label: "New Order setlist", url: "/?scene=artists&artist=new-order&show=2022-10-07", type: "setlist" }],
    });
    expect(cardConcert(one, spanSources.concerts, "2022-10-28")?.date).toBe("2022-10-07");
  });
});

/**
 * The card line sits directly above one night's act, venue and date. A hook that names a
 * different night reads as a claim about the one printed under it. Cases from the four queued
 * notes measured on 2026-12-18, and the span hooks that must still pass.
 */
describe("hookOffCard", () => {
  const note = { acts: ["Garbage", "Depeche Mode", "Alison Moyet"], venues: ["9:30 Club", "The Shrine Auditorium", "The Rose Bowl", "Pacific Amphitheatre"] };

  it("catches a hook naming another venue, with or without its 'The'", () => {
    expect(hookOffCard("Garbage at the 9:30 Club in 2015 is the show I would choose.", { acts: ["Garbage"], venue: "The Shrine Auditorium" }, note))
      .toEqual(["the hook names 9:30 Club, but the card shows The Shrine Auditorium"]);
    expect(hookOffCard("I saw Depeche Mode at the Rose Bowl the day after graduation.", { acts: ["Depeche Mode"], venue: "Kia Forum" }, note))
      .toEqual(["the hook names The Rose Bowl, but the card shows Kia Forum"]);
  });

  it("catches a hook whose acts are none of the card's", () => {
    expect(hookOffCard("Depeche Mode played Just Can't Get Enough all four times.", { acts: ["Alison Moyet"], venue: "Hollywood Bowl" }, note))
      .toEqual(["the hook names Depeche Mode, but the card shows Alison Moyet"]);
  });

  it("passes a hook about the card's own show, or about the whole story", () => {
    expect(hookOffCard("Garbage at The Shrine Auditorium.", { acts: ["Garbage"], venue: "The Shrine Auditorium" }, note)).toEqual([]);
    expect(hookOffCard("Depeche Mode and Alison Moyet, years apart.", { acts: ["Alison Moyet"], venue: "Hollywood Bowl" }, note)).toEqual([]);
    expect(hookOffCard("Three separate times I went about two years without a show.", { acts: ["Danny Elfman"], venue: "Hollywood Bowl" }, note)).toEqual([]);
  });

  it("does not match a name inside a longer word", () => {
    expect(hookOffCard("Rose Bowling is not a venue.", { acts: [], venue: "Kia Forum" }, { acts: [], venues: ["The Rose Bowl"] })).toEqual([]);
  });

  it("holds the post, with the reason, at post time", () => {
    const held = buildPayload(
      post({ social: { hook: "Forty years later I was back at The Old Club.", caption: "I was back.", authoredAt: "2026-07-31T00:00:00.000Z" }, venues: ["pacific-amphitheatre", "old-club"] }),
      { ...sources, venuesMetadata: { ...sources.venuesMetadata, "old-club": { name: "The Old Club", city: "Irvine", state: "California" } } }
    );
    expect(held.eligible).toBe(false);
    expect(held.ineligibleReasons).toContain("the hook names The Old Club, but the card shows Pacific Amphitheatre");
  });
});

/**
 * The owner can pick the night a note's card shows (`social.cardNight`), so the card can carry
 * the note's best moment even when he has no photograph of it (Mike, 2026-12-18).
 */
describe("a card night the owner picked", () => {
  const ROSE_BOWL = {
    id: "rb", date: "1988-06-18", headliner: "Depeche Mode", headlinerNormalized: "depeche-mode", openers: ["OMD"],
    venue: "The Rose Bowl", venueNormalized: "the-rose-bowl", city: "Pasadena", state: "California", year: 1988,
  } as unknown as Concert;
  const FORUM = {
    id: "kf", date: "2023-03-28", headliner: "Depeche Mode", headlinerNormalized: "depeche-mode", openers: [],
    venue: "Kia Forum", venueNormalized: "kia-forum", city: "Inglewood", state: "California", year: 2023,
  } as unknown as Concert;
  const pickSources = {
    concerts: [ROSE_BOWL, FORUM],
    artistsMetadata: { "depeche-mode": { name: "Depeche Mode" }, omd: { name: "OMD" } },
    venuesMetadata: {
      "the-rose-bowl": { name: "The Rose Bowl", city: "Pasadena", state: "California", photoUrls: { large: "https://lh3.googleusercontent.com/rose-bowl" } },
      "kia-forum": { name: "Kia Forum", city: "Inglewood", state: "California" },
    },
    cardExists: () => true,
  } as never;
  const note = (cardNight?: string) =>
    post({
      slug: "depeche-mode-four-times",
      detector: "story",
      artists: ["depeche-mode", "omd"],
      venues: ["the-rose-bowl", "kia-forum"],
      years: [1988, 2023],
      image: { url: "/images/shows/2023-03-28-depeche-mode-01.jpg", alt: "Depeche Mode at Kia Forum", source: "show", ref: "depeche-mode", shotOn: "2023-03-28", credit: "Mike Morper · 28 March 2023", crop: { x: 0, y: 0, w: 1, h: 1 } },
      deepLinks: [{ label: "Depeche Mode setlist", url: "/?scene=artists&artist=depeche-mode&show=2023-03-28", type: "setlist" }],
      social: { hook: "My first day out of high school was Depeche Mode at the Rose Bowl.", caption: "Four times.", authoredAt: "2026-12-18T00:00:00.000Z", ...(cardNight ? { cardNight } : {}) },
    });

  it("shows the picked night, with the venue's photo and no byline", () => {
    const payload = buildPayload(note("1988-06-18"), pickSources);
    expect(payload.eligible).toBe(true);
    expect(payload.credit.venue).toBe("The Rose Bowl");
    expect(payload.credit.date).toBe("1988-06-18");
    expect(payload.credit.onCard).toEqual(["Depeche Mode", "OMD"]);
    expect(payload.media[0].sourceUrl).toBe("https://lh3.googleusercontent.com/rose-bowl");
    expect(payload.media[0].byline).toBeUndefined();
    expect(payload.media[0].crop).toBeUndefined();
    expect(payload.media[0].alt).toContain("Depeche Mode, OMD at The Rose Bowl, Pasadena, 18 June 1988.");
  });

  it("without a picked night, follows the photograph, and the hook check holds it", () => {
    const payload = buildPayload(note(), pickSources);
    expect(payload.credit.venue).toBe("Kia Forum");
    expect(payload.ineligibleReasons).toContain("the hook names The Rose Bowl, but the card shows Kia Forum");
  });

  it("keeps his own photograph when it is from the picked night", () => {
    const payload = buildPayload(note("2023-03-28"), pickSources);
    expect(payload.media[0].sourceUrl).toBe("/images/shows/2023-03-28-depeche-mode-01.jpg");
    expect(payload.media[0].byline).toBe("Mike Morper · 28 March 2023");
  });

  it("refuses a night that is not one of the note's shows", () => {
    expect(buildPayload(note("1999-01-01"), pickSources).ineligibleReasons).toContain("card night 1999-01-01 is not one of the note's shows");
  });

  it("refuses another act's night at one of the note's venues", () => {
    const BEACH_BOYS = { ...ROSE_BOWL, id: "bb", date: "1986-07-16", headliner: "The Beach Boys", headlinerNormalized: "the-beach-boys", openers: [] } as unknown as Concert;
    const withOther = { ...(pickSources as object), concerts: [ROSE_BOWL, FORUM, BEACH_BOYS] } as never;
    expect(buildPayload(note("1986-07-16"), withOther).ineligibleReasons).toContain("card night 1986-07-16 is not one of the note's shows");
  });
});
