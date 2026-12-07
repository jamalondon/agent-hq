import { defineConfig } from 'prisma/config';

// DATABASE_URL comes from the environment (Railway) or apps/hub/.env (local, loaded by node --env-file).
// A placeholder lets `prisma generate` run in CI/Docker builds without a database.
export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: {
    url: process.env.DATABASE_URL ?? 'postgresql://placeholder:placeholder@localhost:5432/placeholder',
  },
});
