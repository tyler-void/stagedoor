# mini-monster: Bun runs the TypeScript directly, so there is no build stage.
# Keep the Bun version the same as the one used for development.
FROM oven/bun:1.4.5-slim

WORKDIR /app

COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production

COPY bot ./bot
# The bun user must be able to read the code whatever modes the files arrived with.
RUN chmod -R a+rX /app/bot /app/package.json

# A new named volume copies the ownership of the folder it is mounted over, so /app/data must
# belong to the bun user (uid 1000) before the first start.
RUN mkdir -p /app/data /app/config && chown bun:bun /app/data

USER bun

ENV BOT_CONFIG=/app/config/bot.json DATA_DIR=/app/data

# The bot handles SIGTERM and closes the Discord connection cleanly.
CMD ["bun", "bot/main.ts"]
