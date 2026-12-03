// `node --import ./scripts/register-ts.mjs file.ts` runs the TypeScript sources directly
// (Node >= 22.18 strips the types; this hook resolves the extensionless imports Vite uses).
import { register } from 'node:module';

register('./ts-resolve.mjs', import.meta.url);
