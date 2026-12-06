// Free games -> Discord webhook notifier.
// Sources: Epic's official free-games feed + GamerPower (Steam, GOG, itch.io, IndieGala, Ubisoft, ...).
// Run: DISCORD_WEBHOOK_URL=... node bot.mjs      (DRY_RUN=1 prints instead of posting)

import { readFile, writeFile } from "node:fs/promises";

const STATE_FILE = new URL("./posted.json", import.meta.url);
// Tolerate stray whitespace, BOMs or quotes from copy/paste.
const WEBHOOK = (process.env.DISCORD_WEBHOOK_URL || "").replace(/^[\s﻿"']+|[\s"']+$/g, "") || null;
const DRY_RUN = process.env.DRY_RUN === "1";
const KEEP_DAYS = 180; // forget posted games after this long

const GAMERPOWER_URL =
  "https://www.gamerpower.com/api/filter?platform=steam.epic-games-store.gog.itchio.ubisoft.battlenet.origin.drm-free&type=game";
const EPIC_URL =
  "https://store-site-backend-static.ak.epicgames.com/freeGamesPromotions?locale=en-US&country=US&allowCountries=US";

const COLORS = {
  "Epic Games": 0x0078f2,
  Steam: 0x66c0f4,
  GOG: 0x9b4dca,
  "itch.io": 0xfa5c5c,
  IndieGala: 0xe8553e,
  Ubisoft: 0x1f8fff,
  "Battle.net": 0x148eff,
  EA: 0xff4747,
};

const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "");

async function getJson(url) {
  const res = await fetch(url, { headers: { "User-Agent": "free-games-discord-bot" } });
  if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
  return res.json();
}

// ---------- Sources ----------

async function fetchEpic() {
  const data = await getJson(EPIC_URL);
  const now = Date.now();
  const games = [];
  for (const e of data?.data?.Catalog?.searchStore?.elements ?? []) {
    const offer = e.promotions?.promotionalOffers?.[0]?.promotionalOffers?.find(
      (o) => o.discountSetting?.discountPercentage === 0
    );
    if (!offer) continue;
    const start = Date.parse(offer.startDate);
    const end = Date.parse(offer.endDate);
    if (!(start <= now && now < end)) continue;
    if (e.price?.totalPrice?.discountPrice !== 0) continue;

    const slug =
      e.offerMappings?.[0]?.pageSlug ||
      e.catalogNs?.mappings?.[0]?.pageSlug ||
      (typeof e.productSlug === "string" ? e.productSlug.replace(/\/home$/, "") : null);
    const img =
      e.keyImages?.find((k) => k.type === "OfferImageWide")?.url ||
      e.keyImages?.find((k) => k.type === "Thumbnail")?.url;

    games.push({
      key: `epic:${e.id}:${offer.startDate}`,
      titleKey: norm(e.title),
      title: e.title,
      store: "Epic Games",
      url: slug ? `https://store.epicgames.com/en-US/p/${slug}` : "https://store.epicgames.com/en-US/free-games",
      image: img,
      description: e.description,
      worth: e.price?.totalPrice?.fmtPrice?.originalPrice,
      endsAt: end,
    });
  }
  return games;
}

function gpStore(g) {
  const m = g.title.match(/\(([^)]+)\)\s*(?:Key\s*)?Giveaway$/i);
  if (m) return m[1] === "Epic Games Store" ? "Epic Games" : m[1];
  const p = g.platforms.split(",").map((s) => s.trim()).find((s) => s !== "PC");
  return p || "PC";
}

async function fetchGamerPower() {
  const data = await getJson(GAMERPOWER_URL);
  if (!Array.isArray(data)) return []; // API returns an object when there are no results
  return data
    .filter((g) => g.status === "Active")
    .map((g) => {
      const title = g.title.replace(/\s*\([^)]*\)\s*(Key\s*)?Giveaway$/i, "").replace(/\s*Giveaway$/i, "").trim();
      const ends = g.end_date && g.end_date !== "N/A" ? Date.parse(g.end_date.replace(" ", "T") + "Z") : null;
      return {
        key: `gp:${g.id}`,
        titleKey: norm(title),
        title,
        store: gpStore(g),
        url: g.open_giveaway_url || g.gamerpower_url,
        image: g.image || g.thumbnail,
        description: g.description,
        worth: g.worth && g.worth !== "N/A" ? g.worth : null,
        endsAt: Number.isFinite(ends) ? ends : null,
      };
    });
}

// ---------- Discord ----------

function toEmbed(g) {
  const fields = [{ name: "Store", value: g.store, inline: true }];
  if (g.worth) fields.push({ name: "Normally", value: `~~${g.worth}~~ **FREE**`, inline: true });
  if (g.endsAt) {
    const t = Math.floor(g.endsAt / 1000);
    fields.push({ name: "Free until", value: `<t:${t}:f> (<t:${t}:R>)`, inline: false });
  }
  let desc = (g.description || "").trim();
  if (desc.length > 300) desc = desc.slice(0, 297).trimEnd() + "...";
  return {
    title: `🎮 ${g.title}`,
    url: g.url,
    description: desc || undefined,
    color: COLORS[g.store] ?? 0x57f287,
    fields,
    image: g.image ? { url: g.image } : undefined,
    footer: { text: "Click the title to claim" },
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function post(embed, ping) {
  const payload = { username: "Free Games", embeds: [embed] };
  if (ping) {
    payload.content = "@everyone free game alert!";
    payload.allowed_mentions = { parse: ["everyone"] };
  } else {
    payload.allowed_mentions = { parse: [] };
  }
  for (let attempt = 0; attempt < 5; attempt++) {
    const res = await fetch(WEBHOOK, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (res.status === 429) {
      const body = await res.json().catch(() => ({}));
      await sleep(((body.retry_after ?? 2) * 1000) + 250);
      continue;
    }
    if (!res.ok) throw new Error(`Discord webhook -> HTTP ${res.status}: ${await res.text()}`);
    return;
  }
  throw new Error("Discord webhook: still rate limited after 5 tries");
}

// ---------- Main ----------

async function loadState() {
  try {
    return JSON.parse(await readFile(STATE_FILE, "utf8"));
  } catch {
    return { posted: {} };
  }
}

async function main() {
  if (!WEBHOOK && !DRY_RUN) throw new Error("Set DISCORD_WEBHOOK_URL (or DRY_RUN=1).");
  if (!DRY_RUN && !/^https:\/\/(?:\w+\.)?discord(?:app)?\.com\/api\/webhooks\/\d+\/[\w-]+$/.test(WEBHOOK)) {
    // Never print the value itself, just enough to diagnose a bad paste.
    throw new Error(
      `DISCORD_WEBHOOK_URL doesn't look like a Discord webhook URL ` +
        `(length ${WEBHOOK.length}, starts with "https://discord": ${WEBHOOK.startsWith("https://discord")}, ` +
        `contains "/api/webhooks/": ${WEBHOOK.includes("/api/webhooks/")}). Copy it again from Discord and re-set the secret.`
    );
  }

  const state = await loadState();
  const now = Date.now();

  // Each source is independent: one being down shouldn't stop the other.
  const results = await Promise.allSettled([fetchEpic(), fetchGamerPower()]);
  const [epic, gp] = results.map((r, i) => {
    if (r.status === "fulfilled") return r.value;
    console.error(`Source ${i === 0 ? "Epic" : "GamerPower"} failed:`, r.reason?.message);
    return [];
  });

  // Prefer Epic's official entry over GamerPower's copy of the same game.
  const epicTitles = new Set(epic.map((g) => g.titleKey));
  const all = [...epic, ...gp.filter((g) => !(g.store === "Epic Games" && epicTitles.has(g.titleKey)))];

  // Same game listed twice in one run (e.g. two stores) -> keep the first.
  const seen = new Set();
  const fresh = all.filter((g) => {
    const dupe = seen.has(g.key) || state.posted[g.key];
    seen.add(g.key);
    return !dupe;
  });

  console.log(`Found ${all.length} free games, ${fresh.length} new.`);

  // One @everyone per run (on the first new game), so a batch doesn't ping 13 times.
  let pinged = false;
  for (const g of fresh) {
    if (DRY_RUN) {
      console.log(`[dry run] ${g.store.padEnd(11)} | ${g.title} | ${g.worth ?? "-"} | ${g.url}`);
    } else {
      await post(toEmbed(g), !pinged);
      pinged = true;
      await sleep(1200);
    }
    state.posted[g.key] = now;
  }

  // Prune old entries so the file doesn't grow forever.
  for (const [k, t] of Object.entries(state.posted)) {
    if (now - t > KEEP_DAYS * 86400000) delete state.posted[k];
  }

  if (!DRY_RUN) await writeFile(STATE_FILE, JSON.stringify(state, null, 2) + "\n");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
