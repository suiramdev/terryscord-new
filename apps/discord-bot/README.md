# Discord Bot (`apps/discord-bot`)

A Bun + discord.js bot workspace designed for scalable command-driven development.

## Features

- Structured command registry (`src/commands`)
- Central event wiring (`src/discord/events`)
- Slash command deployment script (`src/scripts/register-commands.ts`)
- Runtime env validation through `@terryscord/env/bot`
- Optional startup health checks for oRPC (`@terryscord/api`) and Prisma (`@terryscord/db`)

## Run

```bash
# Re-synces slash commands (clears old guild/global commands, then registers current set)
bun run bot:deploy-commands
bun run dev:bot
```

## Tickets

An administrator runs `/ticket setup` once to choose the ticket category, an optional archive category, and the channel where the "Ouvrir un ticket" button is posted. Run it again to change the settings; it posts a new button message each time.

| Action  | Who            | How                                 | Effect                                                             |
| ------- | -------------- | ----------------------------------- | ------------------------------------------------------------------ |
| Open    | Everyone       | Panel button or `/ticket open`      | Creates a private channel for the member and administrators        |
| Close   | Administrators | Channel button or `/ticket close`   | The member can still read the channel but no longer write          |
| Archive | Administrators | Channel button or `/ticket archive` | Only administrators see the channel, moved to the archive category |

Closing and archiving ask the administrator for a reason, which is posted in the channel and sent to the member by direct message. If an open ticket's channel is deleted by hand, the member gets a direct message without a reason. If the member does not accept direct messages, the action still succeeds and the administrator is told.

A member can have one open ticket per server. "Administrator" means the Discord `Administrator` permission. The bot needs the Manage Channels and Manage Roles permissions; `/ticket setup` lists any that are missing.

The feature adds a database migration (`bun run db:deploy`) and a slash command (`bun run bot:deploy-commands`).

## Architecture

- `src/index.ts`: process bootstrap, client startup, graceful shutdown
- `src/commands`: slash command definitions and registry
- `src/discord`: Discord client and command registration logic
- `src/integrations`: optional cross-service health checks and integration stubs
- `src/scripts`: operational scripts (manual command deployment)
