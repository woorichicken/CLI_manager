import { resolve } from 'path'
import { readFileSync } from 'node:fs'
import { defineConfig } from 'electron-vite'

/**
 * electron-vite reads only `electron.vite.config.*`. The external packages available to the released
 * main and preload entries are listed in `electron-builder.yml`. The renderer gets a second entry:
 * the phone page (Settings › Phone), which the phone server serves with only the chunks
 * Vite's manifest says phone.html loads — never the desktop app's own.
 */
export default defineConfig({
  main: {
    resolve: {
      alias: [{ find: /^electron-chrome-extensions$/, replacement: resolve(__dirname, 'node_modules/electron-chrome-extensions/dist/esm/index.mjs') }]
    },
    plugins: [{
      name: 'private-extension-preload',
      buildStart() {
        const fileName = 'chrome-extension-api.preload.js'
        const file = resolve(__dirname, 'node_modules/electron-chrome-extensions/dist', fileName)
        this.addWatchFile(file)
        this.emitFile({ type: 'asset', fileName, source: readFileSync(file) })
      }
    }],
    // The phone server bundles `ws`. Vite turns its optional native helpers (bufferutil,
    // utf-8-validate) into empty objects, so ws's try/require "succeeds" and calls a missing
    // `unmask` on every client frame of 32 bytes or more — main froze for minutes (T76).
    // These switches are ws's own way to skip them; it falls back to its JS code (and Node's isUtf8).
    define: {
      'process.env.WS_NO_BUFFER_UTIL': JSON.stringify('1'),
      'process.env.WS_NO_UTF_8_VALIDATE': JSON.stringify('1')
    },
    // The terminal daemon (decision 0023) is a second entry: the app starts out/main/ptyDaemon.js as its own
    // executable with ELECTRON_RUN_AS_NODE=1. It shares screenWipeGuard / terminalResize with main.
    build: {
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/main/index.ts'),
          ptyDaemon: resolve(__dirname, 'src/main/ptyDaemon/ptyDaemonEntry.ts'),
          // Another Mac runs it here over ssh to reach this Mac's daemon (decision 0024).
          ptyDaemonBridge: resolve(__dirname, 'src/main/ptyDaemon/ptyDaemonBridge.ts'),
          browserCookieHint: resolve(__dirname, 'src/main/browser/cookieHintWorker.ts'),
          // The person's folders are read in it: a file macOS holds open stops it, not the app.
          folderHelper: resolve(__dirname, 'src/main/folderHelper.ts')
        }
      }
    }
  },
  preload: {},
  renderer: {
    build: {
      manifest: true,
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/renderer/index.html'),
          phone: resolve(__dirname, 'src/renderer/phone.html')
        }
      }
    }
  }
})
