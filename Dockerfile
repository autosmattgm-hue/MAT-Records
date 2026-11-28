FROM node:22-alpine
WORKDIR /app
COPY server.js package.json ./
COPY public ./public
ENV DATA_DIR=/data
VOLUME /data
EXPOSE 3000
CMD ["node","server.js"]
