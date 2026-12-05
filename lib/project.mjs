import { posix } from 'node:path'

export const projectLimits = Object.freeze({ files: 100, fileBytes: 256 * 1024, totalBytes: 2 * 1024 * 1024, pathBytes: 1024 })

function text(value, name, max) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || !value.isWellFormed() || value.includes('\0')) {
    throw new Error(name + ' must be nonempty UTF-8 text (maximum ' + max + ' characters).')
  }
  return value.trim()
}

function pathName(value) {
  if (typeof value !== 'string' || !value.isWellFormed() || Buffer.byteLength(value) > projectLimits.pathBytes ||
      value !== value.normalize('NFC') || /[\p{Cc}\p{Cf}<>#%:"\\|?*]/u.test(value)) throw new Error('Invalid portable project path.')
  for (const part of value.split('/')) {
    const lower = part.toLowerCase()
    if (!part || part === '.' || part === '..' || /[. ]$/.test(part) || Buffer.byteLength(part) > 255 ||
        lower === '.git' || /^git~[0-9]+$/i.test(part) || /^(con|prn|aux|nul|clock\$|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part)) {
      throw new Error('Invalid portable project path: ' + value)
    }
  }
  return value
}

/** Parse a generated repository as regular data files, without touching the filesystem. */
export function normalizeProject(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Expected a project object.')
  if (!Array.isArray(input.files) || !input.files.length || input.files.length > projectLimits.files) {
    throw new Error('A project must contain 1–' + projectLimits.files + ' files.')
  }
  const name = text(input.name, 'Project name', 160)
  const approach = text(input.approach, 'Approach', 2000)
  const instructions = text(input.instructions, 'Instructions', 12000)
  const runtime = input.runtime
  if (!runtime || !['web', 'node', 'python', 'source'].includes(runtime.kind)) throw new Error('Invalid project runtime.')
  const entry = pathName(runtime.entry)
  const names = new Map()
  let bytes = 0
  const files = input.files.map(file => {
    if (!file || typeof file !== 'object' || Object.keys(file).some(key => !['path', 'content'].includes(key))) {
      throw new Error('Only regular file entries with path and content are supported.')
    }
    const path = pathName(file.path)
    if (typeof file.content !== 'string' || !file.content.isWellFormed() || file.content.includes('\0')) {
      throw new Error('File content must be UTF-8 text: ' + path)
    }
    const size = Buffer.byteLength(file.content)
    bytes += size
    if (size > projectLimits.fileBytes || bytes > projectLimits.totalBytes) throw new Error('Project file size limit exceeded.')
    const parts = path.split('/')
    for (let i = 0; i < parts.length; i++) {
      const prefix = parts.slice(0, i + 1).join('/')
      const key = prefix.toUpperCase().toLowerCase().normalize('NFC')
      const directory = i < parts.length - 1
      const previous = names.get(key)
      if (previous && (previous.prefix !== prefix || !previous.directory || !directory)) {
        throw new Error('Conflicting project paths: ' + prefix)
      }
      names.set(key, { prefix, directory })
    }
    return { path, content: file.content }
  })
  const found = names.get(entry.toUpperCase().toLowerCase().normalize('NFC'))
  if (!found || found.directory || found.prefix !== entry) throw new Error('Runtime entry must name an included file.')
  const extensions = { web: ['.htm', '.html'], node: ['.js', '.cjs', '.mjs'], python: ['.py'] }
  if (runtime.kind !== 'source' && !extensions[runtime.kind].includes(posix.extname(entry).toLowerCase())) {
    throw new Error('Entry file extension does not match the runtime.')
  }
  return { name, approach, files, runtime: { kind: runtime.kind, entry }, instructions }
}
