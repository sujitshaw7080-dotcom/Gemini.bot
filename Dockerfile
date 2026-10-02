# ─────────────────────────────────────────────────────────
# Colour Predict — Dockerfile for Render
# ─────────────────────────────────────────────────────────

FROM node:20-alpine

# Build tools required to compile better-sqlite3 from source
RUN apk add --no-cache python3 make g++ sqlite

WORKDIR /app

# 1) Install dependencies first (best Docker layer caching)
COPY package*.json ./
RUN npm install --omit=dev

# 2) Copy the rest of the app
COPY . .

# 3) Create runtime directories
RUN mkdir -p data uploads public/css public/js

ENV NODE_ENV=production

# NOTE: Do NOT set PORT here. Render injects PORT at runtime.
EXPOSE 10000

CMD ["node", "src/server.js"]
