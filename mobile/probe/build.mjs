import { build } from 'esbuild'
import { mkdir, copyFile } from 'node:fs/promises'

await mkdir('dist', { recursive: true })
await copyFile('src/index.html', 'dist/index.html')
await copyFile('src/style.css', 'dist/style.css')
await build({
  entryPoints: ['src/main.mjs'],
  outfile: 'dist/app.js',
  bundle: true,
  platform: 'browser',
  format: 'esm',
  target: ['es2022'],
  logLevel: 'info',
})
