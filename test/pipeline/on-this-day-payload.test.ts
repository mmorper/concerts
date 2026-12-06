/**
 * On This Day as a second `kind` on the canonical payload (#333).
 *
 * The claim Phase 1 made was that a new content stream is a payload variant,
 * not a pipeline — no adapter changes, no channel formatting branches. These
 * assert that literally: an On This Day payload goes through the SAME adapter
 * composition functions as a liner note and comes out correctly formatted.
 */

import { describe, it, expect } from "vitest";
import { buildOnThisDayPayload, LINK_TEXT, onThisDayAlt, onThisDayListAlt } from "../../scripts/syndication/payload.ts";
import { composeBlueskyText } from "../../scripts/syndication/adapters/bluesky.ts";
import { composeMastodonStatus } from "../../scripts/syndication/adapters/mastodon.ts";
import { CAPTION_MAX, HOOK_MAX } from "../../scripts/syndication/budgets.ts";
import type { OnThisDayPost } from "../../scripts/on-this-day/types.ts";

function post(overrides: Partial<OnThisDayPost> = {}): OnThisDayPost {
  return {
    slug: "otd-2027-06-30",
    day: "06-30",
    showDate: "1987-06-30",
    age: 40,
    artist: "Oingo Boingo",
    artistNormalized: "oingo-boingo",
    venue: "Caliente Racetrack",
    venueNormalized: "caliente-racetrack",
    city: "Tijuana",
    score: 72,
    // Points at a card that exists in the repo, so the "card not rendered"
    // gate does not fire. Any committed PNG serves.
    cardPath: "public/icons/favicon-32.png",
    imageUrl: "https://r2.theaudiodb.com/ob.jpg",
    tier: 2,
    source: "artist-audiodb",
    url: "https://concerts.morperhaus.org/?scene=artists&artist=oingo-boingo",
    social: {
      hook: "Forty years to the day, at a racetrack across the border.",
      caption: "I was there and I have never seen a crowd like it since.",
      authoredAt: "2027-06-30T00:00:00.000Z",
    },
    publishedAt: "2027-06-30T00:00:00.000Z",
    ...overrides,
  };
}

describe("buildOnThisDayPayload", () => {
  it("produces an eligible payload marked as the second kind", () => {
    const payload = buildOnThisDayPayload(post());
    expect(payload.eligible).toBe(true);
    expect(payload.ineligibleReasons).toEqual([]);
    expect(payload.kind).toBe("on-this-day");
    expect(payload.credit).toEqual({
      artists: ["Oingo Boingo"],
      venue: "Caliente Racetrack",
      city: "Tijuana",
      date: "1987-06-30",
      age: 40,
    });
  });

  it("carries the crop and byline on the owner's photograph, and says where the link goes", () => {
    const crop = { x: 0, y: 0, w: 0.8, h: 1 };
    const payload = buildOnThisDayPayload(
      post({ imageUrl: "/images/shows/1987-06-30-oingo-boingo-01.jpg", tier: 1, source: "personal", crop })
    );
    expect(payload.media[0]).toMatchObject({ crop, byline: "Mike Morper · 30 June 1987", tier: 1 });
    expect(payload.linkText).toBe("Photos and the full night →");
  });

  it("leaves a press shot with no byline and the setlist wording", () => {
    const payload = buildOnThisDayPayload(post());
    expect(payload.media[0].byline).toBeUndefined();
    expect(payload.linkText).toBe("Setlist and the full night →");
  });

  it("the link wording fits the budget in budgets.ts", () => {
    expect([...LINK_TEXT.onThisDayPhoto].length).toBeLessThanOrEqual(28);
  });

  it("leads with the opener in the frame and keeps everyone on the bill", () => {
    const concerts = [
      { date: "1987-06-30", headlinerNormalized: "oingo-boingo", openers: ["Fishbone", "The Untouchables"], state: "Mexico" },
    ] as never;
    const payload = buildOnThisDayPayload(
      post({ tier: 1, source: "personal", photographedOpener: { name: "Fishbone", slug: "fishbone" } }),
      concerts
    );
    expect(payload.credit.artists).toEqual(["Fishbone", "Oingo Boingo", "The Untouchables"]);
    expect(payload.refs.artists).toEqual(["fishbone", "oingo-boingo", "the-untouchables"]);
    expect(payload.media[0].alt).toBe(
      "40 years ago today: Fishbone, with Oingo Boingo and The Untouchables, at Caliente Racetrack, Tijuana, Mexico, 30 June 1987."
    );
  });

  it("carries the full bill when the show is known, headliner first", () => {
    // The openers are often what the post is about, and who a mention can reach when the
    // headliner has no account. `on-this-day.json` only records the headliner.
    const concerts = [
      {
        date: "1987-06-30",
        headlinerNormalized: "oingo-boingo",
        openers: ["Fishbone", "The Untouchables"],
        genre: "New Wave",
        state: "Mexico",
      },
    ] as never;
    const payload = buildOnThisDayPayload(post(), concerts);
    expect(payload.credit.artists).toEqual(["Oingo Boingo", "Fishbone", "The Untouchables"]);
    expect(payload.refs.artists).toEqual(["oingo-boingo", "fishbone", "the-untouchables"]);
    expect(payload.tags.slice(0, 2)).toEqual(["OingoBoingo", "NewWave"]);
    expect(payload.media[0].alt).toBe(
      "40 years ago today: Oingo Boingo, with Fishbone and The Untouchables, at Caliente Racetrack, Tijuana, Mexico, 30 June 1987."
    );
  });

  it("adds the state the way the liner-note credit does", () => {
    const concerts = [
      { date: "1987-06-30", headlinerNormalized: "oingo-boingo", openers: [], state: "District of Columbia" },
    ] as never;
    expect(buildOnThisDayPayload(post(), concerts).credit.region).toBe("DC");
  });

  it("names what a tap gets, not a URL", () => {
    expect(buildOnThisDayPayload(post()).linkText).toBe("Setlist and the full night →");
  });

  it("tags the decade of the SHOW, not of the anniversary", () => {
    // A 1987 show posted in 2027 belongs in #1980s. Tagging it #2020s would
    // file the archive's own history under the year someone read it.
    expect(buildOnThisDayPayload(post()).tags).toContain("1980s");
    expect(buildOnThisDayPayload(post()).tags).not.toContain("2020s");
  });

  it("carries the cross-linked liner note when there is one", () => {
    const payload = buildOnThisDayPayload(
      post({
        url: "https://concerts.morperhaus.org/liner-notes/oingo-boingo-5-more-1987-festival-bill",
        linerNoteSlug: "oingo-boingo-5-more-1987-festival-bill",
      })
    );
    expect(payload.url).toContain("/liner-notes/");
  });

  it("blocks a post with no authored copy", () => {
    const payload = buildOnThisDayPayload(post({ social: undefined }));
    expect(payload.eligible).toBe(false);
    expect(payload.ineligibleReasons.join()).toMatch(/no authored social text/);
  });

  it("blocks over-budget copy on the same budgets liner notes use", () => {
    expect(
      buildOnThisDayPayload(
        post({ social: { hook: "x".repeat(HOOK_MAX + 1), caption: "y", authoredAt: "" } })
      ).ineligibleReasons.join()
    ).toMatch(new RegExp(`hook ${HOOK_MAX + 1} chars`));

    expect(
      buildOnThisDayPayload(
        post({ social: { hook: "h", caption: "y".repeat(CAPTION_MAX + 1), authoredAt: "" } })
      ).ineligibleReasons.join()
    ).toMatch(/caption 201 chars/);
  });

  it("blocks a post with no image at all — never bare type", () => {
    // The guard MOVED, it did not go away. On This Day used to attach a committed card and
    // this checked the file existed; it now draws the same card as a liner note, at post
    // time, so at build time there is nothing on disk to check. `renderSelected` re-checks
    // for real and drops anything that failed to draw.
    //
    // What is still answerable here is whether there is an image to draw FROM.
    const payload = buildOnThisDayPayload(post({ imageUrl: undefined }));
    expect(payload.eligible).toBe(false);
    expect(payload.ineligibleReasons.join()).toMatch(/never bare type/);
  });

  it("points at the drawn 4:5 card, not the committed one", () => {
    // Two visual identities in one feed was the thing to fix: a follower would see the
    // frozen WideSplit design on a liner note and the legacy card on an On This Day post,
    // an hour apart, from the same account.
    const payload = buildOnThisDayPayload(post());
    expect(payload.media[0].path).toMatch(/^\.renditions\/.*-4x5\.jpg$/);
    expect(payload.media[0].aspect).toBe("4:5");
    expect(payload.media[0].sourceUrl).toBeTruthy();
  });

  it("writes alt text that leads with the date, as the card does", () => {
    expect(onThisDayAlt(post())).toBe(
      "40 years ago today: Oingo Boingo at Caliente Racetrack, Tijuana, 30 June 1987."
    );
  });

  // Since 2026-09-26 the anniversary card sets the artist, not the hook — the hook is the
  // post text directly above it. Alt says what the card says, so it no longer quotes it.
  it("does not quote the hook, because the card no longer sets it", () => {
    expect(onThisDayAlt(post())).not.toContain(post().social!.hook);
  });

  it("falls back to the credit alone when there is no authored hook", () => {
    const alt = onThisDayAlt({ ...post(), social: undefined });
    expect(alt).toBe("40 years ago today: Oingo Boingo at Caliente Racetrack, Tijuana, 30 June 1987.");
  });
});

describe("a day with several shows", () => {
  const also = [
    { showDate: "2019-06-30", age: 8, artist: "Third Act", artistNormalized: "third-act", venue: "Third Room", city: "Anaheim" },
    { showDate: "1975-06-30", age: 52, artist: "First Act", artistNormalized: "first-act", venue: "First Room", city: "Irvine" },
  ];

  it("lists every show oldest first, and keeps the credit on the night the picture is from", () => {
    const payload = buildOnThisDayPayload(post({ also }));
    expect(payload.eligible).toBe(true);
    expect(payload.credit.day).toEqual([
      { year: 1975, artist: "First Act", venue: "First Room" },
      { year: 1987, artist: "Oingo Boingo", venue: "Caliente Racetrack" },
      { year: 2019, artist: "Third Act", venue: "Third Room" },
    ]);
    expect(payload.credit).toMatchObject({ date: "1987-06-30", venue: "Caliente Racetrack", artists: ["Oingo Boingo"] });
    expect(payload.refs.artists).toEqual(["oingo-boingo", "third-act", "first-act"]);
  });

  it("describes the card: the date, then each show", () => {
    const payload = buildOnThisDayPayload(post({ also }));
    expect(payload.media[0].alt).toBe(
      "On this day, June 30: First Act at First Room in 1975; Oingo Boingo at Caliente Racetrack in 1987; Third Act at Third Room in 2019."
    );
    expect(onThisDayListAlt("2022-01-05", [{ year: 2022, artist: "A", venue: "B" }])).toBe("On this day, January 5: A at B in 2022.");
  });

  it("is absent on a one-show day", () => {
    expect(buildOnThisDayPayload(post()).credit.day).toBeUndefined();
  });
});

describe("the adapters do not know there are two streams", () => {
  it("composes a Bluesky post from an On This Day payload unchanged", () => {
    const composed = composeBlueskyText(buildOnThisDayPayload(post()));

    // Same facet machinery, same tag budget, same link handling.
    const kinds = composed.facets.map((f) => f.features[0].$type);
    expect(kinds).toContain("app.bsky.richtext.facet#link");
    expect(kinds).toContain("app.bsky.richtext.facet#tag");

    const link = composed.facets.find(
      (f) => f.features[0].$type === "app.bsky.richtext.facet#link"
    )!.features[0] as { uri: string };
    // The campaign is the ONE place `kind` reaches, and it is analytics only.
    expect(link.uri).toContain("utm_campaign=on-this-day");
    expect(link.uri).toContain("utm_source=bluesky");
  });

  it("composes a Mastodon status from an On This Day payload unchanged", () => {
    const status = composeMastodonStatus(buildOnThisDayPayload(post()));
    expect(status).toContain("utm_campaign=on-this-day");
    expect(status).toContain("#OingoBoingo");
    expect(status).toContain("#1980s");
  });
});
