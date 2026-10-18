import { defineConfig } from 'vitest/config';
import path from 'node:path';
export default defineConfig({
  oxc: { decorator: { legacy: true } },
  resolve: { alias: [{ find: '@do-md/zenith', replacement: path.resolve(import.meta.dirname, '../src/index.ts') }] },
  test: { include: ['tests/*.spec.{ts,tsx}'] },
});
