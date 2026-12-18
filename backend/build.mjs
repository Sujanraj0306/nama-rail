import { build } from 'esbuild';
for (const fn of ['api', 'tick', 'server', 'authTriggers']) {
  await build({ entryPoints: [fn === 'server' ? 'src/server.ts' : `src/handlers/${fn}.ts`], bundle: true, platform: 'node', target: 'node22', format: 'esm', supported: { 'top-level-await': true }, outfile: `dist/${fn}/index.mjs`, minify: true, sourcemap: false,
    banner: { js: "import{createRequire}from'module';const require=createRequire(import.meta.url);" }, external: [] });
}
console.log('built api, tick, server, authTriggers');
