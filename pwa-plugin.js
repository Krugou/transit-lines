// Makes the built game installable and playable offline. Only runs on `vite build`,
// so the dev server never caches anything.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

// Every game on krugou.github.io shares one origin, so caches are named per game
// and a worker only ever deletes its own.
const worker = (prefix, version, files) => `const PREFIX = ${JSON.stringify(prefix)};
const CACHE = PREFIX + ${JSON.stringify(version)};
const FILES = ${JSON.stringify(files)};

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(FILES.map((file) => new Request(file, { cache: 'reload' }))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key.startsWith(PREFIX) && key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || request.headers.has('range') || !request.url.startsWith(self.registration.scope)) return;
  event.respondWith(respond(request));
});

async function respond(request) {
  const cache = await caches.open(CACHE);
  // The page comes from the network when there is one, so updates show at once.
  if (request.mode === 'navigate') {
    try {
      return await fetch(request);
    } catch {
      return (await cache.match(request, { ignoreSearch: true })) ?? (await cache.match('./')) ?? Response.error();
    }
  }
  const cached = await cache.match(request, { ignoreVary: true });
  if (cached) return cached;
  const response = await fetch(request);
  if (response.status === 200) await cache.put(request, response.clone());
  return response;
}
`;

const register = `if ('serviceWorker' in navigator) {
  addEventListener('load', () => navigator.serviceWorker.register('./sw.js').catch(() => {}));
}
`;

/** Large or rarely needed files are cached when first used instead of up front. */
const later = /^sounds\/|\.(map|zip)$|^(sw\.js|index\.html|cover\.jpg)$/;

export default function pwa() {
  let outDir;
  return {
    name: 'pwa',
    apply: 'build',
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
    },
    transformIndexHtml: () => [
      { tag: 'link', attrs: { rel: 'manifest', href: './manifest.webmanifest' }, injectTo: 'head' },
      { tag: 'link', attrs: { rel: 'apple-touch-icon', href: './apple-touch-icon.png' }, injectTo: 'head' },
      { tag: 'script', attrs: { src: './register-sw.js', defer: true }, injectTo: 'head' },
    ],
    closeBundle() {
      writeFileSync(join(outDir, 'register-sw.js'), register);
      const all = readdirSync(outDir, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => relative(outDir, join(entry.parentPath, entry.name)).replaceAll('\\', '/'))
        .filter((file) => file !== 'sw.js')
        .sort();
      const hash = createHash('sha256');
      for (const file of all) hash.update(file).update(readFileSync(join(outDir, file)));
      const { name } = JSON.parse(readFileSync(join(outDir, 'manifest.webmanifest'), 'utf8'));
      const files = ['./', ...all.filter((file) => !later.test(file)).map((file) => encodeURI(file))];
      writeFileSync(join(outDir, 'sw.js'), worker(`pwa:${name}:`, hash.digest('hex').slice(0, 12), files));
    },
  };
}
