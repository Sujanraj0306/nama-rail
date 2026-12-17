FROM node:22-slim AS build
WORKDIR /src
COPY . .
RUN npm ci --no-audit --no-fund && npm run build:api && npm run build:web
FROM node:22-slim
WORKDIR /app
COPY --from=build /src/backend/dist/server ./server
COPY --from=build /src/apps/web/dist ./web
ENV WEB_DIR=/app/web CREATE_TABLE=1
CMD ["node", "server/index.mjs"]
