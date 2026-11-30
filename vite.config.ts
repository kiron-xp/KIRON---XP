import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {defineConfig} from 'vite';
import {VitePWA} from 'vite-plugin-pwa';

export default defineConfig(() => {
  const repoName = process.env.GITHUB_REPOSITORY?.split('/')[1];
  const githubPagesBase =
    repoName && !repoName.endsWith('.github.io') ? `/${repoName}/` : '/';
  const explicitBase = process.env.VITE_BASE_PATH?.trim();
  const basePath = explicitBase
    ? explicitBase.endsWith('/')
      ? explicitBase
      : `${explicitBase}/`
    : process.env.GITHUB_ACTIONS
    ? githubPagesBase
    : '/';

  return {
    base: basePath,
    plugins: [
      react(),
      tailwindcss(),
      VitePWA({
        strategies: 'injectManifest',
        srcDir: 'src',
        filename: 'sw.ts',
        registerType: 'autoUpdate',
        includeAssets: [
          'favicon.ico',
          'apple-touch-icon.png',
          'favicon-48x48.png',
          'favicon-96x96.png',
          'favicon-192x192.png',
          'icon-512x512.png',
          'pwa-maskable-512x512.png',
        ],
        manifest: {
          id: basePath,
          name: 'KIRON-XP',
          short_name: 'KIRON-XP',
          description:
            'KIRON-XP – Private encrypted personal vault for 2FA codes, emails, notes, photos, videos, voices, and APKs.',
          theme_color: '#7c3aed',
          background_color: '#020617',
          display: 'standalone',
          start_url: basePath,
          scope: basePath,
          icons: [
            {
              src: `${basePath}favicon-192x192.png`,
              sizes: '192x192',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: `${basePath}icon-512x512.png`,
              sizes: '512x512',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: `${basePath}pwa-maskable-512x512.png`,
              sizes: '512x512',
              type: 'image/png',
              purpose: 'maskable',
            },
          ],
          share_target: {
            action: `${basePath}share-target`,
            method: 'POST',
            enctype: 'multipart/form-data',
            params: {
              title: 'title',
              text: 'text',
              url: 'url',
              files: [
                {
                  name: 'media',
                  accept: [
                    'audio/*',
                    'audio/ogg',
                    'audio/opus',
                    'audio/mpeg',
                    'audio/mp4',
                    'audio/aac',
                    'audio/wav',
                    'audio/amr',
                    'audio/webm',
                    'audio/3gpp',
                    'application/ogg',
                    'application/octet-stream',
                    'video/*',
                    'image/*',
                    'application/vnd.android.package-archive',
                    '.ogg',
                    '.opus',
                    '.m4a',
                    '.mp3',
                    '.aac',
                    '.wav',
                    '.amr',
                    '.mp4',
                    '.jpg',
                    '.jpeg',
                    '.png',
                    '.webp',
                    '.apk',
                  ],
                },
              ],
            },
          },
        },
        injectManifest: {
          globPatterns: ['**/*.{js,css,html,ico,png,svg,webp,woff,woff2}'],
          globIgnores: ['assets/aistudio/**'],
          maximumFileSizeToCacheInBytes: 5 * 1024 * 1024,
        },
        devOptions: {
          enabled: true,
          type: 'module',
        },
      }),
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(__dirname, 'dist');
          const srcAssets = path.resolve(__dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
        },
      },
    ],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
