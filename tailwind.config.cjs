/** @type {import('tailwindcss').Config} */
module.exports = {
    darkMode: 'class',
    content: [
        "./src/renderer/index.html",
        "./src/renderer/src/**/*.{js,ts,jsx,tsx}",
    ],
    theme: {
        extend: {
            fontSize: {
                'ds-meta': ['var(--ds-meta)', '16px'],
                'ds-control': ['var(--ds-control)', '16px'],
                'ds-label': ['var(--ds-label)', '20px'],
                'ds-detail-title': ['var(--ds-detail-title)', '24px'],
            },
            colors: {
                ds: Object.fromEntries([
                    'page', 'surface', 'fill', 'line', 'ink', 'ink-2', 'selected', 'primary',
                    'primary-pressed', 'focus', 'switch-on', 'warning', 'warning-fill', 'danger', 'success',
                ].map(name => [name, `var(--ds-${name})`])),
                glass: {
                    100: 'rgba(255, 255, 255, 0.1)',
                    200: 'rgba(255, 255, 255, 0.2)',
                    300: 'rgba(255, 255, 255, 0.3)',
                    border: 'rgba(255, 255, 255, 0.1)',
                }
            },
            backdropBlur: {
                xs: '2px',
            }
        },
    },
    plugins: [],
}
