# Free Games Bot

Posts free-to-keep game giveaways to a Discord channel. It checks every 30 minutes and posts each game once, with the cover art, store, normal price, when the offer ends, and a link to claim it.

**Sources**
- Epic Games Store: Epic's official free-games feed
- Steam, GOG, itch.io, IndieGala, Ubisoft, Battle.net, EA and others: the [GamerPower](https://www.gamerpower.com) API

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
- To change which stores are included, edit the `platform=` list in `GAMERPOWER_URL` in `bot.mjs`.
