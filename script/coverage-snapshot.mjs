import { spawn } from 'child_process'
import { readdir, stat } from 'fs/promises'
import { join, relative } from 'path'

const projectRoot = join(import.meta.dirname, '..')
const pinnedNode = 'v24.19.0'

const areaSpecs = [
  {
    name: 'app/src/lib/api.ts',
    include: ['**/app/src/lib/api.ts'],
    paths: ['app/src/lib/api.ts'],
  },
  {
    name: 'app/src/lib/stores/**',
    include: ['**/app/src/lib/stores/**'],
    paths: ['app/src/lib/stores'],
  },
  {
    name: 'app/src/models/{repository,github-repository,owner,account}.ts',
    include: [
      '**/app/src/models/repository.ts',
      '**/app/src/models/github-repository.ts',
      '**/app/src/models/owner.ts',
      '**/app/src/models/account.ts',
    ],
    paths: [
      'app/src/models/repository.ts',
      'app/src/models/github-repository.ts',
      'app/src/models/owner.ts',
      'app/src/models/account.ts',
    ],
  },
  {
    name: 'app/src/lib/repository-matching.ts',
    include: ['**/app/src/lib/repository-matching.ts'],
    paths: ['app/src/lib/repository-matching.ts'],
  },
  {
    name: 'app/src/lib/endpoint-capabilities.ts',
    include: ['**/app/src/lib/endpoint-capabilities.ts'],
    paths: ['app/src/lib/endpoint-capabilities.ts'],
  },
  {
    name: 'app/src/lib/databases/repositories-database.ts',
    include: ['**/app/src/lib/databases/repositories-database.ts'],
    paths: ['app/src/lib/databases/repositories-database.ts'],
  },
  {
    name: 'app/src/lib/trampoline/**',
    include: ['**/app/src/lib/trampoline/**'],
    paths: ['app/src/lib/trampoline'],
  },
]

function includeFlags() {
  return areaSpecs.flatMap(spec =>
    spec.include.map(pattern => `--test-coverage-include=${pattern}`)
  )
}

async function filesUnder(path) {
  const absolute = join(projectRoot, path)
  const info = await stat(absolute)
  if (info.isFile()) {
    return [path]
  }

  const files = []
  const entries = await readdir(absolute, {
    recursive: true,
    withFileTypes: true,
  })
  for (const entry of entries) {
    if (!entry.isFile() || entry.name.endsWith('.d.ts')) continue
    if (!/\.(ts|tsx)$/.test(entry.name)) continue
    files.push(
      relative(projectRoot, join(entry.parentPath, entry.name)).replaceAll(
        '\\',
        '/'
      )
    )
  }
  return files.sort()
}

function repoPathFromCoverage(file) {
  const normalized = file.replaceAll('\\', '/').replace(/\?.*$/, '')
  const index = normalized.lastIndexOf('app/src/')
  if (index === -1) return normalized.replace(/^\.\//, '')
  return normalized.slice(index)
}

function parseCoverage(text) {
  const lower = text.toLowerCase()
  const start = lower.indexOf('start of coverage report')
  const end = lower.lastIndexOf('end of coverage report')
  if (start === -1 || end === -1 || end < start) return null

  const rows = []
  for (const line of text.slice(start, end).split('\n')) {
    const cleaned = line.replace(/^(?:ℹ|#)\s*/, '').trim()
    if (!cleaned.includes('|') || /^file\b/i.test(cleaned)) continue
    const [file, linePct, branchPct, funcsPct] = cleaned
      .split('|')
      .map(part => part.trim())
    if (!file || file.toLowerCase() === 'all files') continue
    rows.push({
      path: repoPathFromCoverage(file),
      line: linePct,
      branch: branchPct,
      funcs: funcsPct,
    })
  }
  return rows
}

function runTests(extraArgs) {
  const args = [
    join(projectRoot, 'script', 'test.mjs'),
    '--experimental-test-coverage',
    ...includeFlags(),
    ...extraArgs,
  ]

  return new Promise((resolveRun, reject) => {
    const child = spawn(process.execPath, args, {
      cwd: projectRoot,
      stdio: ['inherit', 'pipe', 'inherit'],
    })
    let output = ''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', chunk => {
      output += chunk
      process.stdout.write(chunk)
    })
    child.on('error', reject)
    child.on('exit', code => {
      resolveRun({ output, code: code ?? 1 })
    })
  })
}

function coverageLine(row) {
  const line = `lines ${row.line}%`
  const branch = `branches ${row.branch}%`
  const funcs = `functions ${row.funcs}%`
  return `  ${row.path}  ${line}  ${branch}  ${funcs}`
}

function limitations() {
  return [
    'What this report can tell us',
    "  Per-file line, branch, and function percentages from Node's table.",
    '  Which loaded scope files have 0% line coverage.',
    'What it cannot tell us',
    '  Node\'s table omits files the run never loaded. "no tests touch this"',
    '  is this script comparing that table to the scope files on disk.',
    '  A missing row does not say whether any test mentions the file.',
    '  File percentages cannot be combined into an area percentage.',
    '  The table has no covered and total counts.',
    '  script/test.mjs does not pass --enable-source-maps, and this',
    '  command does not add it. Uncovered line numbers in the full table',
    '  are whatever that runner reports.',
    '  https://nodejs.org/api/test.html#collecting-code-coverage',
  ].join('\n')
}

function render(rows, filesByArea, version) {
  const lines = ['', `Coverage snapshot (node ${version})`]
  if (version !== pinnedNode) {
    lines.push(`Node is ${version}; .node-version pins ${pinnedNode}.`)
  }
  if (rows === null) {
    lines.push('The Node coverage report was not in the test output.')
    lines.push('', limitations())
    return `${lines.join('\n')}\n`
  }

  const byPath = new Map(rows.map(row => [row.path, row]))
  const matched = new Set()
  const zero = []

  for (const spec of areaSpecs) {
    lines.push('', spec.name)
    const loaded = []
    const untouched = []
    for (const file of filesByArea.get(spec.name)) {
      const row = byPath.get(file)
      if (!row) {
        untouched.push(file)
        continue
      }
      matched.add(file)
      loaded.push(row)
      if (Number(row.line) === 0) zero.push(file)
    }
    if (loaded.length === 0) {
      lines.push('  no tests touch this')
      for (const file of untouched) lines.push(`  ${file}`)
      continue
    }
    for (const row of loaded) lines.push(coverageLine(row))
    for (const file of untouched) lines.push(`  ${file}  no tests touch this`)
  }

  lines.push('', 'Zero line coverage')
  if (zero.length === 0) lines.push('  none')
  else for (const file of zero) lines.push(`  ${file}`)

  const unmatched = rows.filter(row => !matched.has(row.path))
  if (unmatched.length > 0) {
    lines.push('', 'Coverage rows outside the scope file list')
    for (const row of unmatched) lines.push(coverageLine(row))
  }

  lines.push('', limitations())
  return `${lines.join('\n')}\n`
}

const filesByArea = new Map()
for (const spec of areaSpecs) {
  const files = []
  for (const path of spec.paths) files.push(...(await filesUnder(path)))
  filesByArea.set(spec.name, files.sort())
}

const { output, code } = await runTests(process.argv.slice(2))
process.stdout.write(render(parseCoverage(output), filesByArea, process.version))
process.exit(code)
