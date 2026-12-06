# ProofWork API + jobs worker, for the hosted demo (docs/hosted-demo.md).
#
# One image, one container, two processes started by deploy/launcher.mjs. It has no
# sandbox, no Docker client and no compiler: it cannot run student code.
# The frontend is built and served by Vercel, not by this image.

FROM node:26-slim AS deps
WORKDIR /app
# Only the manifests first, so a source-only change reuses the installed dependencies.
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY backend/package.json backend/
COPY worker/package.json worker/
# The frontend is a workspace too. Its manifest must exist for the lockfile to match,
# but --omit=dev with -w limits what is installed to the two services and shared code.
COPY frontend/package.json frontend/
RUN npm ci --omit=dev -w backend -w worker -w @proofwork/shared
FROM node:26-slim
ENV NODE_ENV=production
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY packages ./packages
COPY backend ./backend
COPY worker ./worker
COPY deploy ./deploy
# Run as the unprivileged user the image already provides.
USER node
# Render sets PORT; the launcher passes it on as API_PORT.
EXPOSE 10000
CMD ["node", "deploy/launcher.mjs"]
