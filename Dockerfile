FROM node:20-alpine
ENV NODE_ENV=production PORT=18792 HOST=0.0.0.0 DATA_FILE=/data/crm.json KEY_FILE=/keys/crm.key
WORKDIR /app
COPY server ./server
COPY web ./web
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
RUN mkdir -p /data /keys && chown -R node:node /data /keys /app
USER node
VOLUME ["/data", "/keys"]
EXPOSE 18792
HEALTHCHECK --interval=30s --timeout=4s CMD wget -qO- http://127.0.0.1:18792/api/status >/dev/null || exit 1
CMD ["node", "server/server.js"]
