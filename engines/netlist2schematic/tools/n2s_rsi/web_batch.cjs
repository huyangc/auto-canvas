// Consume one offline batch. No solving, no uploads, no application server.
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const { pathToFileURL } = require('node:url')
const { createHash } = require('node:crypto')
const root = path.resolve(process.env.JUDGE_PLAYWRIGHT_ROOT || process.cwd())
// Do not trust a stale dist/ or rebuild the user's development checkout.
const { registerHooks, stripTypeScriptTypes } = require('node:module')
const { fileURLToPath } = require('node:url')
const moduleRoot = (pkg) =>
  pkg === 'netlist2schematic-bridge'
    ? path.join(__dirname, '../../../../packages', pkg)
    : path.join(root, 'packages', pkg)
const moduleUrl = (pkg, file = 'index.ts') => pathToFileURL(path.join(moduleRoot(pkg), 'src', file)).href
registerHooks({
  resolve(spec, ctx, next) {
    if (/^@icm\/[\w-]+$/.test(spec)) return { url: moduleUrl(spec.slice(5)), shortCircuit: true }
    if (ctx.parentURL?.endsWith('.ts') && spec.startsWith('.') && spec.endsWith('.js')) {
      const ts = new URL(spec.slice(0, -3) + '.ts', ctx.parentURL)
      if (fs.existsSync(ts)) return { url: ts.href, shortCircuit: true }
    }
    return next(spec, ctx)
  },
  load(url, ctx, next) {
    if (url.endsWith('.ts') && url.startsWith('file:')) {
      const code = fs.readFileSync(fileURLToPath(url), 'utf8')
      let source
      try {
        source = stripTypeScriptTypes(code, { mode: 'strip', sourceUrl: url })
      } catch (err) {
        if (err.code !== 'ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX') throw err
        source = stripTypeScriptTypes(code, { mode: 'transform', sourceUrl: url })
      }
      return { source, format: 'module', shortCircuit: true }
    }
    return next(url, ctx)
  },
})
const mod = (pkg) => import(moduleUrl(pkg))
const sha = (x) => createHash('sha256').update(x).digest('hex')
const fold = (s) => s.toLowerCase()

function bind(wire, profile, doc) {
  // Component IDs in an imported .cir are native instance IDs. Reconstruct
  // aliases by pin contact, never by resemblance or by positional proximity.
  const ids = new Map(),
    nets = new Map(),
    reverse = new Map()
  const terminals = new Map()
  for (const net of doc.nets)
    for (const t of net.terminals) {
      const key = JSON.stringify([t.instanceId, t.pinName])
      assert(!terminals.has(key), 'repeated physical terminal')
      terminals.set(key, profile.net_names[net.id])
    }
  const native = Object.entries(profile.components)
  assert.equal(native.length, wire.components.length, 'component count')
  for (const c of wire.components) {
    const matches = native.filter(([, v]) => fold(v.instance_id) === fold(c.engine_id))
    assert.equal(matches.length, 1, 'ambiguous instance ID')
    const [engineId, cmp] = matches[0]
    ids.set(c.engine_id, engineId)
    c.engine_id = engineId
    c.instance_id = cmp.instance_id
    const pins = new Set(c.pins.map((p) => p.name))
    assert.equal(pins.size, c.pins.length, 'repeated pin')
    for (const p of c.pins) {
      const key = JSON.stringify([c.instance_id, cmp.native_pin_names?.[p.name] ?? p.name])
      const alias = terminals.get(key)
      assert(alias, 'missing physical terminal')
      if (nets.has(p.net)) assert.equal(alias, nets.get(p.net), 'net split')
      if (reverse.has(alias)) assert.equal(p.net, reverse.get(alias), 'net join')
      nets.set(p.net, alias)
      reverse.set(alias, p.net)
      p.net = alias
    }
  }
  assert.equal(new Set(ids.values()).size, native.length, 'non-bijective instance map')
  const get = (map, key) => {
    assert(map.has(key), 'unknown wire endpoint')
    return map.get(key)
  }
  wire.routes = Object.fromEntries(Object.entries(wire.routes).map(([n, lines]) => [get(nets, n), lines]))
  for (const group of wire.power) {
    group.component_id = get(ids, group.component_id)
    group.net = get(nets, group.net)
    for (const t of group.rail_taps || []) t.component_id = get(ids, t.component_id)
  }
}

async function main() {
  const rows = JSON.parse(fs.readFileSync(0, 'utf8'))
  if (process.argv[2] === '--reference') {
    const [{ parseProject }, { renderDocumentSvg }, { createProjectSymbolResolver, builtInSymbols }] =
      await Promise.all(['project-protocol', 'render-svg', 'symbols'].map(mod))
    const result = rows.map(({ id, raw }) => {
      try {
        const source = Buffer.from(raw, 'base64')
        const project = parseProject(source.toString('utf8'))
        const doc = project.documents.find((x) => x.id === project.topDocumentId)
        assert(doc && project.documents.length === 1, 'ambiguous reference document')
        const svg = renderDocumentSvg(doc, createProjectSymbolResolver(project, builtInSymbols))
        return { id, digest: sha(source), image: Buffer.from(svg).toString('base64') }
      } catch (e) {
        return { id, error: String(e.message).slice(0, 120) }
      }
    })
    process.stdout.write(JSON.stringify(result))
    return
  }
  const [{ importSpiceSources }, { serializeProject, parseProject }, bridge] = await Promise.all(
    ['spice', 'project-protocol', 'netlist2schematic-bridge'].map(mod),
  )
  const { verifyWebWinner } = await import(moduleUrl('netlist2schematic-bridge', 'web-result.ts'))
  const { chromium } = require(require.resolve('@playwright/test', { paths: [root] }))
  const binary = process.env.JUDGE_CHROMIUM || 'C:/Program Files/Google/Chrome/Application/chrome.exe'
  const browser = await chromium.launch({
    executablePath: fs.existsSync(binary) ? binary : undefined,
    headless: true,
    args: ['--disable-background-networking'],
  })
  try {
    const ctx = await browser.newContext({ offline: true, serviceWorkers: 'block' })
    const result = await Promise.all(
      rows.map(async (row) => {
        let phase = 'import'
        try {
          const { project: input } = await importSpiceSources(
            [{ path: 'input.cir', bytes: Buffer.from(row.source, 'base64') }],
            'input.cir',
          )
          assert(input, 'SPICE import failed')
          const bytes = Buffer.from(serializeProject(input)),
            project = parseProject(bytes.toString())
          const docs = project.documents.filter((d) =>
            row.cell ? fold(d.name) === fold(row.cell) : d.id === project.topDocumentId,
          )
          assert.equal(docs.length, 1, 'ambiguous import document')
          const doc = docs[0],
            documentId = doc.id
          phase = 'binding'
          const snap = bridge.snapshotDocument(project, documentId, bytes),
            profile = bridge.compileSnapshot(snap)
          const wire = bridge.parseWirePlan(row.wire)
          bind(wire, profile, doc)
          phase = 'native'
          const live = input.documents.find((d) => d.id === documentId)
          const webTerminalOrder = { id: live.id, revision: live.revision, nets: live.nets }
          const plan = bridge.buildNativePlan(snap, profile, wire)
          const applied = bridge.applyNativePlan({
            project,
            bytes,
            documentId,
            plan,
            svg: true,
            webTerminalOrder,
          })
          phase = 'winner'
          const expected = applied.project.documents.find((d) => d.id === documentId)
          // Source here is the canonicalized .cir import for this replay.
          verifyWebWinner(
            { ...wire, result_kind: 'complete', source_hash: sha(bytes) },
            row.selected,
            profile.net_names,
            plan,
            expected,
            profile.floating_nodes,
          )
          phase = 'atomic'
          const transaction = bridge.browserResult({
            bytes,
            project: input,
            documentId,
            plan,
            validation: applied.report,
            expected: applied.project,
          })
          const v = transaction.validation
          assert(transaction.resultKind === 'complete' && transaction.result.edits.length > 0)
          assert(v.complete && v.electricalEquivalent && v.geometryValid && v.atomicTransaction)
          assert.equal(v.pendingRoutingGuides, 0, 'unrouted guides')
          phase = 'display'
          const page = await ctx.newPage()
          const svg = Buffer.from(applied.svg)
          const ink = await page.evaluate(async (data) => {
            const pic = new Image()
            pic.src = 'data:image/svg+xml;base64,' + data
            await pic.decode()
            const target = document.createElement('canvas')
            const scale = Math.min(1024 / pic.naturalWidth, 1024 / pic.naturalHeight)
            target.width = pic.naturalWidth * scale
            target.height = pic.naturalHeight * scale
            const pen = target.getContext('2d')
            pen.fillStyle = 'white'
            pen.fillRect(0, 0, target.width, target.height)
            pen.drawImage(pic, 0, 0, target.width, target.height)
            const pixels = pen.getImageData(0, 0, target.width, target.height).data
            let dark = 0
            for (let i = 0; i < pixels.length; i += 4)
              if (pixels[i] + pixels[i + 1] + pixels[i + 2] < 600) dark++
            return dark
          }, svg.toString('base64'))
          assert(ink > 25, 'empty drawing')
          await page.close()
          return {
            id: row.id,
            ok: true,
            candidate: wire.selected_candidate,
            edits: transaction.result.edits.length,
            svg: sha(svg),
            ink,
            engine: row.svg,
            electrical: v.electricalEquivalent,
            atomic: v.atomicTransaction,
            geometry: v.geometryValid,
            pending: v.pendingRoutingGuides,
          }
        } catch (e) {
          return { id: row.id, ok: false, phase, error: String(e.message).slice(0, 320), engine: row.svg }
        }
      }),
    )
    process.stdout.write(JSON.stringify(result))
  } finally {
    await browser.close()
  }
}
main().catch((e) => {
  process.stderr.write(String(e.message).slice(0, 260))
  process.exitCode = 1
})
