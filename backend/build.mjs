import { build } from 'esbuild';
for (const fn of ['api', 'tick']) {
  await build({ entryPoints: [`src/handlers/${fn}.ts`], bundle: true, platform: 'node', target: 'node22', format: 'esm', outfile: `dist/${fn}/index.mjs`, minify: true, sourcemap: false,
    banner: { js: "import{createRequire}from'module';const require=createRequire(import.meta.url);" }, external: [] });
}
console.log('built api, tick');
