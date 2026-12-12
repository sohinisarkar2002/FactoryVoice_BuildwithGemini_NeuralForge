FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
ARG VITE_API_URL=https://aims-api-12448336060.asia-south1.run.app
ARG VITE_FACTORYVOICE_URL=https://factoryvoice-12448336060.asia-south1.run.app
ENV VITE_API_URL=${VITE_API_URL}
ENV VITE_FACTORYVOICE_URL=${VITE_FACTORYVOICE_URL}
RUN npm run build

FROM node:22-alpine
ENV NODE_ENV=production PORT=8080
WORKDIR /app
COPY --from=build --chown=node:node /app/server.mjs ./server.mjs
COPY --from=build --chown=node:node /app/dist ./dist
USER node
EXPOSE 8080
CMD ["node", "server.mjs"]
