FROM node:22-bookworm-slim AS build
WORKDIR /src
RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 make g++ \
  && rm -rf /var/lib/apt/lists/*
COPY app/package.json app/package-lock.json ./
RUN npm ci
COPY app/ ./
RUN npm run build && npm prune --omit=dev

FROM node:22-bookworm-slim
WORKDIR /app
COPY --from=build /src/node_modules ./node_modules
COPY --from=build /src/package.json ./
COPY --from=build /src/dist ./dist
COPY --from=build /src/ui ./ui
ARG GIT_SHA=dev
ARG BUILD_DATE=dev
ENV GIT_SHA=$GIT_SHA
ENV BUILD_DATE=$BUILD_DATE
ENV HOST=0.0.0.0
ENV PORT=4321
ENV DB_PATH=/data/finances.sqlite
EXPOSE 4321
CMD ["node", "dist/http/serve.js"]
