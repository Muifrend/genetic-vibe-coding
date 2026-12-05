import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { normalizeDesign } from '../candidate/model.mjs'

const asset = name => readFileSync(new URL('../candidate/' + name, import.meta.url), 'utf8')
const readme = `# Civic service request app

Extract all the files into an empty directory. From that directory, start a local static server:

\`\`\`sh
python3 -m http.server 8100 --bind 127.0.0.1
\`\`\`

Open http://127.0.0.1:8100/ in your browser. Staff access is simulated. Requests are saved in that browser for this copy of the app. Use Ctrl+C to stop the server.
`

function field(block, at, size, number) {
  const value = number.toString(8).padStart(size - 1, '0')
  if (value.length >= size) throw new Error('Archive field is too large.')
  block.write(value + '\0', at, size, 'ascii')
}

// The export owns all entry names. Every entry is a regular file in the archive root.
function tar(files) {
  const parts = []
  for (const [name, text] of Object.entries(files)) {
    const bytes = Buffer.from(text, 'utf8')
    const header = Buffer.alloc(512)
    header.write(name, 0, 100, 'ascii')
    field(header, 100, 8, 0o644)
    field(header, 108, 8, 0)
    field(header, 116, 8, 0)
    field(header, 124, 12, bytes.length)
    field(header, 136, 12, 0)
    header.fill(0x20, 148, 156)
    header.write('0', 156)
    header.write('ustar\0', 257)
    header.write('00', 263)
    const checksum = header.reduce((sum, byte) => sum + byte, 0)
    header.write(checksum.toString(8).padStart(6, '0') + '\0 ', 148)
    parts.push(header, bytes, Buffer.alloc((512 - bytes.length % 512) % 512))
  }
  parts.push(Buffer.alloc(1024))
  return Buffer.concat(parts)
}

function escapeTitle(value) {
  return value.replace(/[&<>]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[ch])
}

function sourceFiles(artifact, scope) {
  const required = ['name', 'approach', 'html', 'css', 'js']
  if (required.some(key => typeof artifact[key] !== 'string')) throw new Error('Invalid source artifact.')
  const key = fingerprint(required.map(key => artifact[key]), scope)
  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self'; style-src 'self'; img-src data:; connect-src 'none'; object-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'">
  <title>${escapeTitle(artifact.name)}</title>
  <link rel="stylesheet" href="./app.css">
  <script src="./civic-store.js"></script>
</head>
<body>
${artifact.html}
<script src="./app.js"></script>
</body>
</html>
`
  const bridge = `(() => {
  const key = 'civic-export:${key}:' + location.pathname;
  window.civicStore = Object.freeze({
    async get() {
      const saved = localStorage.getItem(key);
      return saved === null ? null : JSON.parse(saved);
    },
    async set(value) {
      const json = JSON.stringify(value);
      if (json === undefined || json.length > 65536) return false;
      localStorage.setItem(key, json);
      return true;
    }
  });
})();
`
  return { 'index.html': html, 'app.css': artifact.css, 'app.js': artifact.js, 'civic-store.js': bridge }
}

function fingerprint(material, scope) {
  return createHash('sha256').update(JSON.stringify([scope ?? '', material])).digest('hex')
}

function rehearsalFiles(artifact, scope) {
  const design = normalizeDesign(artifact.design)
  const key = fingerprint(design, scope)
  // The trusted preview normally gets this scope from its local HTTP server.
  // A plain static server cannot supply that header; the client also accepts a URL scope.
  const startup = `(() => {
  const url = new URL(location.href);
  url.searchParams.set('scope', 'export-${key}');
  history.replaceState(null, '', url);
})();
`
  return {
    'index.html': asset('index.html').replace('</head>', '<script src="./scope.js"></script>\n</head>'),
    'app.js': asset('app.js'),
    'model.mjs': asset('model.mjs'),
    'style.css': asset('style.css'),
    'design.json': JSON.stringify(design, null, 2) + '\n',
    'scope.js': startup
  }
}

export function createCandidateArchive(artifact, { scope } = {}) {
  if (!artifact || !['source', 'rehearsal'].includes(artifact.type)) throw new Error('Unsupported candidate artifact.')
  const files = artifact.type === 'source' ? sourceFiles(artifact, scope) : rehearsalFiles(artifact, scope)
  return tar({ ...files, 'README.md': readme })
}
