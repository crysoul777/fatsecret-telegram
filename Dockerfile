FROM node:24-bookworm-slim AS build
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
RUN git init mcp && git -C mcp fetch --depth 1 https://github.com/borgels/mcp-server-fatsecret.git 3af811c737f204463595f3df6f0c4ff56259a38c && git -C mcp checkout --detach FETCH_HEAD
COPY use-oauth1-catalog.mjs ./
RUN node use-oauth1-catalog.mjs
WORKDIR /app/mcp
RUN npm ci --ignore-scripts --no-audit --no-fund && npm run build && npm prune --omit=dev --ignore-scripts

FROM node:24-bookworm-slim
WORKDIR /app
COPY --from=build /app/mcp/dist ./mcp/dist
COPY --from=build /app/mcp/node_modules ./mcp/node_modules
COPY --from=build /app/mcp/package.json ./mcp/package.json
COPY bot.mjs chatgpt.mjs ./
RUN mkdir -m 700 /app/data && chown node:node /app/data
USER node
CMD ["node", "/app/bot.mjs"]
