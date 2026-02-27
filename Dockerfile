FROM node:20-alpine

WORKDIR /app

COPY package*.json ./
RUN npm ci --omit=dev

COPY . .
RUN npm run build

ENV PORT=3000
ENV DB_PATH=/app/data/contacts.db

RUN mkdir -p /app/data

EXPOSE 3000

CMD ["node", "dist/index.js"]
