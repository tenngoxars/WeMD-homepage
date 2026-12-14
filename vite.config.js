import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'

const ROOT_DIR = path.dirname(fileURLToPath(import.meta.url))
const CHANGELOG_PATH = path.resolve(ROOT_DIR, 'vp-docs/about/changelog.md')
const VERSION_SLOT_RE = /<!--\s*wemd-version\s*-->[\s\S]*?<!--\s*\/wemd-version\s*-->/

function readLatestStableVersion() {
    const content = fs.readFileSync(CHANGELOG_PATH, 'utf-8')
    const match = content.match(/^##\s+(v\d+\.\d+\.\d+)(?:\s|$)/m)
    if (!match) {
        throw new Error('vp-docs/about/changelog.md 中未找到有效的正式版本号标题（## vX.Y.Z）')
    }
    return match[1]
}

function injectChangelogVersionPlugin() {
    return {
        name: 'wemd-inject-changelog-version',
        transformIndexHtml(html, ctx) {
            if (!VERSION_SLOT_RE.test(html)) {
                if (ctx?.path === '/index.html') {
                    throw new Error('index.html 缺少 <!-- wemd-version --> 占位标记')
                }
                return html
            }
            const version = readLatestStableVersion()
            return html.replace(VERSION_SLOT_RE, version)
        },
        configureServer(server) {
            server.watcher.add(CHANGELOG_PATH)
            server.watcher.on('change', (file) => {
                if (path.resolve(file) === CHANGELOG_PATH) {
                    server.ws.send({ type: 'full-reload' })
                }
            })
        },
    }
}

export default defineConfig({
    base: './', // Ensure relative paths for simple deployment
    plugins: [injectChangelogVersionPlugin()],
    server: {
        proxy: {
            '/docs': {
                target: 'http://localhost:5174',
                changeOrigin: true,
                rewrite: (p) => p.replace(/^\/docs/, '')
            }
        }
    },
    build: {
        rollupOptions: {
            input: {
                main: 'index.html',
                docs: 'docs/index.html',
            },
        },
    },
})
