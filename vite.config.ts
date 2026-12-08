import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig, type Plugin } from 'vite'
import basicSsl from '@vitejs/plugin-basic-ssl'
import { viteStaticCopy } from 'vite-plugin-static-copy'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

const MIME_TYPES: Record<string, string> = {
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.mp4': 'video/mp4',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
}

function serveStaticMounts(): Plugin {
  const mounts = [
    { prefix: '/external/xr/', dir: path.resolve(__dirname, 'node_modules/@8thwall/engine/dist') },
    { prefix: '/external/basis/', dir: path.resolve(__dirname, 'node_modules/three/examples/jsm/libs/basis') },
    { prefix: '/assets/', dir: path.resolve(__dirname, 'assets') },
  ]

  return {
    name: 'hololab-static-mounts',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const urlPath = (req.url ?? '').split('?')[0]
        for (const mount of mounts) {
          if (!urlPath.startsWith(mount.prefix)) continue
          const rel = decodeURIComponent(urlPath.slice(mount.prefix.length))
          const resolved = path.resolve(mount.dir, rel)
          if (!resolved.startsWith(mount.dir)) {
            res.statusCode = 403
            res.end('Forbidden')
            return
          }
          if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
            const ext = path.extname(resolved).toLowerCase()
            const stat = fs.statSync(resolved)
            const contentType = MIME_TYPES[ext] ?? 'application/octet-stream'
            const range = req.headers.range
            if (range) {
              const match = /bytes=(\d+)-(\d*)/.exec(range)
              if (match) {
                const start = Number(match[1])
                const end = match[2] ? Math.min(Number(match[2]), stat.size - 1) : stat.size - 1
                if (start >= stat.size || start > end) {
                  res.statusCode = 416
                  res.setHeader('Content-Range', `bytes */${stat.size}`)
                  res.end()
                  return
                }
                res.statusCode = 206
                res.setHeader('Content-Range', `bytes ${start}-${end}/${stat.size}`)
                res.setHeader('Accept-Ranges', 'bytes')
                res.setHeader('Content-Length', String(end - start + 1))
                res.setHeader('Content-Type', contentType)
                res.setHeader('Cache-Control', 'no-cache')
                fs.createReadStream(resolved, { start, end }).pipe(res)
                return
              }
            }
            res.setHeader('Content-Type', contentType)
            res.setHeader('Content-Length', String(stat.size))
            res.setHeader('Accept-Ranges', 'bytes')
            res.setHeader('Cache-Control', 'no-cache')
            fs.createReadStream(resolved).pipe(res)
            return
          }
        }
        next()
      })
    },
  }
}

export default defineConfig({
  server: {
    host: true,
    port: 5173,
  },
  preview: {
    host: true,
    port: 4173,
  },
  plugins: [
    basicSsl(),
    serveStaticMounts(),
    viteStaticCopy({
      targets: [
        {
          src: 'node_modules/@8thwall/engine/dist/*',
          dest: 'external/xr',
        },
        {
          src: 'node_modules/three/examples/jsm/libs/basis/*',
          dest: 'external/basis',
        },
        {
          src: 'assets/**/*',
          dest: 'assets',
        },
      ],
    }),
  ],
  build: {
    target: 'es2022',
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks: {
          three: ['three'],
        },
      },
    },
  },
})
