import { build } from 'esbuild'
import { mkdir, copyFile } from 'node:fs/promises'
const outdir=process.env.WEB_DIR||'build/web'
await mkdir(outdir,{recursive:true})
await build({
  entryPoints:{app:'src/main.js'},
  outdir,
  bundle:true, target:['safari16'], format:'iife',
  loader:{'.docx':'binary','.pptx':'binary','.xlsx':'binary'},
  minify:true, legalComments:'eof'
})
await copyFile('src/index.html',outdir+'/index.html')
