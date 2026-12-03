// Turns the official auction list (data/auction-list-2027.csv, extracted from the published PDF)
// into a migration that makes it the auction pool of the active season.
//
//   node scripts/apply-auction-list.mjs            report only
//   node scripts/apply-auction-list.mjs --write    also write the migration
import { readFileSync, writeFileSync } from "node:fs";

const AGE_ON = new Date("2026-12-03");
// Official spelling -> name already in the catalogue, where they differ too much to match safely.
const ALIASES = {
  "allah mohammad ghazanfar": "AM Ghazanfar",
  "mujeeb ur rahman": "Mujeeb Rahman",
  "bevon jacobs": "Bevon-John Jacobs",
  "yash dalal": "Yashvardhan Dalal",
  "mohammed izhar": "Mohammad Izhar",
  "dan lawrence": "Daniel Lawrence",
  "will sutherland": "William Sutherland",
  "emanjot singh chahal": "Emanjot Chahal",
  "kunal singh rathore": "Kunal Rathore",
  "will o'rourke": "William Orourke",
  "varun bisht": "Varun Raj Singh Bisht",
  "eden apple tom": "Edhen Tom",
  "hrithik shokeen": "Hritik Shokeen",
  "praveen dubey": "Pravin Dubey",
  "luckyraj vaghela": "Luckyrajsinh Vaghela",
  "kumar kartikeya": "Kumar Kartikeya Singh",
  "satyanarayana raju": "PV.Satyanarayana Raju",
  "rakshan readdi": "C.Rakshann Readdi",
  "dheeraj kumar": "M.Dheeraj Kumar",
  "pugazhendi akash": "Akash Pugazhanthi",
  "yudhvir singh": "Yudhvir Singh Charak",
};
const FRANCHISES = new Set(["CSK", "MI", "RCB", "KKR", "SRH", "RR", "DC", "PBKS", "GT", "LSG"]);

function parseCsv(text) {
  const rows = [];
  let row = [], cell = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n") { row.push(cell.replace(/\r$/, "")); rows.push(row); row = []; cell = ""; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const [head, ...body] = rows;
  return body.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ""])));
}

const env = Object.fromEntries(
  readFileSync(".env.local", "utf8").split(/\r?\n/).map((l) => l.match(/^(NEXT_PUBLIC_[A-Z_]+)=(.*)$/)).filter(Boolean).map((m) => [m[1], m[2]]),
);
const key = env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
const get = async (path) => {
  const r = await fetch(`${env.NEXT_PUBLIC_SUPABASE_URL}/rest/v1/${path}`, { headers: { apikey: key, Authorization: `Bearer ${key}` } });
  if (!r.ok) throw new Error(`${path}: ${r.status} ${await r.text()}`);
  return r.json();
};

const list = parseCsv(readFileSync("data/auction-list-2027.csv", "utf8"));
const [season] = await get("seasons?select=id&is_active=eq.true");
const players = await get("players?select=id,slug,full_name,country,role&limit=2000");
const seasonRows = await get(`player_seasons?select=player_id,is_retained,is_available,franchise_id&season_id=eq.${season.id}&limit=2000`);
const bySeason = new Map(seasonRows.map((r) => [r.player_id, r]));

const norm = (s) => s.toLowerCase().replace(/[^a-z]/g, "");
const slugify = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
const byName = new Map(players.map((p) => [norm(p.full_name), p]));
const used = new Set();
const loose = [];
const added = [];

function match(row) {
  const name = `${row.first_name} ${row.surname}`;
  const alias = ALIASES[name.toLowerCase()];
  const exact = byName.get(norm(alias ?? name));
  if (exact) {
    if (alias) loose.push(`${name} -> ${exact.full_name}`);
    return exact;
  }
  // No guessing: different people share surnames and initials. Add spellings to ALIASES instead.
  return null;
}

const ROLE = { BATTER: "BAT", BOWLER: "BWL", "ALL-ROUNDER": "AR", WICKETKEEPER: "WK" };
const bowlingStyle = (v) => (v ? v.replace(/^RIGHT ARM /, "Right-arm ").replace(/^LEFT ARM /, "Left-arm ") : null);
const age = (dob) => {
  const [d, m, y] = dob.split("/").map(Number);
  let years = AGE_ON.getFullYear() - y;
  if (AGE_ON.getMonth() + 1 < m || (AGE_ON.getMonth() + 1 === m && AGE_ON.getDate() < d)) years--;
  return years;
};

const out = list.map((row) => {
  const role = ROLE[row.specialism];
  if (!role) throw new Error(`unknown specialism ${row.specialism}`);
  const team = row.team_2026 || null;
  if (team && !FRANCHISES.has(team)) throw new Error(`unknown team ${team}`);
  const found = match(row);
  const name = found?.full_name ?? `${row.first_name} ${row.surname}`;
  if (found) used.add(found.id);
  else added.push(`${name} (${role}, ${row.country})`);
  const stats = { Age: age(row.dob) };
  if (row.test_caps) stats.Tests = Number(row.test_caps);
  if (row.odi_caps) stats.ODIs = Number(row.odi_caps);
  if (row.t20_caps) stats.T20Is = Number(row.t20_caps);
  if (row.ipl_matches) stats["IPL matches"] = Number(row.ipl_matches);
  return {
    sr: Number(row.sr), slug: found?.slug ?? slugify(name), name, country: row.country, role,
    batting: row.bat_hand === "LHB" ? "Left-hand bat" : "Right-hand bat", bowling: bowlingStyle(row.bowling),
    overseas: row.country !== "India", capped: row.cua !== "Uncapped", base: Number(row.reserve_lakh),
    set: row.set, set_no: Number(row.set_no), team, stats,
  };
});

const slugs = new Set(out.map((p) => p.slug));
if (slugs.size !== out.length) throw new Error("two list entries resolved to the same player");

const retainedInList = out.filter((p) => players.some((x) => x.slug === p.slug && bySeason.get(x.id)?.is_retained));
const removed = players.filter((p) => !slugs.has(p.slug) && bySeason.get(p.id)?.is_available && !bySeason.get(p.id)?.is_retained);

console.log(`list ${out.length}; matched ${out.length - added.length}; new ${added.length}; leaving the pool ${removed.length}`);
console.log("\nloose matches:\n " + (loose.join("\n ") || "none"));
console.log("\nnew players:\n " + (added.join("\n ") || "none"));
console.log("\nin the list but marked retained:\n " + (retainedInList.map((p) => p.name).join("\n ") || "none"));
writeFileSync("data/auction-list-changes.txt",
  `New players (${added.length}):\n${added.join("\n")}\n\nRemoved from the pool (${removed.length}):\n${removed.map((p) => p.full_name).sort().join("\n")}\n\nMatched under a different spelling:\n${loose.join("\n")}\n`);

if (process.argv.includes("--write")) {
  if (retainedInList.length) throw new Error("resolve retained players before writing");
  const json = JSON.stringify(out.map((p) => ({ ...p, sr: undefined }))).replace(/\$list\$/g, "");
  writeFileSync("supabase/migrations/20261203000001_final_auction_list.sql",
`-- Official TATA IPL 2027 auction list (3 December 2026) becomes the auction pool, with its sets.
-- Generated by scripts/apply-auction-list.mjs from data/auction-list-2027.csv.

-- Seasons with a published list keep its sets: automatic set rebuilding is switched off for them.
alter table public.seasons add column official_sets boolean not null default false;

create or replace function public._rebuild_sets(p_season_id text)
returns void
language sql
security definer
set search_path = public
as $$
  with categorised as (
    select ps.player_id, ps.base_price_lakh, p.full_name,
      (ps.is_retained or not ps.is_available) as held,
      case
        when ps.is_marquee then 'M'
        else (case when p.is_capped then '' else 'U' end) ||
             (case p.role
                when 'BAT' then 'BA' when 'AR' then 'AL' when 'WK' then 'WK'
                else case
                  when coalesce(p.bowling_style, '') ~* '(fast|medium|pace|seam)' then 'FA'
                  when coalesce(p.bowling_style, '') ~* '(spin|slow|orthodox|chinaman|wrist)' then 'SP'
                  else 'FA' end
              end)
      end as cat
    from public.player_seasons ps
    join public.players p on p.id = ps.player_id
    where ps.season_id = p_season_id
  ),
  numbered as (
    select *, (row_number() over (partition by cat order by held, base_price_lakh desc, full_name) - 1) / 8 + 1 as n
    from categorised
  )
  update public.player_seasons ps set
    auction_set = numbered.cat || numbered.n,
    set_order = case
      when numbered.cat = 'M' then numbered.n
      else numbered.n * 100 + case numbered.cat
        when 'BA' then 1 when 'AL' then 2 when 'WK' then 3 when 'FA' then 4 when 'SP' then 5
        when 'UBA' then 6 when 'UAL' then 7 when 'UWK' then 8 when 'UFA' then 9 else 10 end
    end
  from numbered
  where ps.season_id = p_season_id and ps.player_id = numbered.player_id
    and not exists (select 1 from public.seasons s where s.id = p_season_id and s.official_sets);
$$;

do $apply$
declare
  v_season text := (select id from public.seasons where is_active);
  v_list jsonb := $list$${json}$list$::jsonb;
  v_count int;
begin
  insert into public.players as p (slug, full_name, country, role, batting_style, bowling_style, is_overseas, is_capped, stats, is_active)
  select r ->> 'slug', r ->> 'name', r ->> 'country', r ->> 'role', r ->> 'batting', r ->> 'bowling',
         (r ->> 'overseas')::boolean, (r ->> 'capped')::boolean, r -> 'stats', true
  from jsonb_array_elements(v_list) r
  on conflict (slug) do update set
    country = excluded.country, role = excluded.role, batting_style = excluded.batting_style,
    bowling_style = excluded.bowling_style, is_overseas = excluded.is_overseas, is_capped = excluded.is_capped,
    stats = excluded.stats, is_active = true, updated_at = now();

  -- Everyone not retained leaves the pool; the list then puts its players back in.
  update public.player_seasons set is_available = false, is_marquee = false, set_order = 100000
  where season_id = v_season and not is_retained;
  update public.player_seasons set is_marquee = false where season_id = v_season;

  insert into public.player_seasons (season_id, player_id, base_price_lakh, auction_set, set_order, is_marquee,
                                     franchise_id, is_retained, is_available)
  select v_season, p.id, (r ->> 'base')::int, r ->> 'set', (r ->> 'set_no')::int, (r ->> 'set_no')::int <= 5,
         r ->> 'team', false, true
  from jsonb_array_elements(v_list) r
  join public.players p on p.slug = r ->> 'slug'
  on conflict (season_id, player_id) do update set
    base_price_lakh = excluded.base_price_lakh, auction_set = excluded.auction_set, set_order = excluded.set_order,
    is_marquee = excluded.is_marquee, franchise_id = excluded.franchise_id, is_retained = false, is_available = true;

  update public.seasons set official_sets = true where id = v_season;

  -- A starting rating for newcomers; the Cricsheet pipeline refines it.
  insert into public.player_ratings (player_id, overall, tags, source)
  select p.id,
    greatest(25, least(95, case
      when ps.base_price_lakh >= 200 then 72 when ps.base_price_lakh >= 150 then 64
      when ps.base_price_lakh >= 100 then 56 when ps.base_price_lakh >= 75 then 50
      when ps.base_price_lakh >= 50 then 44 else 38 end + case when p.is_capped then 3 else 0 end)),
    array[lower(p.role)], 'prior'
  from public.player_seasons ps join public.players p on p.id = ps.player_id
  where ps.season_id = v_season and ps.is_available
  on conflict (player_id) do nothing;

  select count(*) into v_count from public.player_seasons where season_id = v_season and is_available and not is_retained;
  if v_count <> ${out.length} then
    raise exception 'expected ${out.length} players in the pool, found %', v_count;
  end if;
end;
$apply$;
`);
  console.log("\nmigration written");
}
