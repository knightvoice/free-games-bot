# Free Games Bot

Posts official free-to-keep promos from game stores to a Discord channel. It checks every 30 minutes and posts each game once, with the cover art, store, normal price, when the offer ends, and links to claim it in the browser or open it in the store app.

**Stores**: Epic Games, Steam, GOG, Ubisoft, EA and Battle.net. Only games the store itself gives away for free; third-party key giveaways are skipped.
- Epic: Epic's official free-games feed
- Steam: store search for games that are 100% off
- GOG: catalog search for games discounted to $0
- Ubisoft, EA and Battle.net (and GOG homepage giveaways): [GamerPower](https://www.gamerpower.com), keeping only promos run by the store itself

**Open in app**: Discord only makes http(s) links clickable, so the app link goes through `docs/open.html` (GitHub Pages). That page forwards to `steam://`, `com.epicgames.launcher://` and other store-app links, and only to those.

It runs on GitHub Actions, so you don't need a server and your PC can be off.

## Setup

1. **Discord webhook**: in your server, open the channel's settings (gear icon) → **Integrations** → **Webhooks** → **New Webhook** → **Copy Webhook URL**.
2. **GitHub secret**: in this repo, go to **Settings → Secrets and variables → Actions → New repository secret**. Name it `DISCORD_WEBHOOK_URL` and paste the URL as its value.
   Or use the GitHub CLI from this folder: `gh secret set DISCORD_WEBHOOK_URL`, then paste the URL when it asks.
3. **First run**: go to **Actions → Check for free games → Run workflow**. After that it runs by itself.

Keep the webhook URL private. Anyone who has it can post in that channel. If it leaks, delete the webhook in Discord and create a new one.

## Local testing

```
DRY_RUN=1 node bot.mjs
```

This prints what it would post and doesn't send anything to Discord. Requires Node 18+, with no dependencies.

## Notes
- `posted.json` keeps track of what has already been posted, so nothing gets posted twice. The workflow commits it back to the repo after each run. Delete it to repost everything that is currently free.
