// Stand-in for Supabase (PostgREST views) and Data Dragon so the /otp pages
// render without network access. Used by the Playwright UI tests:
//   SUPABASE_URL=http://127.0.0.1:4010 OTP_DDRAGON_URL=http://127.0.0.1:4010/dd
// Data is synthetic and deterministic, sized to stress mobile layouts
// (long champion and player names, many matchups, every column filled).
import http from "node:http";
import zlib from "node:zlib";

const PORT = Number(process.env.MOCK_PORT || 4010);
const VERSION = "15.23.1";

// ---- Data Dragon ----
const CHAMPIONS = [
  ["Ahri", 103, "Ahri", "the Nine-Tailed Fox"],
  ["Aatrox", 266, "Aatrox", "the Darkin Blade"],
  ["Nunu", 20, "Nunu & Willump", "the Boy and His Yeti"],
  ["KogMaw", 96, "Kog'Maw", "the Mouth of the Abyss"],
  ["Zed", 238, "Zed", "the Master of Shadows"],
  ["Yasuo", 157, "Yasuo", "the Unforgiven"],
  ["Fiddlesticks", 9, "Fiddlesticks", "the Ancient Fear"],
  ["JarvanIV", 59, "Jarvan IV", "the Exemplar of Demacia"],
  ["TwistedFate", 4, "Twisted Fate", "the Card Master"],
  ["MasterYi", 11, "Master Yi", "the Wuju Bladesman"],
  ["MissFortune", 21, "Miss Fortune", "the Bounty Hunter"],
  ["Mordekaiser", 82, "Mordekaiser", "the Iron Revenant"],
  ["Heimerdinger", 74, "Heimerdinger", "the Revered Inventor"],
  ["Blitzcrank", 53, "Blitzcrank", "the Great Steam Golem"],
  ["Thresh", 412, "Thresh", "the Chain Warden"],
  ["Jinx", 222, "Jinx", "the Loose Cannon"],
  ["LeeSin", 64, "Lee Sin", "the Blind Monk"],
  ["Riven", 92, "Riven", "the Exile"],
  ["Darius", 122, "Darius", "the Hand of Noxus"],
  ["Garen", 86, "Garen", "the Might of Demacia"],
  ["Katarina", 55, "Katarina", "the Sinister Blade"],
  ["Syndra", 134, "Syndra", "the Dark Sovereign"],
  ["Vayne", 67, "Vayne", "the Night Hunter"],
  ["Ezreal", 81, "Ezreal", "the Prodigal Explorer"],
  ["Lulu", 117, "Lulu", "the Fae Sorceress"],
  ["Nautilus", 111, "Nautilus", "the Titan of the Depths"],
  ["Kayn", 141, "Kayn", "the Shadow Reaper"],
  ["Graves", 104, "Graves", "the Outlaw"],
  ["Camille", 164, "Camille", "the Steel Shadow"],
  ["Fiora", 114, "Fiora", "the Grand Duelist"],
  ["Sylas", 517, "Sylas", "the Unshackled"],
  ["Viego", 234, "Viego", "the Ruined King"],
];
const ITEMS = {
  3157: "Zhonya's Hourglass", 6655: "Luden's Companion", 4645: "Shadowflame", 3089: "Rabadon's Deathcap",
  3135: "Void Staff", 3020: "Sorcerer's Shoes", 3047: "Plated Steelcaps", 3111: "Mercury's Treads",
  3158: "Ionian Boots of Lucidity", 3006: "Berserker's Greaves", 6630: "Goredrinker", 3071: "Black Cleaver",
  3053: "Sterak's Gage", 6333: "Death's Dance", 3074: "Ravenous Hydra", 3165: "Morellonomicon",
};
const STYLE = (id, key, name, slots) => ({
  id, key, name, icon: `perk-images/Styles/${key}.png`,
  slots: slots.map((s) => ({ runes: s.map(([rid, rkey, rname]) => ({ id: rid, key: rkey, name: rname, icon: `perk-images/Styles/${key}/${rkey}.png` })) })),
});
const RUNES = [
  STYLE(8100, "Domination", "Domination", [
    [[8112, "Electrocute", "Electrocute"], [8128, "DarkHarvest", "Dark Harvest"]],
    [[8126, "CheapShot", "Cheap Shot"], [8139, "TasteOfBlood", "Taste of Blood"]],
    [[8138, "EyeballCollection", "Eyeball Collection"]],
    [[8135, "TreasureHunter", "Treasure Hunter"], [8105, "RelentlessHunter", "Relentless Hunter"]],
  ]),
  STYLE(8200, "Sorcery", "Sorcery", [
    [[8229, "ArcaneComet", "Arcane Comet"]],
    [[8226, "ManaflowBand", "Manaflow Band"]],
    [[8210, "Transcendence", "Transcendence"]],
    [[8237, "Scorch", "Scorch"], [8236, "GatheringStorm", "Gathering Storm"]],
  ]),
  STYLE(8000, "Precision", "Precision", [
    [[8010, "Conqueror", "Conqueror"]],
    [[9111, "Triumph", "Triumph"]],
    [[9104, "LegendAlacrity", "Legend: Alacrity"]],
    [[8299, "LastStand", "Last Stand"]],
  ]),
];

function crc32(buf) {
  let c, crc = ~0;
  for (const b of buf) { c = (crc ^ b) & 0xff; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crc = (crc >>> 8) ^ c; }
  return ~crc >>> 0;
}
function png(w, h, [r, g, b]) {
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const row = Buffer.alloc(1 + w * 3);
  for (let x = 0; x < w; x++) { row[1 + x * 3] = r; row[2 + x * 3] = g; row[3 + x * 3] = b; }
  const raw = Buffer.concat(Array.from({ length: h }, () => row));
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
const hashColor = (s) => { let h = 0; for (const ch of s) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return [60 + (h % 150), 60 + ((h >> 8) % 150), 90 + ((h >> 16) % 150)]; };
const imageCache = new Map();
function image(path, w, h) {
  if (!imageCache.has(path)) imageCache.set(path, png(w, h, hashColor(path)));
  return imageCache.get(path);
}

// ---- Supabase views ----
const PLATFORMS = ["na1", "euw1", "kr"];
const POSITIONS = ["TOP", "JUNGLE", "MIDDLE", "BOTTOM", "UTILITY"];
const rand = (seed) => { let x = seed >>> 0 || 1; return () => ((x = (x * 1664525 + 1013904223) >>> 0) / 2 ** 32); };
const champKeys = CHAMPIONS.map((c) => c[1]);

const championStats = [];
const oneTricks = [];
for (const [, key] of CHAMPIONS) {
  const r = rand(key * 7);
  const main = POSITIONS[key % 5];
  for (const platform of PLATFORMS) {
    oneTricks.push({ champion_id: key, platform, one_tricks: 3 + Math.floor(r() * 60) });
    for (const position of POSITIONS) {
      const games = position === main ? 200 + Math.floor(r() * 3000) : r() < 0.35 ? Math.floor(r() * 120) : 0;
      if (!games) continue;
      championStats.push({ champion_id: key, platform, position, games, wins: Math.round(games * (0.44 + r() * 0.12)), latest_patch: "15.23" });
    }
  }
}

function perChampion(champion, platforms, position = "MIDDLE", make) {
  const out = [];
  for (const platform of platforms) {
    const r = rand(champion * 13 + platform.length * 101 + position.length);
    out.push(...make(r, platform));
  }
  return out;
}
const sr = (r, games) => ({ games, wins: Math.round(games * (0.42 + r() * 0.16)) });
const wp = (r, games) => ({ wp_games: Math.floor(games * 0.8), wp_wins: Math.round(games * 0.8 * (0.45 + r() * 0.1)), wp_sum: games * 0.8 * (0.45 + r() * 0.1) });
const BUILDS = [[6655, 4645, 3089], [3157, 6655, 3135], [6630, 3071, 3053], [3074, 6333, 3053], [6655, 3089, 3135], [3165, 4645, 3157]];
const BOOTS = [3020, 3047, 3111, 3158];
const RUNE_PAGES = [
  { keystone: 8112, primary_style: 8100, sub_style: 8200, perks: [8112, 8139, 8138, 8135, 8226, 8210] },
  { keystone: 8229, primary_style: 8200, sub_style: 8100, perks: [8229, 8226, 8210, 8237, 8139, 8135] },
  { keystone: 8010, primary_style: 8000, sub_style: 8100, perks: [8010, 9111, 9104, 8299, 8126, 8105] },
  { keystone: 8128, primary_style: 8100, sub_style: 8000, perks: [8128, 8126, 8138, 8105, 9111, 8299] },
];
const SKILLS = ["Q > W > E", "Q > E > W", "W > Q > E", "E > Q > W"];
const NAMES = ["Faker", "ThisNameIs16Chrs", "류승민", "Ein schöner Name", "x", "AhriMainForever", "보고싶다", "TheLongestTagHere"];
const TIERS = ["CHALLENGER", "GRANDMASTER", "MASTER"];

const VIEWS = {
  otp_champion_stats: (f) => championStats.filter((s) => match(s, f)),
  otp_champion_one_tricks: (f) => oneTricks.filter((s) => match(s, f)),
  otp_build_stats: (f) => perChampion(f.champion_id, f.platform, f.position, (r) => BUILDS.map((core_items, i) => { const g = Math.max(1, Math.floor((400 / (i + 1)) * r())); return { core_items, ...sr(r, g), ...wp(r, g) }; })),
  otp_boots_stats: (f) => perChampion(f.champion_id, f.platform, f.position, (r) => BOOTS.map((boots, i) => ({ boots, ...sr(r, Math.max(1, Math.floor((500 / (i + 1)) * r()))) }))),
  otp_rune_stats: (f) => perChampion(f.champion_id, f.platform, f.position, (r) => RUNE_PAGES.map((p, i) => ({ ...p, ...sr(r, Math.max(1, Math.floor((500 / (i + 1)) * r()))) }))),
  otp_skill_stats: (f) => perChampion(f.champion_id, f.platform, f.position, (r) => SKILLS.map((skill_max, i) => ({ skill_max, ...sr(r, Math.max(1, Math.floor((600 / (i + 1)) * r()))) }))),
  otp_player_stats: (f) => perChampion(f.champion_id, f.platform, f.position, (r, platform) => NAMES.map((game_name, i) => ({
    puuid: `${platform}-${i}`, platform, game_name: i === 4 ? null : game_name, tag_line: i === 7 ? "LONG5" : platform.toUpperCase().slice(0, 3),
    tier: TIERS[i % 3], league_points: Math.floor(r() * 1800), ...sr(r, 20 + Math.floor(r() * 300)),
  }))),
  otp_matchup_stats: (f) => perChampion(f.champion_id, f.platform, f.position, (r) => champKeys.filter((k) => k !== f.champion_id).map((opponent_champion_id) => {
    const games = 1 + Math.floor(r() * 180);
    const lane_games = Math.floor(games * 0.9);
    const lane_wins = Math.floor(lane_games * r() * 0.6);
    const wp15_games = Math.floor(games * 0.8);
    return {
      opponent_champion_id, ...sr(r, games), lane_games, lane_wins, lane_losses: Math.floor((lane_games - lane_wins) * r()),
      gold_diff_15_sum: Math.round((r() - 0.5) * 1600 * lane_games), xp_diff_15_sum: Math.round((r() - 0.5) * 1200 * lane_games),
      wp15_games, wp15_sum: wp15_games * (0.4 + r() * 0.2),
    };
  })),
  otp_matchup_build_stats: (f) => VIEWS.otp_build_stats(f).slice(0, 4),
  otp_matchup_rune_stats: (f) => VIEWS.otp_rune_stats(f).slice(1),
  otp_matchup_skill_stats: (f) => VIEWS.otp_skill_stats(f).slice(0, 2),
  // Every prefix of the builds above: path = the first 1, 2 or 3 items.
  otp_spike_stats: (f) => perChampion(f.champion_id, f.platform, f.position, (r, platform) => {
    const paths = new Map(BUILDS.flatMap((b) => [1, 2, 3].map((k) => [b.slice(0, k).join("-"), b.slice(0, k)])));
    return [...paths.values()].map((path) => {
      const k = path.length;
      const s = sr(r, 30 + Math.floor((600 / k) * r()));
      const wp_games = s.games;
      return {
        platform, path, ...s, wp_games, wp_sum: wp_games * (0.47 + r() * 0.08), dw_sum: wp_games * (r() - 0.5) * 0.12,
        sec_sum: s.games * (660 + 420 * (k - 1)), dur_sum: s.games * (1500 + 180 * k),
      };
    });
  }),
  otp_wp_model: () => [{ trained_at: "2026-11-27T00:00:00Z", samples: 48210, accuracy: 0.741, ece: 0.012 }],
};

function match(row, f) {
  if (f.champion_id !== undefined && row.champion_id !== f.champion_id) return false;
  if (f.platform && !f.platform.includes(row.platform)) return false;
  if (f.position && row.position !== f.position) return false;
  return true;
}

function parseFilters(params) {
  const f = {};
  for (const [k, v] of params) {
    if (v.startsWith("eq.")) f[k] = /_id$/.test(k) ? Number(v.slice(3)) : v.slice(3);
    else if (v.startsWith("in.(")) f[k] = v.slice(4, -1).split(",");
  }
  if (f.platform && !Array.isArray(f.platform)) f.platform = [f.platform];
  f.platform ??= PLATFORMS;
  return f;
}

const json = (res, body) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };

http.createServer((req, res) => {
  const url = new URL(req.url, "http://localhost");
  const p = url.pathname;
  if (p === "/health") return json(res, { ok: true });
  if (p.startsWith("/rest/v1/")) {
    const name = p.slice("/rest/v1/".length);
    const make = VIEWS[name];
    if (!make) { res.writeHead(404); return res.end(`unknown view ${name}`); }
    const offset = Number(url.searchParams.get("offset") || 0);
    const limit = Number(url.searchParams.get("limit") || 1000);
    return json(res, make(parseFilters(url.searchParams)).slice(offset, offset + limit));
  }
  if (p === "/dd/api/versions.json") return json(res, [VERSION]);
  if (p.endsWith("/data/en_US/champion.json")) {
    return json(res, { data: Object.fromEntries(CHAMPIONS.map(([id, key, name, title]) => [id, { id, key: String(key), name, title }])) });
  }
  if (p.endsWith("/data/en_US/item.json")) return json(res, { data: Object.fromEntries(Object.entries(ITEMS).map(([k, name]) => [k, { name }])) });
  if (p.endsWith("/data/en_US/runesReforged.json")) return json(res, RUNES);
  if (p.startsWith("/dd/cdn/")) {
    const splash = p.includes("/splash/");
    res.writeHead(200, { "content-type": "image/png", "cache-control": "max-age=3600" });
    return res.end(splash ? image(p, 240, 140) : image(p, 8, 8));
  }
  res.writeHead(404);
  res.end("not found");
}).listen(PORT, "127.0.0.1", () => console.log(`otp mock on http://127.0.0.1:${PORT}`));
