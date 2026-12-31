# The public demo with test money: every part in one container. See apps/demo/src/all.ts for the settings.
FROM node:22-slim
RUN corepack enable
WORKDIR /app
COPY . .
RUN corepack prepare pnpm@9.15.0 --activate && pnpm install --frozen-lockfile && pnpm --filter ./apps/web build
RUN mkdir /data && chown -R node:node /data apps/web/.next
USER node
ENV DATA=/data PORT=3000
EXPOSE 3000
CMD ["node", "apps/demo/src/all.ts"]
