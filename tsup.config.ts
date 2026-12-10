import { defineConfig, type Options } from 'tsup'

// @ssojet/server-js ships ESM + CJS itself, and express is a peer dependency,
// so both stay external in both formats.
const shared = {
  entry: ['src/index.ts'],
  dts: true,
  target: 'node20',
  platform: 'node',
  external: ['express', '@ssojet/server-js'],
} satisfies Options

export default defineConfig([
  { ...shared, format: ['esm'], clean: true },
  { ...shared, format: ['cjs'] },
])
