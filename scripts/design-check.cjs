const ts = require('typescript')
const postcss = require('postcss')

const prefix = 'src/renderer/src/'
const excluded = /^(?:phone\/|design\/|components\/(?:ui\/|HtmlDoc\/|ChatView\/(?:markdown\/|InlineDocuments\.)|(?:Fullscreen)?TerminalView\.|(?:Chat)?FilePreview(?:Selection|Resize)?\.))/
const replacements = {
    switch: 'Switch', find: 'FindField', copy: 'CopyButton', button: 'Button',
    font: 'text-ds-meta, text-ds-control, text-ds-label or text-ds-detail-title',
    background: 'bg-ds-page, bg-ds-surface or bg-ds-fill'
}

// Match literal sizes and colors, leaving inherited values and CSS variables alone.
const size = /^[\d.]+(?:px|rem|em)$/
const color = /^(?:#[\da-f]+\b|(?:rgba?|hsla?|oklch)\(|black\b|white\b)/i

function scan(file, source) {
    const hits = {}
    const add = (kind, line) => (hits[kind] ??= []).push(line)
    if (file.endsWith('.css')) {
        postcss.parse(source, { from: file }).walkDecls(decl => {
            if (/\.(?:xterm|chat-md|chat-markdown)\b/.test(decl.parent.selector)) return
            if (decl.prop === 'font-size' && size.test(decl.value)) add('font', decl.source.start.line)
            if (/^background(-color)?$/.test(decl.prop) && color.test(decl.value)) add('background', decl.source.start.line)
        })
        return hits
    }

    const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
    const line = pos => tree.getLineAndCharacterOfPosition(pos).line + 1
    const definitions = new Map()
    const literal = node => ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)
    function collect(node) {
        if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
            const value = node.initializer
            if (ts.isStringLiteralLike(value) || ts.isTemplateExpression(value)) definitions.set(node.name.text, value.getText())
        }
        if (literal(node)) {
            const text = node.getText()
            for (const match of text.matchAll(/\b(text|bg)-\[([^\]]+)\]/g)) {
                const at = line(node.getStart() + match.index)
                if (match[1] === 'text' && size.test(match[2])) add('font', at)
                if (match[1] === 'bg' && color.test(match[2])) add('background', at)
            }
        }
        if (ts.isPropertyAssignment(node)) {
            const key = node.name.text
            const value = node.initializer
            if (key === 'fontSize' && (ts.isNumericLiteral(value) || (ts.isStringLiteralLike(value) && size.test(value.text)))) add('font', line(node.getStart()))
            if (/^background(Color)?$/.test(key) && ts.isStringLiteralLike(value) && color.test(value.text)) add('background', line(node.getStart()))
        }
        ts.forEachChild(node, collect)
    }
    collect(tree)

    // Include shared class constants in both className={btn} and template expressions.
    function classes(node) {
        if (!node) return ''
        if (ts.isIdentifier(node)) return definitions.get(node.text) ?? ''
        if (literal(node)) return node.getText()
        return node.getChildren(tree).map(classes).join(' ')
    }

    function inspect(node) {
        if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
            const tag = node.tagName.getText()
            const attrs = new Map(node.attributes.properties.filter(ts.isJsxAttribute).map(a => [a.name.getText(), a.initializer]))
            const attr = name => attrs.get(name)?.getText() ?? ''
            const at = line(node.getStart())
            const native = /^[a-z]/.test(tag)
            const button = tag === 'button' || (native && /['"]button['"]/.test(attr('role')))
            const css = button ? classes(attrs.get('className')) : ''
            const content = ts.isJsxOpeningElement(node) ? node.parent.getText() : node.getText()
            if ((native && /['"]switch['"]/.test(attr('role'))) ||
                (button && !attr('role') && /rounded-full/.test(css) && /\bw-/.test(css) && /\bh-/.test(css) && /translate-x-|aria-pressed|aria-checked/.test(content))) {
                add('switch', at)
            } else if (tag === 'input' && ['type', 'role', 'placeholder', 'aria-label'].some(name => /find|filter|search|찾기|검색/i.test(attr(name)))) {
                add('find', at)
            } else if (button) {
                if (/copy|clipboard\.writeText/i.test([attr('onClick'), attr('aria-label'), attr('title')].join(' ')) || /<Copy\b|>\s*Copy\b/.test(content)) {
                    add('copy', at)
                } else if (/(?:^|[\s'"`])border(?=$|[\s'"`])/.test(css) && /\b(?:text-xs|text-\[1[012]px\]|text-ds-control|h-[67]\b|h-\[28px\])/.test(css)) {
                    add('button', at)
                }
            }
        }
        ts.forEachChild(node, inspect)
    }
    inspect(tree)
    return hits
}

function measure(files, read) {
    const result = {}
    for (const file of files) {
        if (!file.startsWith(prefix) || !/\.(?:tsx?|css)$/.test(file)) continue
        const key = file.slice(prefix.length)
        if (excluded.test(key)) continue
        const source = read(file)
        if (source == null) continue
        const hits = scan(key, source)
        if (Object.keys(hits).length) result[key] = hits
    }
    return result
}

function counts(measurements) {
    return Object.fromEntries(Object.entries(measurements).map(([file, hits]) => [
        file, Object.fromEntries(Object.entries(hits).map(([kind, lines]) => [kind, lines.length]))
    ]))
}

function compare(actual, recorded, fail, warn) {
    for (const file of new Set([...Object.keys(actual), ...Object.keys(recorded)])) {
        for (const [kind, replacement] of Object.entries(replacements)) {
            const lines = actual[file]?.[kind] ?? []
            const limit = recorded[file]?.[kind] ?? 0
            if (lines.length > limit) {
                fail('design', `${kind} ${limit} → ${lines.length}. Use ${replacement}`, prefix + file + ':' + lines.join(','))
            } else if (lines.length < limit) {
                warn('design', `Lower ${kind} in scripts/design-baseline.json from ${limit} to ${lines.length}`, prefix + file)
            }
        }
    }
}

module.exports = { measure, counts, compare }
