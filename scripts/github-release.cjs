const { spawnSync } = require('node:child_process')

const RELEASE_REPO = 'woorichicken/CLI_manager'

function parseRelease(data, expectedVersion) {
    const version = /^v(\d+\.\d+\.\d+)$/.exec(data?.tag_name)?.[1]
    if (!version || data.draft !== false || typeof data.prerelease !== 'boolean') return null
    if (expectedVersion === undefined ? data.prerelease : version !== expectedVersion) return null
    return { version, optional: data.prerelease }
}

function readRelease(version) {
    const path = version === undefined ? 'latest' : `tags/v${version}`
    const result = spawnSync('gh', ['api', `repos/${RELEASE_REPO}/releases/${path}`], {
        encoding: 'utf8', timeout: 20_000
    })
    if (result.status !== 0 || result.error) return null
    try {
        return parseRelease(JSON.parse(result.stdout), version)
    } catch {
        return null
    }
}

module.exports = { RELEASE_REPO, parseRelease, readRelease }
