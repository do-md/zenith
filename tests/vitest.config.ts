import { defineConfig } from 'vitest/config';
import path from 'node:path';
// The store API uses legacy decorators. Vite ≤7 transforms with esbuild, Vite 8 with
// oxc — configure both so the suite runs wherever it is copied to.
export default defineConfig({
  oxc: { decorator: { legacy: true } },
  esbuild: { tsconfigRaw: { compilerOptions: { experimentalDecorators: true } } },
  resolve: { alias: [{ find: '@do-md/zenith', replacement: path.resolve(import.meta.dirname, '../src/index.ts') }] },
  test: { include: ['tests/*.spec.{ts,tsx}'] },
} as any);
