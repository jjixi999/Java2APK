# Web server and build worker (two services, one image). NOT YET TESTED: Docker Hub was unreachable when written.
FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends openjdk-17-jdk-headless apksigner aapt docker.io util-linux ca-certificates \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY backend backend
COPY frontend frontend
COPY worker worker
COPY scripts scripts
ENV NODE_OPTIONS=--disable-warning=ExperimentalWarning
USER node
CMD ["node", "backend/server.js"]
