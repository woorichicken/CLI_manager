(function () {
    const STORAGE_KEY = 'climanager-phone-macs'
    const SELF_RETRY_KEY = 'climanager-phone-offline-self-retried'
    const PROBE_TIMEOUT_MS = 3000
    // this Mac's own icon gets longer than the worker's 5 s navigation wait, so a slow but live Mac is not left
    const SELF_PROBE_TIMEOUT_MS = 7000
    const HOP_PARAM = 'hop'

    function isLoopbackName(hostname) {
        const clean = hostname.toLowerCase().replace(/\.$/, '')
        return clean === 'localhost' || /^127(?:\.\d{1,3}){3}$/.test(clean) || clean === '[::1]' || clean === '::1'
    }

    function normalizeUrl(raw) {
        if (typeof raw !== 'string') return null
        const trimmed = raw.trim()
        if (!trimmed) return null
        let parsed
        try {
            parsed = new URL(trimmed)
        } catch {
            return null
        }
        if (parsed.username || parsed.password) return null
        const host = parsed.hostname.toLowerCase().replace(/\.$/, '')
        if (!host) return null
        if (isLoopbackName(host)) {
            if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
            return parsed.origin.toLowerCase() + '/'
        }
        if (parsed.protocol !== 'https:') return null
        if (host.endsWith('.ts.net')) return parsed.origin.toLowerCase() + '/'
        return null
    }

    function readStored() {
        try {
            const raw = window.localStorage.getItem(STORAGE_KEY)
            if (!raw) return { currentName: null, macs: [] }
            const parsed = JSON.parse(raw)
            if (!parsed || typeof parsed !== 'object') return { currentName: null, macs: [] }
            const currentName = typeof parsed.currentName === 'string' && parsed.currentName.trim() ? parsed.currentName.trim().slice(0, 80) : null
            const seen = new Set()
            const macs = []
            for (const item of Array.isArray(parsed.macs) ? parsed.macs : []) {
                if (!item || typeof item !== 'object') continue
                const url = normalizeUrl(item.url)
                if (!url || seen.has(url)) continue
                seen.add(url)
                const name = typeof item.name === 'string' ? item.name.replace(/\s+/g, ' ').trim().slice(0, 80) : ''
                macs.push({ name: name || new URL(url).hostname, url })
            }
            return { currentName, macs }
        } catch {
            return { currentName: null, macs: [] }
        }
    }

    function arrivedByHop() {
        return new URLSearchParams(window.location.search).get(HOP_PARAM) === '1'
    }

    function targetUrl(macUrl, hop) {
        const params = new URLSearchParams(window.location.search)
        const next = new URLSearchParams()
        const session = params.get('session')
        if (session) {
            next.set('session', session)
            const view = params.get('view')
            if (view === 'chat' || view === 'terminal') next.set('view', view)
        }
        if (hop) next.set(HOP_PARAM, '1')
        return next.toString() ? macUrl + '?' + next.toString() : macUrl
    }

    function alreadyRetriedSelf() {
        try {
            return window.sessionStorage.getItem(SELF_RETRY_KEY) === '1'
        } catch {
            return false
        }
    }

    function markSelfRetried() {
        try {
            window.sessionStorage.setItem(SELF_RETRY_KEY, '1')
        } catch {
            // sessionStorage unavailable
        }
    }

    function clearSelfRetried() {
        try {
            window.sessionStorage.removeItem(SELF_RETRY_KEY)
        } catch {
            // sessionStorage unavailable
        }
    }

    function probeMac(macUrl, timeoutMs) {
        return new Promise((resolve) => {
            const img = new Image()
            let done = false
            const finish = (ok) => {
                if (done) return
                done = true
                window.clearTimeout(timer)
                img.onload = null
                img.onerror = null
                resolve(ok)
            }
            const timer = window.setTimeout(() => {
                img.src = ''
                finish(false)
            }, timeoutMs || PROBE_TIMEOUT_MS)
            img.onload = () => finish(img.naturalWidth > 0)
            img.onerror = () => finish(false)
            img.src = macUrl + 'phone/icon-192.png?t=' + Date.now()
        })
    }

    async function pickFirstReachable(candidates) {
        if (candidates.length === 0) return null
        const self = window.location.origin.toLowerCase()
        const checks = candidates.map((mac) => {
            let own = false
            try {
                own = new URL(mac.url).origin.toLowerCase() === self
            } catch {
                own = false
            }
            return probeMac(mac.url, own ? SELF_PROBE_TIMEOUT_MS : PROBE_TIMEOUT_MS).catch(() => false)
        })
        for (let i = 0; i < candidates.length; i++) {
            if (await checks[i]) return candidates[i]
        }
        return null
    }

    const titleEl = document.getElementById('title')
    const statusEl = document.getElementById('status')
    const listEl = document.getElementById('macs')
    const retryEl = document.getElementById('retry')
    let checking = false
    let navigating = false

    function renderList(candidates, chosenUrl) {
        if (!listEl) return
        listEl.textContent = ''
        for (const mac of candidates) {
            const link = document.createElement('a')
            link.className = chosenUrl === mac.url ? 'mac-link primary' : 'mac-link'
            link.href = targetUrl(mac.url)
            if (chosenUrl === mac.url) link.setAttribute('data-testid', 'phone-offline-open-next')
            const label = document.createElement('span')
            label.textContent = 'Open ' + mac.name
            const host = document.createElement('span')
            host.className = 'mac-host'
            host.textContent = new URL(mac.url).host
            link.appendChild(label)
            link.appendChild(host)
            listEl.appendChild(link)
        }
    }

    async function runCheck() {
        if (checking || navigating) return
        checking = true
        const stored = readStored()
        const currentName = stored.currentName || window.location.hostname || 'This Mac'
        if (titleEl) titleEl.textContent = currentName + " doesn't answer"

        const selfOrigin = window.location.origin.toLowerCase()
        const candidates = stored.macs.slice()

        renderList(candidates, null)
        if (candidates.length === 0) {
            if (statusEl) statusEl.textContent = 'No Macs are saved on this phone yet.'
            checking = false
            return
        }

        if (statusEl) statusEl.textContent = 'Checking your Macs…'
        const found = await pickFirstReachable(candidates)
        checking = false
        if (found) {
            const isSelf = new URL(found.url).origin.toLowerCase() === selfOrigin
            if (isSelf && alreadyRetriedSelf()) {
                renderList(candidates, found.url)
                if (statusEl) statusEl.textContent = found.name + ' answered, but the page did not open. Tap a Mac below or try again.'
                return
            }
            if (!isSelf && arrivedByHop()) {
                renderList(candidates, found.url)
                if (statusEl) statusEl.textContent = found.name + ' answers. Tap it below to open it.'
                return
            }
            if (isSelf) markSelfRetried()
            else clearSelfRetried()
            navigating = true
            renderList(candidates, found.url)
            if (statusEl) statusEl.textContent = 'Opening ' + found.name + '…'
            const dest = targetUrl(found.url, !isSelf)
            if (isSelf && dest === window.location.href) window.location.reload()
            else window.location.replace(dest)
            return
        }
        if (statusEl) statusEl.textContent = 'None of your Macs answered. Tap a Mac below or try again.'
    }

    if (retryEl) {
        retryEl.addEventListener('click', () => {
            clearSelfRetried()
            window.location.reload()
        })
    }
    window.addEventListener('online', () => void runCheck())
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') void runCheck()
    })
    void runCheck()
})()
