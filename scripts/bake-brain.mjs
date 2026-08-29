// bake-brain.mjs
// Bakes a human-brain GLB model into two coordinate-only artefacts used by the
// Brain view. It ships ONLY normalised coordinates, never the source mesh, so
// the proprietary / licensed model itself is never redistributed.
//
//   public/brain-shell.json : mesh vertices (used to seed the interior)
//   public/brain-wire.json  : deduplicated triangle EDGES as flat line
//                             segments [ax,ay,az, bx,by,bz, ...], rendered as
//                             the faint wireframe outline of the brain.
//
// Usage:
//   node scripts/bake-brain.mjs /path/to/brain.glb
//
// The model used during development was a low-poly human brain GLB. Any GLB
// with a brain-shaped mesh will work; the output is normalised to a fixed
// half-extent so the app does not depend on the model's original scale.
//
// The GLB is intentionally NOT committed (see .gitignore). Only the baked
// JSON coordinate files are committed.

import fs from 'fs'

const SRC = process.argv[2]
if (!SRC) {
  console.error('Usage: node scripts/bake-brain.mjs /path/to/brain.glb')
  process.exit(1)
}
const OUT_SHELL = new URL('../public/brain-shell.json', import.meta.url).pathname
const OUT_WIRE = new URL('../public/brain-wire.json', import.meta.url).pathname
const SHELL_MAX = 6000  // cap shell vertices for interior seeding
const EDGE_MAX = 9000   // cap wireframe edges for perf
const TARGET = 34       // normalised half-extent of the largest axis

const buf = fs.readFileSync(SRC)
let o = 12, json = null, bin = null
while (o < buf.length) {
  const len = buf.readUInt32LE(o); o += 4
  const type = buf.readUInt32LE(o); o += 4
  const data = buf.subarray(o, o + len); o += len
  if (type === 0x4E4F534A) json = JSON.parse(data.toString('utf8'))       // JSON
  else if (type === 0x004E4942) bin = data                                 // BIN
}
const CT = { 5120: Int8Array, 5121: Uint8Array, 5122: Int16Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array }
const NC = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 }
function readAccessor(idx) {
  const acc = json.accessors[idx]
  const bv = json.bufferViews[acc.bufferView]
  const TA = CT[acc.componentType], comps = NC[acc.type]
  const off = (bv.byteOffset || 0) + (acc.byteOffset || 0)
  return new TA(bin.buffer, bin.byteOffset + off, acc.count * comps)
}

// collect vertices (with a global offset per primitive) + triangle indices + bounds
const verts = []
const tris = []
let min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity]

for (const mesh of json.meshes || []) {
  for (const prim of mesh.primitives) {
    if (prim.attributes.POSITION == null) continue
    const base = verts.length
    const pos = readAccessor(prim.attributes.POSITION)
    const vcount = pos.length / 3
    for (let i = 0; i < vcount; i++) {
      const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2]
      verts.push([x, y, z])
      if (x < min[0]) min[0] = x; if (y < min[1]) min[1] = y; if (z < min[2]) min[2] = z
      if (x > max[0]) max[0] = x; if (y > max[1]) max[1] = y; if (z > max[2]) max[2] = z
    }
    if (prim.indices != null) {
      const idx = readAccessor(prim.indices)
      for (let t = 0; t < idx.length; t += 3) tris.push([base + idx[t], base + idx[t + 1], base + idx[t + 2]])
    } else {
      for (let t = 0; t < vcount; t += 3) tris.push([base + t, base + t + 1, base + t + 2])
    }
  }
}

const center = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2]
const size = Math.max(max[0] - min[0], max[1] - min[1], max[2] - min[2])
const scale = TARGET / (size / 2)
const norm = ([x, y, z]) => [
  +(((x - center[0]) * scale).toFixed(2)),
  +(((y - center[1]) * scale).toFixed(2)),
  +(((z - center[2]) * scale).toFixed(2)),
]
const normed = verts.map(norm)

// ---- shell (downsampled vertices) ----
let shell = normed
if (shell.length > SHELL_MAX) {
  const step = shell.length / SHELL_MAX
  const out = []
  for (let i = 0; i < SHELL_MAX; i++) out.push(shell[Math.floor(i * step)])
  shell = out
}
fs.writeFileSync(OUT_SHELL, JSON.stringify(shell))

// ---- wireframe (unique triangle edges) ----
const edgeSet = new Set()
const edges = []
for (const [a, b, c] of tris) {
  for (const [p, q] of [[a, b], [b, c], [c, a]]) {
    const lo = Math.min(p, q), hi = Math.max(p, q)
    const key = lo * 1e7 + hi
    if (edgeSet.has(key)) continue
    edgeSet.add(key)
    edges.push([p, q])
  }
}
let picked = edges
if (edges.length > EDGE_MAX) {
  const step = edges.length / EDGE_MAX
  picked = []
  for (let i = 0; i < EDGE_MAX; i++) picked.push(edges[Math.floor(i * step)])
}
const seg = new Array(picked.length * 6)
for (let e = 0; e < picked.length; e++) {
  const A = normed[picked[e][0]], B = normed[picked[e][1]]
  seg[e * 6] = A[0]; seg[e * 6 + 1] = A[1]; seg[e * 6 + 2] = A[2]
  seg[e * 6 + 3] = B[0]; seg[e * 6 + 4] = B[1]; seg[e * 6 + 5] = B[2]
}
fs.writeFileSync(OUT_WIRE, JSON.stringify(seg))

console.error(`verts: ${verts.length}, tris: ${tris.length}, unique edges: ${edges.length}, shipped edges: ${picked.length}`)
console.error(`shell -> ${OUT_SHELL} (${(fs.statSync(OUT_SHELL).size / 1024).toFixed(0)} KB, ${shell.length} verts)`)
console.error(`wire  -> ${OUT_WIRE} (${(fs.statSync(OUT_WIRE).size / 1024).toFixed(0)} KB, ${picked.length} edges)`)
console.error(`normalised half-extents: x=${((max[0] - min[0]) / 2 * scale).toFixed(1)} y=${((max[1] - min[1]) / 2 * scale).toFixed(1)} z=${((max[2] - min[2]) / 2 * scale).toFixed(1)}`)
