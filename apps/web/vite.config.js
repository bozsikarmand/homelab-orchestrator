import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { gzipSync } from 'zlib';
const INITIAL_JS_BUDGET_KB = 500;
/**
 * Vite plugin that enforces a gzipped initial-JS budget.
 * It sums the entry chunks emitted by the build and fails the build if the
 * total exceeds the configured limit.
 */
function bundleBudgetPlugin() {
    return {
        name: 'homelab:bundle-budget',
        enforce: 'post',
        writeBundle(_options, bundle) {
            let totalGzipped = 0;
            for (const [fileName, chunk] of Object.entries(bundle)) {
                if (chunk.type === 'chunk' && chunk.isEntry && /\.js$/.test(fileName)) {
                    const gzipped = gzipSync(Buffer.from(chunk.code)).length;
                    totalGzipped += gzipped;
                    // eslint-disable-next-line no-console
                    console.log(`  ${fileName}: ${(gzipped / 1024).toFixed(2)} KB gzipped`);
                }
            }
            const totalKb = totalGzipped / 1024;
            if (totalKb > INITIAL_JS_BUDGET_KB) {
                throw new Error(`Initial JS bundle budget exceeded: ${totalKb.toFixed(2)} KB > ${INITIAL_JS_BUDGET_KB} KB`);
            }
            // eslint-disable-next-line no-console
            console.log(`Initial JS bundle: ${totalKb.toFixed(2)} KB / ${INITIAL_JS_BUDGET_KB} KB budget`);
        },
    };
}
export default defineConfig({
    plugins: [tailwindcss(), react(), bundleBudgetPlugin()],
    server: {
        port: 5173,
        proxy: {
            '/api': {
                target: 'http://localhost:3001',
                changeOrigin: true,
            },
            '/ws': {
                target: 'ws://localhost:3001',
                ws: true,
            },
        },
    },
});
