# DuckDB-over-Parquet query service. The Parquet data is NOT baked into the image
# (it's multi-GB) — mount it at runtime and point DATA_ROOT at it, e.g.:
#   docker run -p 8000:8000 -v /host/db_parquet:/data:ro -e DATA_ROOT=/data sim-api
FROM node:20-slim

WORKDIR /app

# Install only production deps (pulls the correct linux DuckDB native binding).
COPY package.json ./
RUN npm install --omit=dev

# Bake the spatial extension into the image (no runtime download needed).
COPY scripts/prefetch-spatial.mjs ./scripts/prefetch-spatial.mjs
RUN node scripts/prefetch-spatial.mjs

COPY src ./src
COPY scripts ./scripts

ENV PORT=8000
ENV DATA_ROOT=/data
EXPOSE 8000

CMD ["node", "src/server.js"]
