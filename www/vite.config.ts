import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig, type Plugin } from 'vite';

/** Pages du site : chaque adresse est un fichier HTML statique (les anciennes adresses sont conservées). */
const pages = [
  'index.html',
  'presentation/index.html',
  'installation/index.html',
  'installation/autreplateforme/index.html',
  'carroyage-dfci/index.html',
  'convertisseur/index.html',
  'confidentialite/index.html',
  'mentions-legales/index.html',
  '404.html',
];

/** Remplace <!--#head-->, <!--#header--> et <!--#footer--> par les fichiers de src/partials. */
function partials(): Plugin {
  return {
    name: 'partials',
    transformIndexHtml: {
      order: 'pre',
      handler: (html) =>
        html.replace(/<!--#(head|header|footer)-->/g, (_, name) =>
          readFileSync(resolve(__dirname, `src/partials/${name}.html`), 'utf8'),
        ),
    },
  };
}

export default defineConfig({
  plugins: [partials()],
  // Test sur téléphone via un tunnel HTTPS (cloudflared tunnel --url http://localhost:4174)
  preview: { port: 4174, allowedHosts: ['.trycloudflare.com'] },
  build: {
    rollupOptions: {
      input: Object.fromEntries(pages.map((p) => [p.replace(/\/?index\.html$|\.html$/, '') || 'index', resolve(__dirname, p)])),
    },
  },
});
