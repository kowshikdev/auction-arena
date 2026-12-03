import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { csvToObjects } from "@/lib/csv";
import { testUser } from "./helpers";

const list = csvToObjects(readFileSync(new URL("../data/auction-list-2027.csv", import.meta.url), "utf8")) as Record<string, string>[];

describe("official auction list", () => {
  it("is complete and well formed", () => {
    expect(list).toHaveLength(282);
    expect(list.map((r) => Number(r.sr))).toEqual(list.map((_, i) => i + 1));
    for (const r of list) expect(r.surname).toBe(r.surname_repeat);
  });

  it("is exactly the pool in the database, with its sets and base prices", async () => {
    const me = await testUser(1);
    const season = await me.client.from("seasons").select("id").eq("is_active", true).single();
    const pool = await me.client
      .from("player_seasons")
      .select("auction_set, set_order, base_price_lakh, is_retained")
      .eq("season_id", season.data!.id)
      .eq("is_available", true)
      .eq("is_retained", false)
      .limit(1000);
    expect(pool.data).toHaveLength(282);
    const tally = (items: string[]) => items.sort().join("|");
    expect(tally(pool.data!.map((p) => `${p.set_order}:${p.auction_set}:${p.base_price_lakh}`))).toBe(
      tally(list.map((r) => `${r.set_no}:${r.set}:${r.reserve_lakh}`)),
    );
  });
});
