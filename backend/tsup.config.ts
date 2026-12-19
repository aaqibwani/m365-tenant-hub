import { defineConfig } from 'tsup';

// Bundle the workspace package so dist/index.js runs without the shared source tree.
export default defineConfig({ entry: ['src/index.ts'], format: ['esm'], target: 'node20', noExternal: ['@hub/shared'] });
