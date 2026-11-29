"""Fetch one freely licensed photo per trip place from Wikipedia/Wikimedia Commons.

Writes public/trip/photos/<place>.jpg and src/data/trip-photos.json (with the credit
each licence asks for). Run: python3 scripts/gen-trip-photos.py
"""
import html
import json
import re
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

UA = "har5ha.in trip page photo fetch (personal site)"
# place id -> Wikipedia article whose lead image is used, or "File:..." for a specific Commons file
PHOTOS = {
    "chicago": "Chicago",
    "dubuque": "Julien Dubuque Bridge",
    "siouxfalls": "Falls Park",
    "cornpalace": "Corn Palace",
    "dignity": "File:Dignity Of Earth and Sky Statue by Dale Lamphere.jpg",
    "badlands": "Badlands National Park",
    "wall": "Wall Drug",
    "rushmore": "Mount Rushmore",
    "rapidcity": "Rapid City, South Dakota",
    "devils": "Devils Tower",
    "lbh": "Little Bighorn Battlefield National Monument",
    "bozeman": "Bozeman, Montana",
    "butte": "Butte, Montana",
    "missoula": "Missoula, Montana",
    "cda": "Lake Coeur d'Alene",
    "vantage": "Vantage Bridge",
    "snofalls": "Snoqualmie Falls",
    "redmond": "Redmond, Washington",
}


def get(url, raw=False):
    for attempt in range(5):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA})
            with urllib.request.urlopen(req, timeout=40) as r:
                return r.read() if raw else json.load(r)
        except urllib.error.HTTPError as e:
            if e.code != 429 or attempt == 4:
                raise
            time.sleep(8 * (attempt + 1))


def api(host, **params):
    return get(f"https://{host}/w/api.php?" + urllib.parse.urlencode({"format": "json", "formatversion": 2, **params}))


def strip(s):
    return re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", "", s or ""))).strip()


OUT_JSON = "src/data/trip-photos.json"
out = json.load(open(OUT_JSON)) if os.path.exists(OUT_JSON) else {}
for place, title in PHOTOS.items():
    if place in out and os.path.exists("public" + out[place]["src"]) and "--force" not in sys.argv:
        continue
    time.sleep(3)
    try:
        if title.startswith("File:"):
            file = title
        else:
            page = api("en.wikipedia.org", action="query", titles=title, redirects=1, prop="pageimages", piprop="name")["query"]["pages"][0]
            if "pageimage" not in page:
                print("NO IMAGE", place, title)
                continue
            file = "File:" + page["pageimage"]
        info = api("commons.wikimedia.org", action="query", titles=file, prop="imageinfo", iiprop="url|extmetadata", iiurlwidth=960)["query"]["pages"][0]
        if "imageinfo" not in info:
            info = api("en.wikipedia.org", action="query", titles=file, prop="imageinfo", iiprop="url|extmetadata", iiurlwidth=960)["query"]["pages"][0]
        ii = info["imageinfo"][0]
        meta = ii.get("extmetadata", {})
        lic = strip(meta.get("LicenseShortName", {}).get("value", ""))
        artist = strip(meta.get("Artist", {}).get("value", ""))[:80]
        ext = ".png" if ii["thumburl"].lower().endswith(".png") else ".jpg"
        open(f"public/trip/photos/{place}{ext}", "wb").write(get(ii["thumburl"], raw=True))
        out[place] = {"src": f"/trip/photos/{place}{ext}", "w": ii["thumbwidth"], "h": ii["thumbheight"], "by": artist, "license": lic, "page": ii["descriptionurl"]}
        print("ok", place, "|", file, "|", lic, "|", artist, "|", ii["thumbwidth"], "x", ii["thumbheight"])
    except Exception as e:  # noqa: BLE001
        print("FAIL", place, title, e)

# Credits the Commons metadata garbles.
for place, by in {"chicago": "John Picken, Georgfotoart", "butte": "WikiCapa", "cda": "Jamidwyer"}.items():
    if place in out:
        out[place]["by"] = by
json.dump(out, open(OUT_JSON, "w"), indent=1, ensure_ascii=False)
# Then shrink to 960 px JPEGs (quality 72) before committing; the page expects /trip/photos/<place>.jpg.
