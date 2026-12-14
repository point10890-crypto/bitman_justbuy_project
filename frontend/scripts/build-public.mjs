import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { createServer } from 'vite'

// Vite loads the same TSX, CSS imports and router used by the client. No HTTP listener.
const server = await createServer({
  configFile: false,
  appType: 'custom',
  esbuild: { jsx: 'automatic' },
  server: { middlewareMode: true, watch: null, hmr: false },
  optimizeDeps: { noDiscovery: true },
})
try {
  const { publicFiles } = await server.ssrLoadModule('/src/discovery/render.tsx')
  const shell = await readFile('dist/index.html', 'utf8')
  const installer = await readFile('dist/install.html', 'utf8')
  for (const [file, contents] of publicFiles(shell, installer)) {
    const dest = join('dist', file)
    await mkdir(dirname(dest), { recursive: true })
    await writeFile(dest, contents)
    console.log(dest)
  }
} finally {
  await server.close()
}
