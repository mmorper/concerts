"""Learning a side Shazam doesn't know, and recognising it: on made-up music, with an invented record."""

import asyncio
import io
import json

import numpy as np
import pytest

from now_spinning import learn
from now_spinning.fingerprints import SAMPLE_RATE, songs, spans
from now_spinning.learn import Learner, LearnedFirst, Library, read_request
from now_spinning.levels import rms_dbfs
from now_spinning.recognition import Match, wav_bytes

RELEASE = {
    "title": "Live In The Shed",
    "artists": [{"name": "The Examples (2)", "join": ""}],
    "tracklist": [
        {"type_": "heading", "title": "First night", "position": "", "duration": ""},
        {"type_": "track", "title": "One", "position": "A1", "duration": "0:40"},
        {"type_": "track", "title": "Two", "position": "A2", "duration": "0:50"},
        {"type_": "track", "title": "Three", "position": "A3", "duration": "0:45"},
        {"type_": "track", "title": "Four", "position": "B1", "duration": "2:00"},
    ],
}
QUIET = np.zeros(SAMPLE_RATE, np.int16)


def music(seconds, seed):
    """Notes that never repeat, with a little noise: as seconds of int16."""
    rng = np.random.default_rng(seed)
    t = np.arange(SAMPLE_RATE // 5) / SAMPLE_RATE
    out = []
    for _ in range(seconds):
        notes = [sum(np.sin(2 * np.pi * f * t) * np.exp(-6 * t) for f in rng.uniform(150, 4500, 6)) for _ in range(5)]
        out.append(((np.concatenate(notes) * 0.05 + rng.normal(0, 0.002, SAMPLE_RATE)) * 32767).astype(np.int16))
    return out


def side_a(gap=2):
    out = []
    for seed, seconds in ((1, 40), (2, 50), (3, 45)):
        out += music(seconds, seed) + [QUIET] * gap
    return out


@pytest.fixture
def folder(tmp_path, monkeypatch):
    monkeypatch.setenv("HOME", str(tmp_path))
    return tmp_path / "learned"


def ask(*args, release=RELEASE):
    learn.main([str(a) for a in args], get=lambda _: release)


def play(folder, *stretches, wall=None, shazam=None):
    """Seconds of sound through the learner, as the audio stream would give them. A number skips time."""
    now = 0.0

    async def run():
        nonlocal now
        learner = Learner(folder, shazam, clock_=lambda: now, **({"wall": wall} if wall else {}))
        for stretch in stretches:
            if isinstance(stretch, int):
                now += stretch
                continue
            if callable(stretch):
                stretch()
                continue
            for block in stretch:
                now += 1
                learner.hear(rms_dbfs(block.astype(np.float32) / 32768), block)
                if learner.task:
                    await learner.task
        return learner

    return asyncio.run(run())


def clip(blocks):
    return wav_bytes(np.concatenate(blocks))


def test_a_side_asked_for_is_learned_as_it_plays_and_each_song_is_named(folder, capsys):
    ask(7, "a")
    play(folder, [QUIET] * 12, side_a(), [QUIET] * 26)
    assert (folder / "7-A.npz").exists() and read_request(folder, 0) is None
    sound, library = side_a(), Library(folder)
    named = [library.find(clip(sound[at : at + 12])) for at in (0, 20, 50, 75, 100, 120)]
    assert [m.title for m in named] == ["One", "One", "Two", "Two", "Three", "Three"]
    assert named[0] == Match(title="One", artist="The Examples", album="Live In The Shed")
    assert library.find(clip(music(12, 99))) is None
    ask()
    assert "Learned side A." in capsys.readouterr().out


def test_nothing_is_kept_unless_a_side_was_asked_for(folder):
    learner = play(folder, [QUIET] * 12, side_a()[:60])
    assert learner.sound == [] and not folder.exists()


def test_a_side_already_playing_is_not_taken_for_its_start(folder):
    ask(7, "A")
    # The service came up mid-side; then a gap between two songs, which is too short to be a new side.
    learner = play(folder, side_a()[30:])
    assert learner.sound == []


def test_another_side_is_not_learned_under_the_wrong_name(folder, capsys):
    ask(7, "B")
    play(folder, [QUIET] * 12, side_a(), [QUIET] * 26)
    assert not list(folder.glob("*.npz"))
    assert read_request(folder, 0)["sides"][0]["side"] == "B"
    ask()
    assert "side B is listed as 2:00 in 1. Not learned" in capsys.readouterr().out


def test_sides_are_learned_in_turn_and_only_those_missing(folder):
    ask(7)
    play(folder, [QUIET] * 12, side_a(), [QUIET] * 26)
    assert [s["side"] for s in read_request(folder, 0)["sides"]] == ["B"]
    ask(7)
    assert [s["side"] for s in read_request(folder, 0)["sides"]] == ["B"]


def test_a_needle_put_down_and_lifted_is_not_a_side(folder):
    ask(7, "A")
    play(folder, [QUIET] * 12, music(15, 5), [QUIET] * 26, side_a(), [QUIET] * 26)
    assert (folder / "7-A.npz").exists()


def test_a_side_with_seconds_missing_is_dropped(folder):
    ask(7, "A")
    sound = side_a()
    play(folder, [QUIET] * 12, sound[:60], 10, sound[60:], [QUIET] * 26)
    assert not list(folder.glob("*.npz")) and "broke off" in read_request(folder, 0)["note"]


def test_a_side_learned_already_is_not_learned_again_as_another(folder, capsys):
    # B is as long as A, near enough, and this is A played twice.
    release = {**RELEASE, "tracklist": [*RELEASE["tracklist"][:4], {"type_": "track", "title": "Four", "position": "B1", "duration": "2:15"}]}
    ask(7, release=release)
    side = [QUIET] * 12 + side_a() + [QUIET] * 26
    play(folder, side, side)
    assert [p.stem for p in folder.glob("*.npz")] == ["7-A"]
    ask()
    assert "That was side A of Live In The Shed, which is learned already." in capsys.readouterr().out


@pytest.mark.parametrize("title, learned", [("From Shazam", False), ("two (Live)", True)])
def test_a_record_shazam_knows_as_something_else_is_not_learned(folder, title, learned):
    ask(7, "A")
    play(folder, [QUIET] * 12, side_a(), [QUIET] * 26, shazam=Shazam(title))
    assert bool(list(folder.glob("*.npz"))) is learned


def test_the_next_side_can_start_while_the_last_is_still_being_checked(folder):
    ask(7)
    checked = asyncio.Event()

    class Slow(Shazam):
        async def recognize(self, wav):
            await checked.wait()

    async def run():
        now = 0.0
        learner = Learner(folder, Slow(), clock_=lambda: now)
        for block in [QUIET] * 12 + side_a() + [QUIET] * 26 + music(120, 4) + [QUIET] * 26:
            now += 1
            learner.hear(rms_dbfs(block.astype(np.float32) / 32768), block)
            await asyncio.sleep(0)
        assert not list(folder.glob("*.npz"))
        checked.set()
        await learner.task

    asyncio.run(run())
    assert sorted(p.stem for p in folder.glob("*.npz")) == ["7-A", "7-B"] and read_request(folder, 0) is None


@pytest.mark.parametrize("shazam, same", [("One (Live)", True), ("The One - 2012 Remaster", True), ("One Way Or Another", False)])
def test_a_title_shazam_added_to_is_the_same_song(shazam, same):
    assert learn.same_title(shazam, "One") is same


def test_two_sides_learned_as_each_other_can_be_put_right(folder):
    release = {**RELEASE, "tracklist": [*RELEASE["tracklist"][:4], {"type_": "track", "title": "Four", "position": "B1", "duration": "2:15"}]}
    a, b = ([QUIET] * 12 + side + [QUIET] * 26 for side in (side_a(), music(135, 4)))
    ask(7, release=release)
    play(folder, b, a)
    assert Library(folder).find(clip(a[20:32])).title == "Four"
    ask(7, "A", "B", release=release)
    play(folder, a, b)
    assert [Library(folder).find(clip(x[20:32])).title for x in (a, b)] == ["One", "Four"]


def test_a_side_cancelled_while_it_plays_is_not_learned(folder):
    ask(7, "A")
    play(folder, [QUIET] * 12, side_a()[:60], lambda: ask("--cancel"), side_a()[60:], [QUIET] * 26)
    assert not list(folder.glob("*.npz")) and not (folder / "request.json").exists()


def test_a_request_runs_out_and_can_be_cancelled(folder):
    ask(7, "A")
    asked = json.loads((folder / "request.json").read_text())["asked"]
    play(folder, [QUIET] * 12, side_a(), [QUIET] * 26, wall=lambda: asked + 13 * 3600)
    assert not list(folder.glob("*.npz"))
    ask("--cancel")
    assert not (folder / "request.json").exists()


def test_songs_that_run_together_are_placed_by_their_listed_lengths():
    levels = [-20.0] * 270 + [-90.0] * 5
    assert spans(songs(levels), [80, 100, 90]) == [(0, 80), (80, 180), (180, 270)]


def test_a_side_from_the_first_test_is_kept(folder, monkeypatch):
    ask(7, "A")
    play(folder, [QUIET] * 12, side_a(), [QUIET] * 26)
    _, done = Library(folder).sides()[0]
    old = io.BytesIO()
    np.savez_compressed(old, keys=done.side.keys, at=done.side.at, songs=np.array([f"{s['start']}|{s['end']}|x" for s in done.songs]))
    (folder / "7-A.npz").unlink()
    monkeypatch.setattr("sys.stdin", type("In", (), {"buffer": io.BytesIO(old.getvalue())}))
    ask(7, "A", "--from-test")
    assert Library(folder).find(clip(side_a()[50:62])).title == "Two"


def test_discogs_listing_gives_sides_names_and_lengths():
    r = {
        "artists": [{"name": "One Act (3)", "join": "&"}, {"name": "Another", "anv": "Another One", "join": ""}],
        "tracklist": [
            {"type_": "track", "title": "Long", "position": "A", "duration": "1:02:03"},
            {"type_": "track", "title": "Guest", "position": "B1", "duration": "", "artists": [{"name": "Third", "join": ""}]},
            {"type_": "index", "title": "Medley", "position": "", "duration": "5:00", "sub_tracks": [{"type_": "track", "title": "Part", "position": "B2.a"}]},
            {"type_": "track", "title": "On the CD", "position": "1-01", "duration": "3:00"},
        ],
    }
    assert learn.listing(r) == {
        "A": [{"title": "Long", "artist": "One Act & Another One", "seconds": 3723}],
        "B": [{"title": "Guest", "artist": "Third", "seconds": 0}, {"title": "Medley", "artist": "One Act & Another One", "seconds": 300}],
    }


class Shazam:
    def __init__(self, title="From Shazam"):
        self.asked, self.title = 0, title

    async def recognize(self, wav):
        self.asked += 1
        return Match(title=self.title, artist="Someone")


def test_shazam_is_asked_only_about_what_was_not_learned(folder):
    ask(7, "A")
    play(folder, [QUIET] * 12, side_a(), [QUIET] * 26)
    shazam = Shazam()
    first = LearnedFirst(Library(folder), shazam)
    assert asyncio.run(first.recognize(clip(side_a()[5:17]))).title == "One" and shazam.asked == 0
    assert asyncio.run(first.recognize(clip(music(12, 99)))).title == "From Shazam"


def test_a_file_that_cannot_be_read_costs_nothing_else(folder):
    folder.mkdir()
    (folder / "7-A.npz").write_bytes(b"not one")
    assert asyncio.run(LearnedFirst(Library(folder), Shazam()).recognize(clip(music(12, 1)))).title == "From Shazam"
    ask()
    ask(7)
    assert [s["side"] for s in read_request(folder, 0)["sides"]] == ["A", "B"]


def test_songs_that_run_together_with_no_lengths_listed_are_not_guessed_at(folder):
    ask(7, "A", release={**RELEASE, "tracklist": [{**t, "duration": ""} for t in RELEASE["tracklist"]]})
    play(folder, [QUIET] * 12, side_a(gap=0), [QUIET] * 26)
    assert "no telling" in read_request(folder, 0)["note"]


@pytest.mark.parametrize("position, side", [("A", "A"), ("B12", "B"), ("A-1", "A"), ("AA2", "AA"), ("LP2-C1", "C"), ("C1a", "C"), ("CD1", None), ("1-01", None), ("", None)])
def test_the_side_in_a_position(position, side):
    listed = learn.listing({"artists": [{"name": "X"}], "tracklist": [{"type_": "track", "title": "T", "position": position}]})
    assert list(listed) == ([side] if side else [])
