FROM node:24-alpine
WORKDIR /app
# pg_dump, pg_restore and psql for the Backup screen; same major version as the server (pgvector pg17).
RUN apk add --no-cache postgresql17-client
COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY src ./src
ENV NODE_ENV=production
# Uploaded backups go to the system temp folder, which any user can write to.
USER node
EXPOSE 3000
CMD ["node", "src/index.js"]
