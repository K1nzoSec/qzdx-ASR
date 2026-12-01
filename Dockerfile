FROM node:22-alpine

WORKDIR /app
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8000 \
    DATA_DIR=/app/data

COPY package.json server.js users.js ./
COPY src ./src
COPY public ./public
RUN mkdir -p /app/data && chown -R node:node /app

USER node
EXPOSE 8000
VOLUME ["/app/data"]
CMD ["node", "server.js"]
