"""Fetch the album covers the film shows into covers/ (gitignored: the art isn't ours to publish here).

Uses the site's own list, public/data/album-covers.json. render.sh runs this each time;
it fetches only when the list below has changed since the last run.
"""
import atexit, json, os, shutil, tempfile, unicodedata, urllib.request
from concurrent.futures import ThreadPoolExecutor

HERE = os.path.dirname(os.path.abspath(__file__)); DATA = os.path.join(HERE, "../../../public/data")
COVERS = os.path.join(HERE, "covers")
ALBUMS = """Tears for Fears|The Hurting
Tears for Fears|Songs From the Big Chair
Thompson Twins|Into the Gap
Thompson Twins|Quick Step & Side Kick
Echo and the Bunnymen|Ocean Rain
Echo and the Bunnymen|Porcupine
Depeche Mode|Speak & Spell
Depeche Mode|A Broken Frame
Depeche Mode|Some Great Reward
Depeche Mode|Black Celebration
Depeche Mode|Music for the Masses
Depeche Mode|Violator
Howard Jones|Human's Lib
Howard Jones|Dream Into Action
New Order|Movement
New Order|Power, Corruption & Lies
New Order|Low-Life
New Order|Technique
Blancmange|Happy Families
The Alarm|Strength
Duran Duran|Rio
Duran Duran|Seven and the Ragged Tiger
Erasure|Wonderland
Erasure|The Innocents
Siouxsie and The Banshees|Kaleidoscope
Siouxsie and The Banshees|Tinderbox
Peter Gabriel|So
The Human League|Dare
The Cure|Seventeen Seconds
The Cure|The Head on the Door
The Cure|Disintegration
Yaz|Upstairs at Eric's
The English Beat|Special Beat Service
Gary Numan|The Pleasure Principle
Culture Club|Colour by Numbers
Heaven 17|The Luxury Gap
OMD|Architecture & Morality
OMD|Dazzle Ships
Thomas Dolby|The Golden Age of Wireless
The Psychedelic Furs|Mirror Moves
ABC|The Lexicon of Love
Pet Shop Boys|Actually
U2|The Joshua Tree
Devo|Freedom of Choice
The Cult|Love
Billy Idol|Rebel Yell
Run-DMC|Raising Hell""".splitlines()

def key(s): return "".join(c for c in unicodedata.normalize("NFKD", s).lower() if c.isalnum())
def load(name): return json.load(open(os.path.join(DATA, name), encoding="utf-8"))
covers, eras = load("album-covers.json")["covers"], load("album-eras.json")
eras = eras.get("artists", eras)
found = {(key(a["displayName"]), key(b["title"])): covers.get(b["mbid"]) for a in eras.values() for b in a["studioAlbums"]}

def fetch(job):
    i, line = job
    url = found.get(tuple(key(p) for p in line.split("|")))
    if not url: raise SystemExit(f"No cover listed for {line}")
    url = url.replace("100x100bb", "1200x1200bb" if i == 0 else "400x400bb")
    with urllib.request.urlopen(url, timeout=30) as r: data = r.read()
    with open(os.path.join(PART, f"{i:02d}.jpg"), "wb") as f: f.write(data)

# The list is kept beside the covers it fetched, so a folder made from an older list is replaced.
LIST = os.path.join(COVERS, "list.txt")
if os.path.exists(LIST) and open(LIST, encoding="utf-8").read().splitlines() == ALBUMS: raise SystemExit(0)

# Fetched to one side first, so covers/ only ever exists complete. Each run has its own side folder, so two at once can't mix.
PART = tempfile.mkdtemp(prefix="covers.part-", dir=HERE); atexit.register(shutil.rmtree, PART, ignore_errors=True)
with ThreadPoolExecutor(6) as pool: list(pool.map(fetch, enumerate(ALBUMS)))
with open(os.path.join(PART, "list.txt"), "w", encoding="utf-8") as f: f.write("\n".join(ALBUMS))
shutil.rmtree(COVERS, ignore_errors=True); os.rename(PART, COVERS)
print(f"{len(ALBUMS)} covers")
