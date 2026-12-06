// Free games -> Discord webhook notifier.
// Only official store promos (free to keep on the store itself), no third-party key giveaways.
// Stores: Epic, Steam, GOG, Ubisoft, EA, Battle.net.
// Run: DISCORD_WEBHOOK_URL=... node bot.mjs      (DRY_RUN=1 prints instead of posting)

import { readFile, writeFile } from "node:fs/promises";

const STATE_FILE = new URL("./posted.json", import.meta.url);
// Tolerate stray whitespace, BOMs or quotes from copy/paste.
const WEBHOOK = (process.env.DISCORD_WEBHOOK_URL || "").replace(/^[\s﻿"']+|[\s"']+$/g, "") || null;
const DRY_RUN = process.env.DRY_RUN === "1";
const KEEP_DAYS = 180; // forget posted games after this long

// https page that forwards to the store's desktop client (Discord only makes http(s) links clickable).
const OPEN_PAGE = "https://knightvoice.github.io/free-games-bot/open.html";

const UA = { "User-Agent": "Mozilla/5.0 (free-games-discord-bot)" };

const STORES = {
  "Epic Games": { color: 0x0078f2, client: "Epic Games Launcher" },
  Steam: { color: 0x66c0f4, client: "Steam" },
  GOG: { color: 0x9b4dca, client: "GOG Galaxy" },
  Ubisoft: { color: 0x1f8fff, client: "Ubisoft Connect" },
  EA: { color: 0xff4747, client: "EA app" },
  "Battle.net": { color: 0x148eff, client: "Battle.net" },
};

const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "");

async function getJson(url) {
  const res = await fetch(url, { headers: UA });
  if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
  return res.json();
}

// ---------- Sources ----------

// Epic: official free-games feed.
async function fetchEpic() {
  const data = await getJson(
    "https://store-site-backend-static.ak.epicgames.com/freeGamesPromotions?locale=en-US&country=US&allowCountries=US"
  );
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
    games.push({
      key: `epic:${e.id}:${offer.startDate}`,
      title: e.title,
      store: "Epic Games",
      url: slug ? `https://store.epicgames.com/en-US/p/${slug}` : "https://store.epicgames.com/en-US/free-games",
      clientUrl: slug ? `com.epicgames.launcher://store/p/${slug}` : "com.epicgames.launcher://store/free-games",
      image:
        e.keyImages?.find((k) => k.type === "OfferImageWide")?.url ||
        e.keyImages?.find((k) => k.type === "Thumbnail")?.url,
      description: e.description,
      worth: e.price?.totalPrice?.fmtPrice?.originalPrice,
      endsAt: end,
    });
  }
  return games;
}

// Steam: store search for games discounted to free, each confirmed as 100% off via appdetails.
async function fetchSteam() {
  const search = await getJson(
    "https://store.steampowered.com/search/results/?maxprice=free&specials=1&category1=998&json=1&cc=us&l=english"
  );
  const games = [];
  for (const item of search.items ?? []) {
    const appid = item.logo?.match(/\/apps\/(\d+)\//)?.[1];
    if (!appid) continue;
    const d = (await getJson(`https://store.steampowered.com/api/appdetails?appids=${appid}&cc=us&l=english`))?.[appid]?.data;
    const p = d?.price_overview;
    if (!d || !p || p.final !== 0 || p.discount_percent !== 100) continue; // not a free-to-keep promo
    games.push({
      key: `steam:${appid}`,
      title: d.name,
      store: "Steam",
      url: `https://store.steampowered.com/app/${appid}/`,
      clientUrl: `steam://store/${appid}`,
      image: d.header_image,
      description: d.short_description,
      worth: p.initial_formatted || null,
      endsAt: null,
    });
  }
  return games;
}

// GOG: catalog filtered to discounted games that now cost $0.
async function fetchGog() {
  const data = await getJson(
    "https://catalog.gog.com/v1/catalog?limit=48&price=between:0,0&discounted=eq:true&productType=in:game,pack&countryCode=US&currencyCode=USD&locale=en-US"
  );
  return (data.products ?? [])
    .filter((p) => Number(p.price?.finalMoney?.amount) === 0 && Number(p.price?.baseMoney?.amount) > 0)
    .map((p) => ({
      key: `gog:${p.id}`,
      title: p.title,
      store: "GOG",
      url: p.storeLink || `https://www.gog.com/en/game/${p.slug}`,
      clientUrl: `goggalaxy://openStoreUrl/embed.gog.com/game/${p.slug}`,
      image: p.coverHorizontal,
      description: null,
      worth: p.price?.base || null,
      endsAt: null,
    }));
}

// Ubisoft / EA / Battle.net (+ GOG's own homepage giveaways): no public feeds, so use GamerPower,
// keeping only promos run by the store itself. Third-party key giveaways ("Key Giveaway",
// IndieGala, Prime Gaming, ...) are dropped.
const OFFICIAL_LABELS = [
  [/^ubisoft( connect| store)?$/i, "Ubisoft"],
  [/^(ea|ea app|ea games|origin)$/i, "EA"],
  [/^(battle\.net|blizzard)$/i, "Battle.net"],
  [/^(gog|gog\.com)$/i, "GOG"],
];
const CLIENT_URLS = { Ubisoft: "uplay://", EA: "origin2://library/open", "Battle.net": "battlenet://" };

async function fetchGamerPowerOfficial() {
  const data = await getJson("https://www.gamerpower.com/api/filter?platform=pc&type=game");
  if (!Array.isArray(data)) return [];
  const games = [];
  for (const g of data) {
    if (g.status !== "Active" || /\bkey\b/i.test(g.title)) continue;
    const label = g.title.match(/\(([^)]+)\)\s*Giveaway$/i)?.[1]?.trim();
    const store = label && OFFICIAL_LABELS.find(([re]) => re.test(label))?.[1];
    if (!store) continue;
    const title = g.title.replace(/\s*\([^)]*\)\s*Giveaway$/i, "").trim();
    const ends = g.end_date && g.end_date !== "N/A" ? Date.parse(g.end_date.replace(" ", "T") + "Z") : null;
    games.push({
      key: `gp:${g.id}`,
      title,
      store,
      url: g.open_giveaway_url || g.gamerpower_url,
      clientUrl: CLIENT_URLS[store] || null,
      image: g.image || g.thumbnail,
      description: g.description,
      worth: g.worth && g.worth !== "N/A" ? g.worth : null,
      endsAt: Number.isFinite(ends) ? ends : null,
    });
  }
  return games;
}

// ---------- Discord ----------

function clientLink(g) {
  return g.clientUrl ? `${OPEN_PAGE}?to=${encodeURIComponent(g.clientUrl)}` : null;
}

function toEmbed(g) {
  const fields = [{ name: "Store", value: g.store, inline: true }];
  if (g.worth) fields.push({ name: "Normally", value: `~~${g.worth}~~ **FREE**`, inline: true });
  if (g.endsAt) {
    const t = Math.floor(g.endsAt / 1000);
    fields.push({ name: "Free until", value: `<t:${t}:f> (<t:${t}:R>)`, inline: false });
  }
  const links = [`[🌐 Open in browser](${g.url})`];
  const client = clientLink(g);
  if (client) links.push(`[🖥️ Open in ${STORES[g.store].client}](${client})`);
  fields.push({ name: "Claim", value: links.join("  •  "), inline: false });

  let desc = (g.description || "").replace(/<[^>]+>/g, "").trim();
  if (desc.length > 300) desc = desc.slice(0, 297).trimEnd() + "...";
  return {
    title: `🎮 ${g.title}`,
    url: g.url,
    description: desc || undefined,
    color: STORES[g.store]?.color ?? 0x57f287,
    fields,
    image: g.image ? { url: g.image } : undefined,
    footer: { text: "Free to keep — claim it before it ends" },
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
      await sleep((body.retry_after ?? 2) * 1000 + 250);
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

  // Sources are independent: one being down shouldn't stop the others.
  const sources = { Epic: fetchEpic, Steam: fetchSteam, GOG: fetchGog, GamerPower: fetchGamerPowerOfficial };
  const all = [];
  for (const [name, fn] of Object.entries(sources)) {
    try {
      all.push(...(await fn()));
    } catch (err) {
      console.error(`Source ${name} failed: ${err.message}`);
    }
  }

  // Same game from two sources (e.g. GOG catalog + GamerPower) -> keep the first (official) one.
  const seen = new Set();
  const fresh = all.filter((g) => {
    const titleKey = `t:${g.store}:${norm(g.title)}`;
    const dupe = seen.has(g.key) || seen.has(titleKey) || state.posted[g.key] || state.posted[titleKey];
    seen.add(g.key);
    seen.add(titleKey);
    g.titleKey = titleKey;
    return !dupe;
  });

  console.log(`Found ${all.length} free games, ${fresh.length} new.`);

  // One @everyone per run (on the first new game), so a batch doesn't ping many times.
  let pinged = false;
  for (const g of fresh) {
    if (DRY_RUN) {
      console.log(`[dry run] ${g.store.padEnd(11)} | ${g.title} | ${g.worth ?? "-"} | ${g.url} | ${clientLink(g) ?? "-"}`);
    } else {
      await post(toEmbed(g), !pinged);
      pinged = true;
      await sleep(1200);
    }
    state.posted[g.key] = now;
    state.posted[g.titleKey] = now;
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
