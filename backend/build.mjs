import { build } from 'esbuild';
import { copyFileSync } from 'node:fs';
const entries = { api: 'src/handlers/api.ts', tick: 'src/handlers/tick.ts', hotels: 'src/handlers/hotels.ts', authTriggers: 'src/handlers/authTriggers.ts', server: 'src/server.ts' };
for (const [fn, entry] of Object.entries(entries)) {
  await build({ entryPoints: [entry], bundle: true, platform: 'node', target: 'node22', format: 'esm', supported: { 'top-level-await': true }, outfile: `dist/${fn}/index.mjs`, minify: true, sourcemap: false,
    banner: { js: "import{createRequire}from'module';const require=createRequire(import.meta.url);" }, external: [] });
}
// trips unit: the 2016 timetable is read lazily at runtime from next to each bundle (keeps cold starts fast)
for (const fn of ['api', 'tick', 'server']) copyFileSync('data/timetable2016.json', `dist/${fn}/timetable2016.json`);
console.log(`built ${Object.keys(entries).join(', ')}`);
