FROM node:24-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY *.js ./
# La sesión y los mensajes viven en /data (monta ahí un volumen persistente); sin él se pierden al reiniciar.
ENV WA_AUTH=/data/auth HOST=0.0.0.0 PORT=3000 NODE_ENV=production
EXPOSE 3000
CMD ["node", "mcp.js"]
