# Imagen del bot: las dependencias se instalan al construir, no en cada arranque,
# y solo se copia el código necesario (nunca .env, llaves ni datos locales).
FROM node:24-alpine

WORKDIR /app
ENV NODE_ENV=production

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY src ./src
COPY public ./public

USER node
EXPOSE 3000
CMD ["node", "src/server.js"]
