import { readFileSync, writeFileSync, existsSync } from 'fs';
import { resolve } from 'path';

// Gives every build, and every start of the dev server, its own version. It goes in:
//   - sw.js, so browsers see a new service worker
//   - index.html, as <meta name="app-version">: the version that is running
//   - /version.json: the newest version, which src/utils/appUpdate.js compares with it
export default function swVersionPlugin() {
  let version = String(Date.now());
  const root = import.meta.dirname;
  const withVersion = (sw) => sw.replace(/'__BUILD_VERSION__'/, `'${version}'`);
  const versionJson = () => JSON.stringify({ version });

  return {
    name: 'sw-version-plugin',

    transformIndexHtml: () => [
      { tag: 'meta', attrs: { name: 'app-version', content: version }, injectTo: 'head-prepend' },
    ],

    // Dev server: serve both files from memory, and never let Cloudflare or a phone keep them
    configureServer(server) {
      // Hot reload is off (see vite.config.js), so an edited file counts as a new version
      server.watcher.on('all', () => { version = String(Date.now()); });

      server.middlewares.use((req, res, next) => {
        const path = req.url.split('?')[0];
        if (path !== '/sw.js' && path !== '/version.json') return next();
        res.setHeader('Cache-Control', 'no-store');
        if (path === '/version.json') {
          res.setHeader('Content-Type', 'application/json');
          return res.end(versionJson());
        }
        res.setHeader('Content-Type', 'application/javascript');
        return res.end(withVersion(readFileSync(resolve(root, 'public/sw.js'), 'utf-8')));
      });
    },

    // Production build: public/serve.json sets the same headers for `serve`
    closeBundle() {
      const swPath = resolve(root, 'dist/sw.js');
      if (!existsSync(swPath)) return;
      const sw = readFileSync(swPath, 'utf-8');
      const updated = withVersion(sw);
      if (updated === sw) throw new Error('No __BUILD_VERSION__ in sw.js: installed apps would never update');
      writeFileSync(swPath, updated, 'utf-8');
      writeFileSync(resolve(root, 'dist/version.json'), versionJson(), 'utf-8');
      console.log(`✅ Build version ${version} written to dist/sw.js and dist/version.json`);
    },
  };
}
