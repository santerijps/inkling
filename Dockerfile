# Inkling game server: serves the client and runs the game over WebSockets.
# Render (and most hosts) pass the port in $PORT; the server reads it.
FROM oven/bun:1.4.5-slim
WORKDIR /app

COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production --ignore-scripts

COPY shared ./shared
COPY server ./server
COPY client ./client

ENV NODE_ENV=production
EXPOSE 3000
USER bun
CMD ["bun", "server/index.ts"]
