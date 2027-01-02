FROM node:24-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force

FROM node:24-alpine
ENV NODE_ENV=production PORT=8080 DATA_DIR=/data UPDATE_DIR=/update NODE_NO_WARNINGS=1
WORKDIR /app
RUN mkdir /data && chown node:node /data
COPY --from=deps /app/node_modules ./node_modules
COPY package.json LICENSE ./
COPY server ./server
COPY public ./public
USER node
VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD wget -qO- http://127.0.0.1:$PORT/api/health >/dev/null || exit 1
CMD ["node", "server/index.js"]
