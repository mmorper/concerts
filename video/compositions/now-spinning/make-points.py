"""Write points.js: where the film's dots sit. Needs Pillow.
"name": points inside the letters of "Hold Me Now", 0-1 across the width of the line.
"shows": every concert in the archive so far, as [date, column, height in the column]."""
import json, os, random
from PIL import Image, ImageDraw, ImageFont
HERE = os.path.dirname(os.path.abspath(__file__)); rnd = random.Random(84)
font = ImageFont.truetype(os.path.join(HERE, "fonts/PlayfairDisplay-Bold.ttf"), 400)
text = "Hold Me Now"; w = font.getlength(text); asc, desc = font.getmetrics()
im = Image.new("L", (int(w) + 2, asc + desc)); ImageDraw.Draw(im).text((0, 0), text, 255, font)
px = im.load(); cand = [(x, y) for x in range(0, im.width, 3) for y in range(0, im.height, 3) if px[x, y] > 200]
rnd.shuffle(cand); pts = []; gap = 17.0
while len(pts) < 620:                       # evenly spread: refuse points that crowd each other
    for c in cand:
        if len(pts) < 620 and all((c[0]-p[0])**2 + (c[1]-p[1])**2 > gap*gap for p in pts): pts.append(c)
    gap *= 0.9
pts.sort()
d = json.load(open(os.path.join(HERE, "../../../public/data/concerts.json")))["concerts"]
stack, shows = {}, []
for date in sorted(c["date"] for c in d if c["date"] <= "2026-12-26"):
    yr = int(date[:4]) + (int(date[5:7]) - 1) / 12; k = round((yr - 1984) * 2.4); stack[k] = stack.get(k, 0) + 1
    shows.append([date, k, stack[k]])
open(os.path.join(HERE, "points.js"), "w").write("// Written by make-points.py.\nwindow.FILM = " + json.dumps(
    {"name": [[round(x / w, 4), round(y / w, 4)] for x, y in pts], "em": round(400 / w, 5), "shows": shows}, separators=(",", ":")) + ";\n")
print(len(pts), len(shows), max(s[2] for s in shows), max(s[1] for s in shows))
