FROM node:20-alpine
ENV NODE_ENV=production PORT=18792 HOST=0.0.0.0 DATA_FILE=/data/crm.json
WORKDIR /app
COPY server ./server
COPY web ./web
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
RUN mkdir -p /data && chown -R node:node /data /app
USER node
VOLUME ["/data"]
EXPOSE 18792
HEALTHCHECK --interval=30s --timeout=4s CMD wget -qO- http://127.0.0.1:18792/api/status >/dev/null || exit 1
CMD ["node", "server/server.js"]
