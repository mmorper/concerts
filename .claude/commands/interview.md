# /interview — Ask the owner about shows and story ideas, and record what he says

One sitting, one batch of questions, each next to what the archive already knows
about the night. His answers are the only source of recollection in a Liner Note.

**Usage:** `/interview` · `/interview status`

Read `.claude/skills/liner-notes-voice/SKILL.md` → "The Writing Standard" first.

---

## The rules

- **Ask after the show, never before.** The brief leaves out anything dated in the
  future. Do not add one by hand.
- **Ask only about shows he was at.** The brief leaves out shows that were his
  wife's alone and shows with no attendance recorded.
- **One batch.** Present every item at once and let him answer in one message, in
  any order, skipping what he likes. No follow-up questions unless an answer
  cannot be understood. "I don't remember" is an answer; record it and move on.
- **His words go in the private repository only.** Raw answers are saved to
  `mmorper/concert-memories`. They never enter this repository: not in a file, a
  commit message, a test, a PR body or a comment.
- **No names here.** What this repository receives is a short restatement with
  people as "my wife", "my neighbor", "the kids", "a friend".
- **Never fill a gap.** If he did not say it, it is not a memory. Do not tidy an
  answer into something more vivid than what he wrote.

---

## Steps

### 1. Build the brief

```bash
npm run propose:stories    # optional: adds new story ideas first (needs ANTHROPIC_API_KEY)
npm run interview:brief
```

`interview:brief` prints open story ideas with their questions, then shows from
the last 120 days that have no memory on file. If it prints "Nothing to ask",
say so and stop.

### 2. Ask

Give him the brief as printed, in one message. Where an item lists photos, show
them (they are files under `public/`): his own photographs are the best prompt.
Keep your own words to a line or two.

### 3. Save his answers, verbatim, in the private repository

Attach `mmorper/concert-memories` (`add_repo`) if it is not in the session. Add
`interviews/YYYY-MM-DD.json` for today, in the shape of the existing files: one
entry per show with `show`, `headliner`, `attended` and `verbatim`. Answers
about a story idea are filed under each show they speak to. Open a pull request
there.

### 4. Record what this repository may know

In `data/owner-facts.json`, add one entry per memory:

```json
{ "id": "2000-01-01-left-early", "show": "2000-01-01", "fact": "It rained and we left before the encore.", "note": "Interview, 2000-02-01." }
```

- `fact` is first person, plain, and says no more than he said.
- `show` ties it to that night. A note about another show will not be given it.
- No names. No criticism of a performer, even if he offered one.
- If a complaint is about something other than the act (the sound, the venue, the
  seats), say so in the fact itself. The `note` is never shown to a writer.
- If he remembers nothing of a show, add the row with `"noMemory": true`. It stops
  the question being asked again and is given to no writer.
- If he said who he went with, record it the same way ("I went with my wife and
  two friends."). This is how a note learns to say "we".

In `data/story-proposals.json`, set `status` to `accepted` or `declined` for each
idea he ruled on. Leave the others alone.

### 5. Open a pull request

Commit both files with a `data:` prefix. The PR body lists the shows covered and
the ideas accepted or declined, and quotes nothing he said.

---

## `/interview status`

Run `npm run interview:brief` and report how many items are waiting, by kind.
Ask nothing.
