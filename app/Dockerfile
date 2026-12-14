FROM node:22-bookworm-slim
WORKDIR /app
COPY package*.json ./
# npm ci installs exactly the lockfile. No CUDA: on x86_64 onnxruntime-node tries to download the GPU binaries (404 since 19/11/2026).
RUN npm ci --omit=dev --onnxruntime-node-install-cuda=skip && npm cache clean --force
COPY src ./src
# Installer served at /api/install (named context "integrations" in the compose files).
COPY --from=integrations claude-code /integrations/claude-code
ENV NODE_ENV=production
ENV PORT=3000
ENV EMBEDDING_MODEL=Xenova/bge-m3
ENV EMBEDDING_DTYPE=q8
ENV TRANSFORMERS_CACHE=/data/models
# The model cache is the only place the app writes; a new volume takes this owner from the image.
RUN mkdir -p /data/models && chown -R node:node /data
USER node
EXPOSE 3000
CMD ["node", "src/index.js"]
