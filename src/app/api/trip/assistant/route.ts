import Anthropic from "@anthropic-ai/sdk";
import { DAYS, type DayId, type LatLng, type StopKind } from "@/data/trip";
import { ASSISTANT_SYSTEM, BRIEFING_REQUEST } from "@/lib/trip/assistant-prompt";
import { passOk } from "@/lib/trip/auth";
import { conditionsAt, detour, findPlaces, fuelPlan, PLACE_KINDS, routeOutlook } from "@/lib/trip/live";
import type { Edit } from "@/lib/trip/store";

export const maxDuration = 300;
export const dynamic = "force-dynamic";

const MODEL = "claude-opus-5-5";
/** $ per million tokens for MODEL, and per web search, for the running cost shown on the page. */
const PRICE = { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5, webSearch: 0.01 };
const MAX_TURNS = 10;
const TIME_BUDGET_MS = 240000;

type CtxStop = { id: string; day: DayId; kind: StopKind; title: string; place: string; placeId?: string; lat: number; lng: number; when: string; status: string };
type Body = {
  kind: "chat" | "briefing";
  text?: string;
  transcript?: { role: "user" | "assistant"; text: string }[];
  ctx: { now: string; nowMs: number; pos: LatLng | null; day: DayId; guidance: string; nextId: string | null; itinerary: CtxStop[]; lastFill?: { pos: LatLng; at: number } | null };
};

type Tool = Anthropic.Beta.BetaToolUnion;
const num = { type: "number" } as const;
const str = { type: "string" } as const;

const TOOLS: Tool[] = [
  {
    name: "get_conditions",
    description:
      "Live weather for one spot: hourly forecast for the next hours, active National Weather Service alerts, and the nearest state road sensor's pavement temperature and surface state. Use it for a town, a pass, or where they are now.",
    input_schema: { type: "object", properties: { lat: num, lng: num, hours: { type: "number", description: "How many forecast hours to return, 2 to 12. Default 6." } }, required: ["lat", "lng"], additionalProperties: false },
  },
  {
    name: "route_outlook",
    description:
      "Conditions along the rest of one day's planned route, sampled about every 70 miles, each at the hour they would reach it: forecast, alerts and road sensor. This is the tool for 'how is the road ahead'. Starts from their GPS position when there is one, else from the start of that day.",
    input_schema: { type: "object", properties: { day: { type: "string", enum: DAYS.map((d) => d.id), description: "Day id from the context. Default is today." } }, additionalProperties: false },
  },
  {
    name: "find_places",
    description:
      "Named places of one kind near a point, from OpenStreetMap, nearest first, with coordinates. Good for candidates and coordinates; it has no ratings or prices and can be incomplete or unavailable, so confirm with web_search.",
    input_schema: {
      type: "object",
      properties: { kind: { type: "string", enum: PLACE_KINDS }, lat: num, lng: num, radius_miles: { type: "number", description: "1 to 60. Default 10." } },
      required: ["kind", "lat", "lng"],
      additionalProperties: false,
    },
  },
  {
    name: "detour_time",
    description:
      "Extra driving minutes and miles to visit a place on the way, against driving straight on. By default it measures from their current position (or the stop they are at) to the next planned stop. Pass from/to coordinates to measure between other points.",
    input_schema: {
      type: "object",
      properties: { via_lat: num, via_lng: num, from_lat: num, from_lng: num, to_lat: num, to_lng: num },
      required: ["via_lat", "via_lng"],
      additionalProperties: false,
    },
  },
  {
    name: "add_stop",
    description: "Add a stop to the itinerary on the page. It is placed right after an existing stop and the page re-times the rest of the day. Only when they asked for it or agreed to it.",
    input_schema: {
      type: "object",
      properties: {
        after_stop_id: { type: "string", description: "Id of the existing stop it follows, from the context itinerary." },
        title: { type: "string", description: "Short title for the list, e.g. 'Lunch · Taste of India'." },
        kind: { type: "string", enum: ["visit", "food", "stay"] },
        place_name: str,
        lat: num,
        lng: num,
        address: { type: "string", description: "Address or name a maps app can navigate to." },
        minutes: { type: "number", description: "How long they will spend there." },
        priority: { type: "string", enum: ["must", "nice", "optional"] },
        notes: { type: "array", items: str, description: "One to three short checklist lines." },
      },
      required: ["after_stop_id", "title", "kind", "place_name", "lat", "lng", "address", "minutes"],
      additionalProperties: false,
    },
  },
  {
    name: "update_stop",
    description: "Change an existing stop: its title, how long it lasts, or its checklist notes and warnings. Only the fields you pass change.",
    input_schema: {
      type: "object",
      properties: { stop_id: str, title: str, minutes: num, notes: { type: "array", items: str }, warnings: { type: "array", items: str } },
      required: ["stop_id"],
      additionalProperties: false,
    },
  },
  {
    name: "remove_stop",
    description: "Remove a stop from the itinerary. Not for overnight stops, the Chicago evening or the Waterloo lunch unless they asked for exactly that.",
    input_schema: { type: "object", properties: { stop_id: str }, required: ["stop_id"], additionalProperties: false },
  },
  {
    name: "set_hotel",
    description: "Put a chosen hotel on the itinerary for the night that ends a day. It replaces the town-centre placeholder on that night's stop and the next morning's check-out, so navigation goes to the hotel.",
    input_schema: {
      type: "object",
      properties: {
        day: { type: "string", enum: DAYS.map((d) => d.id), description: "The day whose night it is." },
        name: str,
        lat: num,
        lng: num,
        address: str,
        booked: { type: "boolean", description: "True only if they said they have booked it." },
        price_note: { type: "string", description: "E.g. '$84 total, free breakfast, cancel by 6 pm'." },
      },
      required: ["day", "name", "lat", "lng", "address", "booked"],
      additionalProperties: false,
    },
  },
  {
    name: "fuel_plan",
    description:
      "Fuel status and where to fill: estimated miles since the last fill-up, range left (the car does about 400 mi on a full tank, planned at 85% in winter), range left on arrival at each upcoming planned stop, the latest stop they can reach with a quarter tank in reserve, and AAA average gas prices for each state on the route. Call it for any question about gas, and in briefings when the tank may be under half.",
    input_schema: { type: "object", properties: { miles_since_fill: { type: "number", description: "Only if they told you the trip meter or miles since filling. Otherwise leave out." } }, additionalProperties: false },
  },
  {
    name: "log_fillup",
    description: "Record that they just filled the tank, so later fuel estimates start from here. Use when they say they filled up. Defaults to their current position.",
    input_schema: { type: "object", properties: { lat: num, lng: num }, additionalProperties: false },
  },
  { type: "web_search_20260209", name: "web_search", max_uses: 12 },
  { type: "web_fetch_20260209", name: "web_fetch", max_uses: 6 },
];

const STATUS: Record<string, string> = {
  get_conditions: "Checking the weather and road sensors",
  route_outlook: "Checking the road ahead",
  find_places: "Looking for places nearby",
  detour_time: "Working out the detour",
  add_stop: "Adding it to the itinerary",
  update_stop: "Updating the itinerary",
  remove_stop: "Updating the itinerary",
  set_hotel: "Putting the hotel on the itinerary",
  fuel_plan: "Working out the fuel",
  log_fillup: "Logging the fill-up",
  web_search: "Searching the web",
  web_fetch: "Reading a page",
};

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isStr = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;
const okPos = (lat: unknown, lng: unknown): lat is number => isNum(lat) && isNum(lng) && Math.abs(lat) <= 90 && Math.abs(lng as number) <= 180;
const lines = (v: unknown, max: number) => (Array.isArray(v) ? v.filter(isStr).map((s) => s.slice(0, 200)).slice(0, max) : []);

/** Run one of our own tools. Returns the text for the model and any itinerary edits for the page. */
async function runTool(name: string, raw: unknown, body: Body): Promise<{ text: string; edits?: Edit[]; isError?: boolean }> {
  const a = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const { ctx } = body;
  const stopById = (id: unknown) => ctx.itinerary.find((s) => s.id === id);
  const bad = (text: string) => ({ text, isError: true });
  const here = (): LatLng | null => {
    if (ctx.pos) return ctx.pos;
    const cur = ctx.itinerary.find((s) => s.status === "now") ?? ctx.itinerary.find((s) => s.status === "later");
    return cur ? [cur.lat, cur.lng] : null;
  };

  switch (name) {
    case "get_conditions": {
      if (!okPos(a.lat, a.lng)) return bad("lat and lng are required numbers.");
      const hours = isNum(a.hours) ? Math.min(12, Math.max(2, Math.round(a.hours))) : 6;
      return { text: await conditionsAt([a.lat, a.lng as number], undefined, hours) };
    }
    case "route_outlook": {
      const day = DAYS.some((d) => d.id === a.day) ? (a.day as DayId) : ctx.day;
      return { text: await routeOutlook(day, day === ctx.day ? ctx.pos : null, ctx.nowMs) };
    }
    case "find_places": {
      if (!okPos(a.lat, a.lng) || !isStr(a.kind)) return bad("kind, lat and lng are required.");
      return { text: await findPlaces(a.kind, [a.lat, a.lng as number], isNum(a.radius_miles) ? a.radius_miles : 10) };
    }
    case "detour_time": {
      if (!okPos(a.via_lat, a.via_lng)) return bad("via_lat and via_lng are required numbers.");
      const from: LatLng | null = okPos(a.from_lat, a.from_lng) ? [a.from_lat, a.from_lng as number] : here();
      const next = stopById(ctx.nextId);
      const to: LatLng | null = okPos(a.to_lat, a.to_lng) ? [a.to_lat, a.to_lng as number] : next ? [next.lat, next.lng] : null;
      if (!from || !to) return bad("No starting point or next stop is known. Pass from and to coordinates.");
      return { text: await detour(from, [a.via_lat, a.via_lng as number], to) };
    }
    case "add_stop": {
      const after = stopById(a.after_stop_id);
      if (!after) return bad("after_stop_id is not a stop id from the context itinerary.");
      if (!okPos(a.lat, a.lng) || !isStr(a.title) || !isStr(a.place_name) || !isStr(a.address) || !isNum(a.minutes)) return bad("title, place_name, lat, lng, address and minutes are required.");
      const kind: StopKind = a.kind === "food" || a.kind === "stay" ? a.kind : "visit";
      const edit: Edit = {
        op: "add",
        id: `ai-${Date.now().toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`,
        day: after.day,
        afterId: after.id,
        kind,
        title: a.title.slice(0, 80),
        placeName: a.place_name.slice(0, 80),
        pos: [a.lat, a.lng as number],
        nav: a.address.slice(0, 160),
        minutes: Math.min(600, Math.max(5, Math.round(a.minutes))),
        priority: a.priority === "must" || a.priority === "optional" ? a.priority : "nice",
        todo: lines(a.notes, 4),
      };
      return { text: `Added "${edit.title}" after "${after.title}" with id ${edit.id}. The page re-times the rest of the day.`, edits: [edit] };
    }
    case "update_stop": {
      const s = stopById(a.stop_id);
      if (!s) return bad("stop_id is not a stop id from the context itinerary.");
      const edit: Edit = { op: "update", id: s.id };
      if (isStr(a.title)) edit.title = a.title.slice(0, 80);
      if (isNum(a.minutes)) edit.minutes = Math.min(600, Math.max(5, Math.round(a.minutes)));
      if (Array.isArray(a.notes)) edit.todo = lines(a.notes, 6);
      if (Array.isArray(a.warnings)) edit.tips = lines(a.warnings, 3);
      if (Object.keys(edit).length === 2) return bad("Nothing to change: pass title, minutes, notes or warnings.");
      return { text: `Updated "${s.title}".`, edits: [edit] };
    }
    case "remove_stop": {
      const s = stopById(a.stop_id);
      if (!s) return bad("stop_id is not a stop id from the context itinerary.");
      if (s.kind === "drive" || s.kind === "home") return bad("That row is part of the drive itself and cannot be removed.");
      return { text: `Removed "${s.title}".`, edits: [{ op: "remove", id: s.id }] };
    }
    case "set_hotel": {
      if (!DAYS.some((d) => d.id === a.day)) return bad("day must be a day id from the context.");
      if (!okPos(a.lat, a.lng) || !isStr(a.name) || !isStr(a.address)) return bad("name, lat, lng and address are required.");
      const dayIdx = DAYS.findIndex((d) => d.id === a.day);
      const night = ctx.itinerary.filter((s) => s.day === a.day && s.kind === "stay").at(-1);
      if (!night) return bad("That day has no overnight stop.");
      const nextDay = DAYS[dayIdx + 1];
      const morning = nextDay ? ctx.itinerary.find((s) => s.day === nextDay.id && s.kind === "stay") : undefined;
      const place = { name: a.name.slice(0, 80), pos: [a.lat, a.lng as number] as LatLng, nav: `${a.name}, ${a.address}`.slice(0, 200) };
      const price = isStr(a.price_note) ? a.price_note.slice(0, 120) : "";
      const edits: Edit[] = [
        { op: "update", id: night.id, title: `Night at ${place.name}`, place, booked: a.booked === true ? `Booked${price ? ` · ${price}` : ""}` : "", todo: [a.booked === true ? "Booked" : "Not booked yet: book before you arrive", ...(price ? [price] : []), a.address.slice(0, 160), "Park under a light, bring valuables inside"] },
      ];
      if (morning) edits.push({ op: "update", id: morning.id, title: `Check out · ${place.name}`, place });
      return { text: `Set ${place.name} as the hotel for ${a.day}${a.booked === true ? " (booked)" : " (not booked yet)"}.`, edits };
    }
    case "fuel_plan": {
      const ahead = ctx.itinerary.filter((s) => s.kind !== "drive" && (s.status === "now" || s.status === "later")).map((s) => ({ id: s.id, title: s.title, place: s.place, pos: [s.lat, s.lng] as LatLng, baseId: s.placeId }));
      return { text: await fuelPlan({ pos: ctx.pos, lastFill: ctx.lastFill?.pos ?? null, ahead, rangeMi: 400, milesSinceFill: isNum(a.miles_since_fill) && a.miles_since_fill >= 0 ? a.miles_since_fill : undefined }) };
    }
    case "log_fillup": {
      const at: LatLng | null = okPos(a.lat, a.lng) ? [a.lat, a.lng as number] : here();
      if (!at) return bad("No position known. Pass lat and lng of where they filled up.");
      return { text: "Logged a full tank here. Fuel estimates now start from this point.", edits: [{ op: "fuel", id: `fuel-${Date.now().toString(36)}`, pos: at, at: ctx.nowMs }] };
    }
    default:
      return bad(`Unknown tool ${name}.`);
  }
}

function contextBlock(body: Body): string {
  const { ctx } = body;
  const rows = ctx.itinerary.map((s) => `${s.id} | ${s.day} | ${s.kind} | ${s.status} | ${s.when} | ${s.title} | ${s.place} (${s.lat.toFixed(4)}, ${s.lng.toFixed(4)})`);
  const recent = (body.transcript ?? []).slice(-10).map((m) => `${m.role === "user" ? "Them" : "You"}: ${m.text.slice(0, 1200)}`);
  return [
    "<context>",
    `Now: ${ctx.now}`,
    ctx.pos ? `GPS position: ${ctx.pos[0].toFixed(4)}, ${ctx.pos[1].toFixed(4)}` : "GPS position: not shared, go by the schedule",
    `Today is day ${ctx.day}. The page currently says: ${ctx.guidance}`,
    ctx.nextId ? `Next planned stop id: ${ctx.nextId}` : "",
    ctx.lastFill ? `Last logged fill-up: ${new Date(ctx.lastFill.at).toISOString()} at ${ctx.lastFill.pos[0].toFixed(3)}, ${ctx.lastFill.pos[1].toFixed(3)}` : "No fill-up logged yet: the tank was full leaving home.",
    "Itinerary (id | day | kind | status | planned time | title | place):",
    ...rows,
    "</context>",
    recent.length ? `<recent_conversation>\n${recent.join("\n")}\n</recent_conversation>` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

function validBody(b: unknown): b is Body {
  if (!b || typeof b !== "object") return false;
  const x = b as Body;
  if (x.kind !== "chat" && x.kind !== "briefing") return false;
  if (x.kind === "chat" && (!isStr(x.text) || x.text.length > 2000)) return false;
  const c = x.ctx;
  if (!c || !isStr(c.now) || !isNum(c.nowMs) || !DAYS.some((d) => d.id === c.day) || !Array.isArray(c.itinerary) || c.itinerary.length > 120) return false;
  if (c.pos !== null && !(Array.isArray(c.pos) && okPos(c.pos[0], c.pos[1]))) return false;
  if (x.transcript && (!Array.isArray(x.transcript) || x.transcript.length > 40)) return false;
  return c.itinerary.every((s) => isStr(s.id) && isStr(s.title) && isNum(s.lat) && isNum(s.lng));
}

export async function POST(req: Request) {
  if (!process.env.ANTHROPIC_API_KEY || !process.env.TRIP_PASSCODE) {
    return Response.json({ error: "The assistant is not set up on the server yet." }, { status: 503 });
  }
  if (!passOk(req.headers.get("x-trip-pass"))) {
    return Response.json({ error: "Wrong passcode." }, { status: 401 });
  }
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Bad request." }, { status: 400 });
  }
  if (!validBody(body)) return Response.json({ error: "Bad request." }, { status: 400 });
  const input = body;

  const client = new Anthropic();
  const enc = new TextEncoder();
  const started = Date.now();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (o: Record<string, unknown>) => controller.enqueue(enc.encode(`${JSON.stringify(o)}\n`));
      const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, searches: 0 };
      const messages: Anthropic.Beta.BetaMessageParam[] = [
        { role: "user", content: `${contextBlock(input)}\n\n${input.kind === "briefing" ? BRIEFING_REQUEST : input.text}` },
      ];
      let wroteText = false;

      try {
        for (let turn = 0; turn < MAX_TURNS; turn++) {
          const run = client.beta.messages.stream(
            {
              model: MODEL,
              max_tokens: 6000,
              betas: ["server-side-fallback-2026-07-01"],
              fallbacks: "default",
              output_config: { effort: input.kind === "briefing" ? "low" : "medium" },
              system: [{ type: "text", text: ASSISTANT_SYSTEM, cache_control: { type: "ephemeral" } }],
              tools: TOOLS,
              messages,
            },
            { signal: req.signal },
          );

          let gap = wroteText;
          for await (const ev of run) {
            if (ev.type === "content_block_start") {
              const b = ev.content_block;
              if (b.type === "tool_use" || b.type === "server_tool_use") send({ t: "status", d: STATUS[b.name] ?? "Working on it" });
            } else if (ev.type === "content_block_delta" && ev.delta.type === "text_delta") {
              if (gap) {
                send({ t: "text", d: "\n\n" });
                gap = false;
              }
              send({ t: "text", d: ev.delta.text });
              wroteText = true;
            }
          }
          const msg = await run.finalMessage();
          usage.input += msg.usage.input_tokens;
          usage.output += msg.usage.output_tokens;
          usage.cacheRead += msg.usage.cache_read_input_tokens ?? 0;
          usage.cacheWrite += msg.usage.cache_creation_input_tokens ?? 0;
          usage.searches += msg.usage.server_tool_use?.web_search_requests ?? 0;

          if (msg.stop_reason === "refusal") {
            send({ t: "text", d: wroteText ? "\n\nI can't help with that one." : "I can't help with that one." });
            break;
          }
          messages.push({ role: "assistant", content: msg.content as Anthropic.Beta.BetaContentBlockParam[] });
          if (msg.stop_reason === "pause_turn") continue;
          if (msg.stop_reason !== "tool_use") {
            if (msg.stop_reason === "max_tokens") send({ t: "text", d: "\n\n(Cut short. Ask me to continue.)" });
            break;
          }

          const calls = msg.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use");
          const overTime = Date.now() - started > TIME_BUDGET_MS;
          const results = await Promise.all(
            calls.map(async (c): Promise<Anthropic.Beta.BetaToolResultBlockParam> => {
              if (overTime) return { type: "tool_result", tool_use_id: c.id, content: "Out of time for this reply. Answer now with what you have.", is_error: true };
              try {
                const r = await runTool(c.name, c.input, input);
                if (r.edits?.length) send({ t: "edits", d: r.edits, label: r.text });
                return { type: "tool_result", tool_use_id: c.id, content: r.text, is_error: r.isError };
              } catch (e) {
                return { type: "tool_result", tool_use_id: c.id, content: `Tool failed: ${(e as Error).message}`, is_error: true };
              }
            }),
          );
          messages.push({ role: "user", content: results });
        }
      } catch (e) {
        if (req.signal.aborted) {
          controller.close();
          return;
        }
        let d = "Something went wrong reaching the assistant. Try again.";
        if (e instanceof Anthropic.AuthenticationError) d = "The API key was rejected. Check ANTHROPIC_API_KEY on the server.";
        else if (e instanceof Anthropic.PermissionDeniedError) d = "The API key is not allowed to use this model.";
        else if (e instanceof Anthropic.RateLimitError) d = "Rate limited. Wait a minute and ask again.";
        else if (e instanceof Anthropic.BadRequestError) d = `The request was rejected: ${e.message.slice(0, 200)}`;
        else if (e instanceof Anthropic.APIError && e.status === 402) d = "Out of API credit.";
        else if (e instanceof Anthropic.APIError && (e.status ?? 0) >= 500) d = "Claude is having trouble right now. Try again in a minute.";
        send({ t: "error", d });
      }

      const cost = (usage.input * PRICE.input + usage.output * PRICE.output + usage.cacheRead * PRICE.cacheRead + usage.cacheWrite * PRICE.cacheWrite) / 1e6 + usage.searches * PRICE.webSearch;
      send({ t: "done", cost: Number(cost.toFixed(4)) });
      controller.close();
    },
  });

  return new Response(stream, { headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store", "X-Accel-Buffering": "no" } });
}
