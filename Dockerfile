FROM node:22-bookworm AS backend

WORKDIR /app

ENV NODE_ENV=production
ENV PYTHONUNBUFFERED=1
ENV PATH="/opt/matching-venv/bin:${PATH}"
ENV HF_HOME=/tmp/hf_cache
ENV SENTENCE_TRANSFORMERS_HOME=/tmp/hf_cache

RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 python3-venv poppler-utils \
  && rm -rf /var/lib/apt/lists/*

COPY package*.json ./
RUN npm ci --legacy-peer-deps --include=dev

COPY apps/matching-service/requirements.txt ./apps/matching-service/requirements.txt
ARG TORCH_CPU_VERSION=2.13.0+cpu
RUN python3 -m venv /opt/matching-venv \
  && pip install --no-cache-dir "torch==${TORCH_CPU_VERSION}" \
    --extra-index-url https://download.pytorch.org/whl/cpu \
  && pip install --no-cache-dir -r apps/matching-service/requirements.txt

COPY tsconfig*.json ./
COPY nest-cli.json ./
COPY scripts ./scripts
COPY apps ./apps
COPY packages ./packages

RUN npm run build -- gateway \
  && npm run build -- auth-service \
  && npm run build -- candidate-service \
  && npm run build -- company-service \
  && npm run build -- job-service \
  && npm run build -- application-service \
  && npm run build -- cv-parsing-service \
  && npm run build -- notification-service \
  && npm run build -- document-storage-service \
  && mkdir -p /app/trainning /tmp/hf_cache \
  && chown -R 1000:1000 /app /tmp/hf_cache

USER 1000

EXPOSE 10000

CMD ["node", "scripts/render-start-all.js"]

FROM node:22-bookworm AS frontend-build
WORKDIR /frontend
COPY --from=frontend package.json package-lock.json ./
RUN npm ci
COPY --from=frontend index.html tsconfig.json tsconfig.app.json tsconfig.node.json vite.config.ts ./
COPY --from=frontend src ./src
COPY --from=frontend public ./public
ARG VITE_GOOGLE_CLIENT_ID
ENV VITE_API_BASE_URL=/api/v1
RUN npm run build

FROM backend AS local-stack
USER root
RUN apt-get update \
  && apt-get install -y --no-install-recommends nginx \
  && rm -rf /var/lib/apt/lists/*
COPY scripts/docker/nginx.conf /app/docker-nginx.conf
COPY --from=frontend-build /frontend/dist /app/frontend
USER 1000
EXPOSE 5173
CMD ["sh", "-c", "nginx -c /app/docker-nginx.conf && exec node scripts/render-start-all.js"]

FROM backend AS render
