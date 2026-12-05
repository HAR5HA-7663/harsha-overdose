"""Generate src/data/trip.ts, trip-travel.json and trip-routes.json for the Michigan -> Redmond drive."""
import json
import math
import sys
import urllib.request
from datetime import datetime, timedelta, timezone

OUT = sys.argv[1]  # repo src/data dir
OSRM = "https://router.project-osrm.org"
SCALE = 0.85  # the public router runs slow; same trim the live ETA uses

OFF = {"ET": -5, "CT": -6, "MT": -7, "PT": -8}
TZNAME = {"ET": "America/Detroit", "CT": "America/Chicago", "MT": "America/Denver", "PT": "America/Los_Angeles"}

# id: (name, lat, lng, radius m, nav string, zone)
# Home and Radha's place are rounded to ~100 m and use area names: this repo is public.
# Their exact street addresses come from the private bookings file (places map) after the passcode.
PLACES = {
    "home": ("Home · Farmington Hills", 42.474, -83.410, 1500, "Farmington Hills, MI", "ET"),
    "kzoo": ("Kalamazoo", 42.2445, -85.5890, 6000, "Kalamazoo, MI", "ET"),
    "chicago": ("Radha's place · Chicago", 41.833, -87.613, 2000, "Lake Meadows, Chicago, IL", "CT"),
    "dubuque": ("Dubuque riverfront", 42.4960, -90.6600, 2500, "Port of Dubuque, Dubuque, IA", "CT"),
    "waterloo": ("Waterloo, Iowa", 42.4928, -92.3426, 9000, "Waterloo, IA", "CT"),
    "siouxcity": ("Sioux City", 42.4963, -96.4049, 7000, "Sioux City, IA", "CT"),
    "dells": ("Wisconsin Dells riverfront", 43.6275, -89.7745, 2500, "Broadway & Superior St, Wisconsin Dells, WI 53965", "CT"),
    "lacrosse": ("La Crosse", 43.8014, -91.2396, 6000, "La Crosse, WI", "CT"),
    "albertlea": ("Albert Lea · I-90/I-35", 43.6480, -93.3683, 3000, "I-90 & I-35, Albert Lea, MN 56007", "CT"),
    "siouxfalls": ("Sioux Falls", 43.5446, -96.7311, 9000, "Sioux Falls, SD", "CT"),
    "cornpalace": ("Corn Palace", 43.7147, -98.0260, 800, "Corn Palace, Mitchell, SD", "CT"),
    "dignity": ("Dignity statue", 43.7876, -99.3379, 1200, "Dignity of Earth and Sky, Chamberlain, SD", "CT"),
    "badlands": ("Badlands National Park", 43.7492, -101.9415, 9000, "Big Badlands Overlook, Badlands National Park, SD", "MT"),
    "wall": ("Wall Drug", 43.9925, -102.2413, 1200, "Wall Drug Store, Wall, SD", "MT"),
    "rushmore": ("Mount Rushmore", 43.8791, -103.4591, 1500, "Mount Rushmore National Memorial, SD", "MT"),
    "rapidcity": ("Rapid City", 44.0805, -103.2310, 8000, "Rapid City, SD", "MT"),
    "devils": ("Devils Tower", 44.5902, -104.7146, 2500, "Devils Tower Visitor Center, WY", "MT"),
    "sheridan": ("Sheridan", 44.7972, -106.9562, 6000, "Sheridan, WY", "MT"),
    "lbh": ("Little Bighorn Battlefield", 45.5703, -107.4272, 2000, "Little Bighorn Battlefield National Monument, MT", "MT"),
    "billings": ("Billings", 45.7833, -108.5007, 9000, "Billings, MT", "MT"),
    "bozeman": ("Bozeman", 45.6770, -111.0429, 8000, "Bozeman, MT", "MT"),
    "butte": ("Butte", 46.0038, -112.5348, 6000, "Butte, MT", "MT"),
    "missoula": ("Missoula", 46.8721, -113.9940, 8000, "Missoula, MT", "MT"),
    "cda": ("Coeur d'Alene", 47.6735, -116.7812, 7000, "Coeur d'Alene Resort Boardwalk, Coeur d'Alene, ID", "PT"),
    "spokane": ("Spokane", 47.6588, -117.4260, 9000, "Spokane, WA", "PT"),
    "vantage": ("Vantage · Columbia River", 46.9450, -119.9880, 3000, "Vantage, WA", "PT"),
    "ellensburg": ("Ellensburg", 46.9965, -120.5478, 6000, "Ellensburg, WA", "PT"),
    "snofalls": ("Snoqualmie Falls", 47.5417, -121.8377, 1200, "Snoqualmie Falls, WA", "PT"),
    "sf_hotel": ("My Place Hotel · Sioux Falls", 43.5176, -96.7786, 400, "My Place Hotel, 3005 S Carolyn Ave, Sioux Falls, SD 57106", "CT"),
    "rc_hotel": ("My Place Hotel · Rapid City", 44.1010, -103.1585, 400, "My Place Hotel, 1612 Discovery Cir, Rapid City, SD 57701", "MT"),
    "bzn_hotel": ("My Place Hotel · Bozeman", 45.7186, -111.0703, 400, "My Place Hotel, 5889 E Valley Center Rd, Bozeman, MT 59718", "MT"),
    "cda_hotel": ("La Quinta Inn & Suites · Coeur d'Alene", 47.6961, -116.7911, 400, "La Quinta Inn & Suites by Wyndham, 333 W Ironwood Dr, Coeur d'Alene, ID 83814", "PT"),
    "redmond": ("The Onyx · Redmond", 47.6535, -122.1320, 500, "The Onyx Apartments, 4850 156th Ave NE, Redmond, WA", "PT"),
}
IDS = list(PLACES)

def S(id, kind, title, place, dwell, pri, minimum, todo, tips=None, daylight=False, short=None, open_=False, backup=None, deadline=None, booked=None):
    return dict(id=id, kind=kind, title=title, place=place, dwell=dwell, pri=pri, min=minimum, todo=todo, tips=tips or [], daylight=daylight, short=short, open=open_, backup=backup, deadline=deadline, booked=booked)

def D(title, todo):
    return dict(drive=True, title=title, todo=todo)

# Each day: id, label, date, theme, local start "HH:MM", sequence of stops with the drive that leads to each.
DAYS = [
    dict(id="d1", label="Fri", date="2026-12-04", theme="Drive to Chicago · Night with Radha", start="10:15", seq=[
        S("rollout", "home", "Roll out", "home", 15, "must", 0,
          ["Starbucks run for Rohini before the highway", "Full tank, washer fluid topped up, tire pressure checked", "Ice scraper, blankets, water and snacks in the cabin", "Perfumes and the other no-ship items in the car", "Phone mount, charger, offline maps downloaded", "Apartment locked, keys handed over"],
          ["Rolling by 10:30 gets you into Chicago before the evening rush."]),
        D("Drive west · I-94", ["About 2 hr to Kalamazoo"]),
        S("kzoo", "food", "Lunch + gas · Kalamazoo", "kzoo", 30, "optional", 10, ["Quick lunch and a fill-up", "Halfway to Chicago"], short="Gas only"),
        D("I-94 into Chicago", ["Clocks go back an hour at the Indiana line: Central time", "Indiana Toll Road and Skyway tolls: pay by plate online if you have no transponder", "Traffic slows from Gary onward"]),
        S("radha", "stay", "Lake Meadows [Radha]", "chicago", 0, "must", 0,
          ["Dinner together, Devon Ave if everyone is up for it", "Park off-street if you can, the car is fully loaded", "Early night: tomorrow is the longest day, alarm for 5:15"],
          ["Bring the valuables and the perfume bag inside overnight."], open_=True),
    ]),
    dict(id="d2", label="Sat", date="2026-12-05", theme="Chicago · Wisconsin Dells · I-90 to Sioux Falls", start="07:45", seq=[
        S("leave-chi", "stay", "Sleep in · leave Chicago 8:00 AM", "chicago", 15, "must", 5,
          ["Starbucks 3506 S. State St on the way out (opens 5 AM)", "Fill the tank before getting on I-90/94", "Food from Chicago packed for lunch in the car", "I-90/I-94 west toward Madison"]),
        D("I-90/I-94 west to Wisconsin Dells", ["About 3 hr via Madison", "Illinois tollway: pay by plate online within 14 days", "Not via Dubuque: stay on I-90/I-94"]),
        S("dells", "visit", "Wisconsin Dells · river walk + gas", "dells", 45, "nice", 15,
          ["Fill up here, about 195 mi from Chicago", "Short walk on Broadway and the river, rain jacket", "Boats and Duck tours are closed for winter"], short="Gas only"),
        D("I-90 west via La Crosse", ["About 3 hr to Albert Lea", "Cross the Mississippi at La Crosse into Minnesota", "Eat your Chicago food on the way, no lunch stop"]),
        S("albertlea", "food", "Gas + stretch · Albert Lea", "albertlea", 20, "must", 10,
          ["Fill up and restroom: about 150 mi left to Sioux Falls, mostly after dark"]),
        D("I-90 west to Sioux Falls", ["About 2 hr 15 min across southern Minnesota", "Flat interstate, likely in the dark"]),
        S("siouxfalls", "stay", "Night in Sioux Falls", "sf_hotel", 0, "must", 0,
          ["My Place Hotel, check-in from 3:00 pm", "At the desk: photo ID and a credit card. Confirmation number and PIN are under Bookings", "Already paid, nothing more to pay at the desk", "Kitchen in the room: easy dinner in", "Check the South Dakota 511 road report for tomorrow", "Alarm for 6:00, rolling at 7:00"], open_=True, booked="Booked · Booking.com"),
    ]),
    dict(id="d3", label="Sun", date="2026-12-06", theme="Corn Palace · Badlands · Mount Rushmore at dusk", start="06:45", seq=[
        S("leave-sf", "stay", "Check out · Sioux Falls", "sf_hotel", 15, "must", 5,
          ["Breakfast in the room: no hotel breakfast here", "Check out by 11:00 am", "Starbucks drive-thru before the interstate", "Full tank", "Rolling at 7:00 sharp: daylight is short today"]),
        D("I-90 west", ["About 1 hr 10 min to Mitchell"]),
        S("cornpalace", "visit", "Corn Palace · Mitchell", "cornpalace", 15, "optional", 0,
          ["Photo of the corn murals on the outside", "Go in only if it is open, winter hours are short"], daylight=True),
        D("I-90 west to the Missouri", ["About 1 hr"]),
        S("dignity", "visit", "Dignity statue · Chamberlain", "dignity", 20, "nice", 10,
          ["50 ft steel statue on the bluff over the Missouri River", "It is at the I-90 rest area, exit 264: restrooms here"], daylight=True),
        D("I-90 west to the Badlands", ["About 2 hr 10 min", "Clocks go back an hour past Murdo: Mountain time", "Exit 131 (Cactus Flat) for the park"]),
        S("badlands", "visit", "Badlands loop road", "badlands", 125, "nice", 60,
          ["Enter at the Northeast Entrance", "Stops: Big Badlands Overlook, Ben Reifel Visitor Center, Yellow Mounds, Pinnacles Overlook", "Watch for bighorn sheep and bison near Pinnacles", "Leave by the Pinnacles Entrance, straight into Wall"],
          ["Entrance fee per car. The America the Beautiful annual pass also covers Devils Tower and Little Bighorn tomorrow.", "The loop road can close after heavy snow: check the park alerts page in the morning."],
          daylight=True, short="Big Badlands Overlook + Pinnacles only"),
        D("Badlands to Wall", ["Out through the Pinnacles Entrance, 8 mi north"]),
        S("wall", "food", "Late lunch · Wall Drug", "wall", 45, "optional", 15,
          ["Donuts, coffee and the famous free ice water", "Fill up before the Black Hills"], short="Donuts and coffee to go"),
        D("I-90 and US-16 to Mount Rushmore", ["About 1 hr 20 min through Rapid City", "US-16 climbs into the hills: slow down if it is icy"]),
        S("rushmore", "visit", "Mount Rushmore at dusk", "rushmore", 75, "nice", 25,
          ["Get there before sunset (about 4:15) to see it in daylight, then lit up", "Avenue of Flags and the Grand View Terrace", "Parking fee per car, the park pass does not cover it"],
          ["The road back down to Rapid City can be icy after dark. Take it slow."], short="Terrace view only"),
        D("Down to Rapid City", ["About 30 min"]),
        S("rapidcity", "stay", "Night in Rapid City", "rc_hotel", 0, "must", 0,
          ["My Place Hotel, check-in from 3:00 pm", "At the desk: photo ID and a credit card. Confirmation number and PIN are under Bookings", "Already paid, nothing more to pay at the desk", "Kitchen in the room", "Fuel up tonight", "Check Wyoming and Montana 511 for tomorrow", "Alarm for 5:45, rolling at 6:45"], open_=True, booked="Booked · Booking.com"),
    ]),
    dict(id="d4", label="Mon", date="2026-12-07", theme="Devils Tower · Little Bighorn · Bozeman", start="06:30", seq=[
        S("leave-rc", "stay", "Check out · Rapid City", "rc_hotel", 15, "must", 5,
          ["Breakfast in the room: no hotel breakfast here", "Starbucks drive-thru before the interstate: the next one is hours away", "Full tank and snacks: long empty stretches today", "Rolling at 6:45"]),
        D("I-90 west into Wyoming", ["About 1 hr 45 min to Devils Tower via US-14"]),
        S("devils", "visit", "Devils Tower", "devils", 45, "optional", 0,
          ["Best view is from the visitor center lot", "Tower Trail is 1.3 mi, paved, only if it is not icy", "Prairie dog town by the entrance road"],
          ["Optional. Skip it if roads are slow or you left after 7:00: it saves about an hour and gets you over Bozeman Pass in daylight."],
          daylight=True),
        D("I-90 west across Wyoming", ["About 2.5 hr to Sheridan", "Gas in Gillette or Buffalo if needed"]),
        S("sheridan", "food", "Lunch + gas · Sheridan", "sheridan", 35, "optional", 15, ["Lunch on Main Street", "Fill the tank"], short="Gas and food to go"),
        D("I-90 north into Montana", ["About 1 hr 10 min, exit 510"]),
        S("lbh", "visit", "Little Bighorn Battlefield", "lbh", 40, "nice", 20,
          ["Last Stand Hill and the Indian Memorial are a short walk from the lot", "Right off I-90"],
          ["Check the winter closing time before you pull off."], daylight=True, short="Last Stand Hill only"),
        D("I-90 west to Billings", ["About 1 hr"]),
        S("billings", "food", "Gas · Billings", "billings", 15, "optional", 0, ["Last big town before Bozeman", "Coffee for the final stretch"]),
        D("I-90 west to Bozeman", ["About 2 hr", "Bozeman Pass comes in the last 15 mi, likely after dark: slow down"]),
        S("bozeman", "stay", "Night in Bozeman", "bzn_hotel", 0, "must", 0,
          ["My Place Hotel, check-in from 3:00 pm, near I-90 north of town", "At the desk: photo ID and a credit card. Confirmation number and PIN are under Bookings", "Booking.com charges the card before the stay: nothing to pay at the desk", "Kitchen in the room", "Dinner downtown on Main Street, 10 min away", "Check the Homestake and Lookout Pass cameras tonight", "Alarm for 6:45, rolling at 8:00"], open_=True, booked="Booked · Booking.com"),
    ]),
    dict(id="d5", label="Tue", date="2026-12-08", theme="Mountain passes · Missoula · Lake Coeur d'Alene", start="07:45", seq=[
        S("leave-bzn", "stay", "Check out · Bozeman", "bzn_hotel", 15, "must", 5,
          ["Breakfast in the room, full tank", "Starbucks drive-thru before the interstate", "Check Montana 511 before you go", "Rolling at 8:00, in daylight for the passes"]),
        D("I-90 west over Homestake Pass", ["About 1 hr 20 min to Butte", "Homestake Pass (6,300 ft) just before Butte is the first real mountain pass"]),
        S("butte", "visit", "Coffee stop · Butte", "butte", 20, "optional", 0, ["Coffee and a stretch", "Historic uptown if you want a quick look"]),
        D("I-90 west to Missoula", ["About 1 hr 45 min down the Clark Fork valley"]),
        S("missoula", "food", "Lunch · Missoula", "missoula", 50, "nice", 20, ["Lunch downtown by the river", "Fill up: the next 2.5 hr are mountain driving"], short="Food to go"),
        D("I-90 over Lookout Pass", ["About 2 hr 40 min", "Lookout Pass at the Idaho line, then Fourth of July Pass: both can be snowy", "Clocks go back an hour at the Idaho line: Pacific time"]),
        S("cda-lake", "visit", "Lake Coeur d'Alene boardwalk", "cda", 60, "nice", 20,
          ["Walk the floating boardwalk at the resort", "Tubbs Hill shoreline trail if there is light left", "Sunset is before 4:00 here"], daylight=True, short="Boardwalk only"),
        S("cda", "stay", "Night in Coeur d'Alene", "cda_hotel", 0, "must", 0,
          ["La Quinta Inn & Suites, check-in from 3:00 pm", "At the desk: photo ID and a credit card for incidentals. Chase Trip ID and stay confirmation are under Bookings", "Room and tax already paid through Chase Travel", "Holiday lights along the lakefront after dark", "Check the WSDOT Snoqualmie Pass page tonight", "Chains required tomorrow? Buy cables or snow socks tonight, or in Spokane in the morning. Tire size 245/60R18", "Alarm for 5:45, rolling at 6:45"], open_=True, booked="Booked · Chase Travel"),
    ]),
    dict(id="d6", label="Wed", date="2026-12-09", theme="Columbia River · Snoqualmie Pass · Keys by 2:30", start="06:30", seq=[
        S("leave-cda", "stay", "Check out · Coeur d'Alene", "cda_hotel", 15, "must", 5,
          ["Free hotel breakfast, full tank", "Starbucks drive-thru before the interstate", "Read the Snoqualmie Pass report again", "Rolling at 6:45. Neeraj already has the keys, so there is no office deadline today"]),
        D("I-90 west into Washington", ["About 35 min to Spokane", "First half hour is before sunrise: watch for ice on bridges"]),
        S("spokane", "food", "Chains or gas · Spokane", "spokane", 15, "optional", 0,
          ["Only needed if Snoqualmie Pass is posted chains required", "Walmart, AutoZone and O'Reilly are all near I-90"]),
        D("I-90 across eastern Washington", ["About 2 hr 15 min of open farmland"]),
        S("vantage", "visit", "Columbia River gorge · Vantage", "vantage", 20, "optional", 0,
          ["Pull off for the view of the river and the basalt cliffs", "It gets windy on the bridge: both hands on the wheel"], daylight=True),
        D("I-90 west to Ellensburg", ["About 30 min"]),
        S("ellensburg", "food", "Lunch + gas · Ellensburg", "ellensburg", 40, "nice", 15,
          ["Lunch and a fill-up before the pass"], ["Last check of the pass report before you climb. Posted and no chains? Wait here until it lifts."], short="Gas and food to go"),
        D("I-90 over Snoqualmie Pass", ["About 1 hr 30 min", "Snoqualmie Pass (3,000 ft) is the last pass of the trip", "Exit 25 for the falls"]),
        S("snofalls", "visit", "Snoqualmie Falls", "snofalls", 40, "nice", 15,
          ["Upper viewpoint is 2 minutes from the lot", "268 ft falls, loudest in winter"], daylight=True, short="Upper viewpoint only"),
        D("Into Redmond", ["About 30 min", "Text Neeraj when you are 30 min out"]),
        S("keys", "stay", "Keys from Neeraj · Apt 49", "redmond", 30, "must", 15,
          ["Neeraj picked up the keys and welcome packet on Dec 8", "Leasing office closes at 2:00 pm today (event): only go there if something is missing", "Bring the 15 UPS boxes inside: they arrive today", "Ask the office tomorrow for the parking space, mailbox key and package locker code"],
          ["Neeraj is at an offsite all day: agree a time to meet or where he leaves the keys."], short="Keys only"),
        S("redmond", "home", "Home · you made it", "redmond", 0, "must", 0,
          ["Carry the valuables and the perfume bag up first", "Power is on in your name (PSE): check the breakers if lights are off", "Dinner out or delivered: you have earned it"], open_=True),
    ]),
]

ROUTE_VIA = {
    "d1": ["home", "kzoo", "chicago"],
    "d2": ["chicago", "dells", "lacrosse", "albertlea", "sf_hotel"],
    "d3": ["sf_hotel", "cornpalace", "dignity", (43.7930, -101.9060), "badlands", (43.8855, -102.2385), "wall", "rushmore", "rc_hotel"],
    "d4": ["rc_hotel", "devils", "sheridan", "lbh", "billings", "bzn_hotel"],
    "d5": ["bzn_hotel", "butte", "missoula", "cda", "cda_hotel"],
    "d6": ["cda_hotel", "spokane", "vantage", "ellensburg", "snofalls", "redmond"],
}

PREP = [
    "Oil, tires, wipers and washer fluid checked for winter",
    "Ice scraper, blankets, water, snacks and a flashlight in the car",
    "Offline maps downloaded for South Dakota, Wyoming, Montana and Idaho",
    "511 apps for SD, WY, MT, ID and the WSDOT app installed",
    "All four hotels booked: confirmations and PINs are under Bookings",
    "Tell Radha your arrival time",
    "Both photo IDs and proof of renters insurance packed where you can reach them",
    "Neeraj collects the keys from the Onyx office on Dec 8 (10 am-4 pm): Zelle him the move-in amount first",
]


def get(url):
    req = urllib.request.Request(url, headers={"User-Agent": "trip-data-gen"})
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.load(r)


def coord(p):
    if isinstance(p, str):
        _, lat, lng, *_ = PLACES[p]
    else:
        lat, lng = p
    return f"{lng},{lat}"


# ---- travel matrix ----
tbl = get(f"{OSRM}/table/v1/driving/{';'.join(coord(i) for i in IDS)}?annotations=duration")
assert tbl["code"] == "Ok", tbl
travel = {}
for a, row in zip(IDS, tbl["durations"]):
    travel[a] = {}
    for b, sec in zip(IDS, row):
        if a == b:
            travel[a][b] = 0
        elif sec is None:
            travel[a][b] = None
        else:
            travel[a][b] = int(math.ceil(sec / 60 * SCALE / 5) * 5)  # 5 min grid keeps the plan on round times
json.dump({"ids": IDS, "min": travel}, open(f"{OUT}/trip-travel.json", "w"), separators=(",", ":"))

# ---- routes ----
routes = {}
miles = {}
for day, via in ROUTE_VIA.items():
    r = get(f"{OSRM}/route/v1/driving/{';'.join(coord(v) for v in via)}?overview=full&geometries=geojson")
    assert r["code"] == "Ok", r
    full = [[round(lat, 5), round(lng, 5)] for lng, lat in r["routes"][0]["geometry"]["coordinates"]]
    step = max(1, len(full) // 380)
    line = full[::step]
    if line[-1] != full[-1]:
        line.append(full[-1])
    routes[day] = line
    miles[day] = round(r["routes"][0]["distance"] / 1609.34)
json.dump(routes, open(f"{OUT}/trip-routes.json", "w"), separators=(",", ":"))

# ---- schedule ----
def iso(dt_utc, zone):
    local = dt_utc + timedelta(hours=OFF[zone])
    return local.strftime("%Y-%m-%dT%H:%M:00") + f"{OFF[zone]:+03d}:00"

def zone_of(place):
    return PLACES[place][5]

stops_ts = []
zones = [("", "ET")]
summary = []
for day in DAYS:
    seq = day["seq"]
    first = next(s for s in seq if not s.get("drive"))
    z0 = zone_of(first["place"])
    h, m = map(int, day["start"].split(":"))
    y, mo, d = map(int, day["date"].split("-"))
    t = datetime(y, mo, d, h, m, tzinfo=timezone.utc) - timedelta(hours=OFF[z0])
    prev = None
    pending_drive = None
    drive_min_total = 0
    for s in seq:
        if s.get("drive"):
            pending_drive = s
            continue
        z = zone_of(s["place"])
        if prev is not None and prev["place"] != s["place"]:
            mins = travel[prev["place"]][s["place"]]
            drive_min_total += mins
            dstart, dend = t, t + timedelta(minutes=mins)
            zp = zone_of(prev["place"])
            if zp != z:
                zones.append((iso(dstart + (dend - dstart) / 2, z), z))
            title = pending_drive["title"] if pending_drive else f"Drive to {PLACES[s['place']][0]}"
            todo = pending_drive["todo"] if pending_drive else []
            stops_ts.append(dict(id=f"drive-{s['id']}", day=day["id"], kind="drive", title=title, place=s["place"], start=iso(dstart, zp), end=iso(dend, z), todo=todo))
            t = dend
        pending_drive = None
        start = t
        if s["open"]:
            end_local = datetime(y, mo, d, 23, 59 if day is DAYS[-1] else 0, tzinfo=timezone.utc) - timedelta(hours=OFF[z])
            end = max(end_local, start + timedelta(minutes=30))
        else:
            end = start + timedelta(minutes=s["dwell"])
        flex = dict(min=s["min"], priority=s["pri"])
        if s is first:
            flex["notBefore"] = iso(start, z)
        if s["daylight"]:
            flex["daylight"] = True
        if s["open"]:
            flex["open"] = True
        if s["short"]:
            flex["shortNote"] = s["short"]
        if s["deadline"]:
            dh, dm = map(int, s["deadline"].split(":"))
            flex["deadline"] = iso(datetime(y, mo, d, dh, dm, tzinfo=timezone.utc) - timedelta(hours=OFF[z]), z)
        row = dict(id=s["id"], day=day["id"], kind=s["kind"], title=s["title"], place=s["place"], start=iso(start, z), end=iso(end, z), flex=flex, todo=s["todo"])
        if s["tips"]:
            row["tips"] = s["tips"]
        if s["backup"]:
            row["backup"] = s["backup"]
        if s["booked"]:
            row["booked"] = s["booked"]
        stops_ts.append(row)
        summary.append(f"{day['id']} {iso(start, z)[11:16]} {z} -> {iso(end, z)[11:16]}  {s['title']}")
        t = end
        prev = s
    summary.append(f"   {day['id']} driving {drive_min_total} min, route {miles[day['id']]} mi")

print("\n".join(summary))
print("zones", zones)


def ts(v):
    return json.dumps(v, ensure_ascii=False)

L = []
L.append("// Michigan to Redmond drive, Dec 4-9 2026. Generated by scripts/gen-trip.py (python3 scripts/gen-trip.py src/data); times carry each stop's own UTC offset.")
L.append("")
L.append("""export type LatLng = [number, number];

export type Place = {
  id: string;
  name: string;
  pos: LatLng;
  /** How close (meters) counts as "you're here". */
  radius: number;
  /** Destination string for Google Maps directions. */
  nav: string;
};

export type StopKind = "home" | "drive" | "visit" | "hike" | "cruise" | "food" | "stay";

export type Checkpoint = { name: string; pos: LatLng; at: string; mile: number };

export type Stop = {
  id: string;
  day: DayId;
  kind: StopKind;
  title: string;
  place: Place;
  start: string;
  end: string;
  /** Hard deadline to be on site. Missing it means missing the stop. */
  arriveBy?: string;
  hard?: boolean;
  todo: string[];
  tips?: string[];
  backup?: string;
  /** Shown as a badge once something is paid for. */
  booked?: string;
  /** How the live re-plan may move this stop. Stops without it (drives) are just travel. */
  flex?: Flex;
  checkpoints?: Checkpoint[];
};
""")
L.append("export type DayId = " + " | ".join(f'"{d["id"]}"' for d in DAYS) + ";")
L.append("""
export type Flex = {
  /** Fewest minutes worth stopping for; 0 means it can be skipped. */
  min: number;
  /** What gives way first when time runs short: optional, then nice, then must. */
  priority: "must" | "nice" | "optional";
  /** Can't start earlier than this (check-in time, first light). */
  notBefore?: string;
  /** Has to end by this time no matter what (checkout). */
  deadline?: string;
  /** Outdoor stop: has to wrap up by sunset. */
  daylight?: boolean;
  /** Runs until its planned end however early you arrive (evenings, home). */
  open?: boolean;
  /** What "shortened" means for this stop. */
  shortNote?: string;
};

export const TRIP_NAME = "Michigan to Redmond";
export const TRIP_DATES = "Dec 4 to 9";

/** The drive crosses four time zones. Times show in the zone the plan is in at that moment. */
export const ZONES: { from: string; tz: string; abbr: string }[] = [""")
for frm, z in zones:
    L.append(f'  {{ from: {ts(frm)}, tz: {ts(TZNAME[z])}, abbr: {ts(z)} }},')
L.append("];")
L.append("")
L.append("export const DAYS: { id: DayId; label: string; date: string; theme: string; miles: number }[] = [")
for d in DAYS:
    L.append(f'  {{ id: {ts(d["id"])}, label: {ts(d["label"])}, date: {ts(d["date"])}, theme: {ts(d["theme"])}, miles: {miles[d["id"]]} }},')
L.append("];")
L.append("")
L.append("const P = {")
for pid, (name, lat, lng, radius, nav, _z) in PLACES.items():
    key = pid if pid.isidentifier() else ts(pid)
    L.append(f'  {key}: {{ id: {ts(pid)}, name: {ts(name)}, pos: [{lat}, {lng}], radius: {radius}, nav: {ts(nav)} }},')
L.append("} satisfies Record<string, Place>;")
L.append("")
L.append("export const PLACES: Place[] = Object.values(P);")
L.append("")
L.append("export const STOPS: Stop[] = [")
cur_day = None
for r in stops_ts:
    if r["day"] != cur_day:
        cur_day = r["day"]
        dd = next(d for d in DAYS if d["id"] == cur_day)
        L.append(f'  // {dd["label"]} {dd["date"]}')
    parts = [f'id: {ts(r["id"])}', f'day: {ts(r["day"])}', f'kind: {ts(r["kind"])}', f'title: {ts(r["title"])}', f'place: P.{r["place"]}']
    L.append("  {")
    L.append("    " + ", ".join(parts) + ",")
    L.append(f'    start: {ts(r["start"])}, end: {ts(r["end"])},')
    if "flex" in r:
        f = r["flex"]
        fp = [f'min: {f["min"]}', f'priority: {ts(f["priority"])}']
        for k in ("notBefore", "deadline", "shortNote"):
            if k in f:
                fp.append(f"{k}: {ts(f[k])}")
        for k in ("daylight", "open"):
            if k in f:
                fp.append(f"{k}: true")
        L.append("    flex: { " + ", ".join(fp) + " },")
    L.append(f'    todo: {ts(r["todo"])},')
    if "tips" in r:
        L.append(f'    tips: {ts(r["tips"])},')
    if "backup" in r:
        L.append(f'    backup: {ts(r["backup"])},')
    L.append("  },")
L.append("];")
L.append("")
L.append("export const TRIP_START = STOPS[0].start;")
L.append(f'export const TRIP_END = {ts(stops_ts[-1]["end"])};')
L.append("")
L.append("export const PREP_TODO = [")
for p in PREP:
    L.append(f"  {ts(p)},")
L.append("];")
L.append("")
open(f"{OUT}/trip.ts", "w").write("\n".join(L))
print("points", {k: len(v) for k, v in routes.items()})
