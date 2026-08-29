import { useRef, useMemo, useState, useEffect } from 'react'
import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { OrbitControls, Text } from '@react-three/drei'
import { EffectComposer, Bloom } from '@react-three/postprocessing'
import * as THREE from 'three'

/*
 * BrainView: the palace as a glowing neural mass constrained to a human-brain
 * silhouette (the "brain outline", analogous to the palace outline).
 *   wing   -> region of the brain volume
 *   room   -> local neuron cluster
 *   drawer -> neuron (glowing node)
 *   proximity -> synaptic fibres (persistent glowing filament web, kNN)
 *   click  -> the memory + its semantic connections light up
 *
 * Aesthetic: PHOTON-style luminous fibres, additive bloom, electric-blue.
 * Performance: geometry is built ONCE (static). No per-frame rebuild of the
 * whole field — only the small set of highlighted nodes animates.
 */

const NODE = new THREE.Color('#4dc9f6')
const NODE_HOT = new THREE.Color('#bff2ff')
const ACTIVE = new THREE.Color('#5dffb0')
const FIBRE = '#2f7fb0'
const FIBRE_HOT = '#7fe3ff'
const SPARK = '#dffaff'

function h1(s) {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) }
  // avalanche mix (xmur3-style) so tiny suffix changes fully decorrelate
  h ^= h >>> 16; h = Math.imul(h, 2246822507)
  h ^= h >>> 13; h = Math.imul(h, 3266489909)
  h ^= h >>> 16
  return (h >>> 0) / 4294967295
}
function h3(s) { return [h1(s + ':x'), h1(s + ':y'), h1(s + ':z')] }

/* Brain geometry baked from the GLB (coords only, no proprietary mesh):
 *   brain-shell.json : mesh vertices, used to SEED interior neuron positions
 *   brain-wire.json  : deduplicated triangle edges (flat segment coords),
 *                      rendered as the faint wireframe OUTLINE of the brain. */
let BRAIN_SHELL = null
async function loadBrainShell() {
  if (BRAIN_SHELL) return BRAIN_SHELL
  const res = await fetch('/brain-shell.json')
  BRAIN_SHELL = await res.json()
  return BRAIN_SHELL
}
let BRAIN_WIRE = null
async function loadBrainWire() {
  if (BRAIN_WIRE) return BRAIN_WIRE
  const res = await fetch('/brain-wire.json')
  BRAIN_WIRE = await res.json()
  return BRAIN_WIRE
}

function distSq(a, b) {
  const dx = a[0] - b[0], dy = a[1] - b[1], dz = a[2] - b[2]
  return dx * dx + dy * dy + dz * dz
}

/* Place each memory INSIDE the brain volume: take a shell vertex and pull it
 * inward toward the centre by a random factor, so neurons fill the interior
 * (not the surface). Wings get contiguous shell regions so they group. */
function useBrainLayout(structure, drawers, shell) {
  return useMemo(() => {
    const wingNames = Object.keys(structure)
    const grouped = {}
    for (const d of drawers) (grouped[`${d.wing}/${d.room}`] ||= []).push(d)

    if (!shell || shell.length === 0) {
      return { nodes: [], edges: [], idIndex: {}, wingAnchor: {}, wingNames, ready: false }
    }

    // centroid of the shell (pull-toward point)
    let cx = 0, cy = 0, cz = 0
    for (const p of shell) { cx += p[0]; cy += p[1]; cz += p[2] }
    const C = [cx / shell.length, cy / shell.length, cz / shell.length]

    // order shell spatially so contiguous slices are coherent regions
    const ordered = shell.slice().sort((p, q) => {
      const hp = p[0] < C[0] ? 0 : 1, hq = q[0] < C[0] ? 0 : 1
      if (hp !== hq) return hp - hq
      if (Math.abs(p[2] - q[2]) > 2) return q[2] - p[2]
      return q[1] - p[1]
    })

    const nodes = []
    const idIndex = {}
    const wingAnchor = {}

    // Volumetric layout: give each wing an ANCHOR point spread through the
    // brain interior, then scatter that wing's neurons as a rounded 3D cloud
    // around its anchor (hashed gaussian-ish). Rooms nudge sub-clusters. This
    // groups wings without the directional streak a shell-slice walk produces.
    // Anchors are placed on a golden-spiral over a shrunken interior sphere so
    // wings are well separated inside the volume.
    // brain interior half-extents (shrink shell bounds a touch)
    let exX = 0, exY = 0, exZ = 0
    for (const p of shell) { exX = Math.max(exX, Math.abs(p[0] - C[0])); exY = Math.max(exY, Math.abs(p[1] - C[1])); exZ = Math.max(exZ, Math.abs(p[2] - C[2])) }
    const IN = 0.52 // spread wing anchors through the volume (not all central)
    const nW = wingNames.length
    const wingAnchorPt = {}
    wingNames.forEach((wing, wi) => {
      // golden-spiral point on unit sphere -> scaled to interior ellipsoid
      const gy = 1 - (wi / Math.max(1, nW - 1)) * 2 // 1..-1
      const r = Math.sqrt(Math.max(0, 1 - gy * gy))
      const phi = wi * 2.399963229728653 // golden angle
      const ux = Math.cos(phi) * r, uz = Math.sin(phi) * r, uy = gy
      wingAnchorPt[wing] = [
        C[0] + ux * exX * IN,
        C[1] + uy * exY * IN,
        C[2] + uz * exZ * IN,
      ]
    })

    // clamp handled inline per-neuron below

    wingNames.forEach(wing => {
      const rooms = Object.keys(structure[wing] || {})
      const A = wingAnchorPt[wing]
      let wx = 0, wy = 0, wz = 0, wn = 0
      rooms.forEach(room => {
        const rd = grouped[`${wing}/${room}`] || []
        rd.forEach(d => {
          // Hashed point uniformly inside a unit sphere (direction from 2
          // hashes, radius = cbrt(u) for uniform volume) -> no linear beams.
          const u1 = h1(d.id + ':u1'), u2 = h1(d.id + ':u2'), u3 = h1(d.id + ':u3')
          const theta = u1 * Math.PI * 2
          const cosp = u2 * 2 - 1
          const sinp = Math.sqrt(Math.max(0, 1 - cosp * cosp))
          const rad = Math.sqrt(u3) // fill the cloud volume (less centre-piling)
          const dir = [Math.cos(theta) * sinp, cosp, Math.sin(theta) * sinp]
          const CLOUD = 0.42 // local cloud radius in ellipsoid-normalised units
          // wing anchor (grouping) + spread inside the whole volume
          const ax = (A[0] - C[0]) / (exX || 1)
          const ay = (A[1] - C[1]) / (exY || 1)
          const az = (A[2] - C[2]) / (exZ || 1)
          let nx = ax + dir[0] * rad * CLOUD
          let ny = ay + dir[1] * rad * CLOUD
          let nz = az + dir[2] * rad * CLOUD
          // if outside the interior, scale the whole vector down uniformly
          // (pull toward centre) instead of projecting onto the surface — that
          // keeps neurons volumetric rather than forming a shell ring.
          const dd = Math.sqrt(nx * nx + ny * ny + nz * nz)
          if (dd > 0.85) { const k = 0.85 / dd; nx *= k; ny *= k; nz *= k }
          const pos = [
            C[0] + nx * exX,
            C[1] + ny * exY,
            C[2] + nz * exZ,
          ]
          idIndex[d.id] = nodes.length
          nodes.push({ id: d.id, drawer: d, pos, wing, room })
          wx += pos[0]; wy += pos[1]; wz += pos[2]; wn++
        })
      })
      wingAnchor[wing] = wn ? [wx / wn, wy / wn, wz / wn] : A
    })

    // Links: connect each neuron to K nearest neighbours (grid-bucketed)
    const K = 3, cell = 6
    const buckets = new Map()
    const bkey = (x, y, z) => `${Math.floor(x / cell)},${Math.floor(y / cell)},${Math.floor(z / cell)}`
    nodes.forEach((n, i) => { const k = bkey(...n.pos); let a = buckets.get(k); if (!a) { a = []; buckets.set(k, a) } a.push(i) })
    const edgeSet = new Set(), edges = [], MAX_EDGES = 4000
    for (let i = 0; i < nodes.length && edges.length < MAX_EDGES; i++) {
      const [x, y, z] = nodes[i].pos
      const gx = Math.floor(x / cell), gy = Math.floor(y / cell), gz = Math.floor(z / cell)
      const cand = []
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
        const b = buckets.get(`${gx + dx},${gy + dy},${gz + dz}`)
        if (b) for (const j of b) if (j !== i) cand.push(j)
      }
      cand.sort((p, q) => distSq(nodes[i].pos, nodes[p].pos) - distSq(nodes[i].pos, nodes[q].pos))
      let added = 0
      for (const j of cand) {
        if (added >= K) break
        const a = Math.min(i, j), b = Math.max(i, j), ek = a * 100000 + b
        if (edgeSet.has(ek)) continue
        edgeSet.add(ek); edges.push([i, j]); added++
        if (edges.length >= MAX_EDGES) break
      }
    }

    return { nodes, edges, idIndex, wingAnchor, wingNames, shellCentroid: C, ready: true }
  }, [structure, drawers, shell])
}

/* The faint outer wireframe — brain triangle edges (the outline).
 * Flat segment array [ax,ay,az, bx,by,bz, ...] straight into a LineSegments. */
function BrainWire({ wire }) {
  const geom = useMemo(() => {
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(wire), 3))
    return g
  }, [wire])
  return (
    <lineSegments geometry={geom}>
      <lineBasicMaterial color="#2f6f9a" transparent opacity={0.16} blending={THREE.AdditiveBlending} depthWrite={false} toneMapped={false} />
    </lineSegments>
  )
}

/* Static fibre web — one LineSegments, additive, no per-frame work */
function FibreWeb({ nodes, edges }) {
  const geom = useMemo(() => {
    const g = new THREE.BufferGeometry()
    const p = new Float32Array(edges.length * 6)
    for (let e = 0; e < edges.length; e++) {
      const a = nodes[edges[e][0]].pos, b = nodes[edges[e][1]].pos
      p.set([a[0], a[1], a[2], b[0], b[1], b[2]], e * 6)
    }
    g.setAttribute('position', new THREE.BufferAttribute(p, 3))
    return g
  }, [nodes, edges])
  return (
    <lineSegments geometry={geom}>
      <lineBasicMaterial color={FIBRE} transparent opacity={0.22} blending={THREE.AdditiveBlending} depthWrite={false} toneMapped={false} />
    </lineSegments>
  )
}

/* Static neuron field: instance matrix + colours set ONCE. No useFrame.
 * Highlight (hover/active) handled by a tiny separate overlay mesh so we never
 * touch 2000 instances per frame. */
function NeuronField({ nodes, onPick, setHover }) {
  const ref = useRef()
  useEffect(() => {
    if (!ref.current) return
    const dummy = new THREE.Object3D()
    const colors = new Float32Array(nodes.length * 3)
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i]
      dummy.position.set(n.pos[0], n.pos[1], n.pos[2])
      dummy.scale.setScalar(0.16)
      dummy.updateMatrix()
      ref.current.setMatrixAt(i, dummy.matrix)
      NODE.toArray(colors, i * 3)
    }
    ref.current.instanceMatrix.needsUpdate = true
    ref.current.geometry.setAttribute('color', new THREE.InstancedBufferAttribute(colors, 3))
  }, [nodes])

  return (
    <instancedMesh
      ref={ref}
      args={[undefined, undefined, nodes.length]}
      frustumCulled={false}
      onPointerMove={e => { e.stopPropagation(); setHover(nodes[e.instanceId] || null) }}
      onPointerOut={() => setHover(null)}
      onClick={e => { e.stopPropagation(); const n = nodes[e.instanceId]; if (n) onPick(n.drawer) }}
    >
      <sphereGeometry args={[1, 6, 6]} />
      <meshBasicMaterial vertexColors toneMapped={false} transparent opacity={0.9} blending={THREE.AdditiveBlending} depthWrite={false} />
    </instancedMesh>
  )
}

/* Small pulsing highlight for the hovered + active node only (cheap) */
function Highlight({ node, color }) {
  const ref = useRef()
  useFrame(({ clock }) => {
    if (!ref.current) return
    const s = 0.35 + Math.sin(clock.elapsedTime * 5) * 0.08
    ref.current.scale.setScalar(s)
  })
  if (!node) return null
  return (
    <mesh ref={ref} position={node.pos}>
      <sphereGeometry args={[1, 12, 12]} />
      <meshBasicMaterial color={color} toneMapped={false} transparent opacity={0.9} blending={THREE.AdditiveBlending} depthWrite={false} />
    </mesh>
  )
}

/* A few travelling sparks on the highlighted synapses only (cheap) */
function Spark({ points, speed, delay = 0 }) {
  const ref = useRef()
  useFrame(({ clock }) => {
    if (!ref.current || points.length < 2) return
    const t = (clock.elapsedTime * speed + delay) % 1
    const f = t * (points.length - 1)
    const idx = Math.min(Math.floor(f), points.length - 2), frac = f - idx
    const a = points[idx], b = points[idx + 1]
    ref.current.position.set(a[0] + (b[0] - a[0]) * frac, a[1] + (b[1] - a[1]) * frac, a[2] + (b[2] - a[2]) * frac)
  })
  return <mesh ref={ref}><sphereGeometry args={[0.2, 6, 6]} /><meshBasicMaterial color={SPARK} toneMapped={false} /></mesh>
}

function curve(a, b, seg = 20) {
  const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2 + Math.hypot(a[0] - b[0], a[2] - b[2]) * 0.18, (a[2] + b[2]) / 2]
  const pts = []
  for (let i = 0; i <= seg; i++) {
    const t = i / seg, u = 1 - t
    pts.push([u * u * a[0] + 2 * u * t * mid[0] + t * t * b[0], u * u * a[1] + 2 * u * t * mid[1] + t * t * b[1], u * u * a[2] + 2 * u * t * mid[2] + t * t * b[2]])
  }
  return pts
}

function ActiveSynapses({ connections, idIndex, nodes }) {
  const arcs = useMemo(() => {
    if (!connections?.similar) return []
    const si = idIndex[connections.source?.id]
    if (si == null) return []
    const src = nodes[si].pos
    const out = []
    for (const s of connections.similar) {
      const ti = idIndex[s.id]; if (ti == null) continue
      out.push({ points: curve(src, nodes[ti].pos), strength: Math.max(0.4, 1 - s.distance * 0.6), tgt: nodes[ti].pos })
    }
    return out
  }, [connections, idIndex, nodes])
  if (!arcs.length) return null
  return (
    <group>
      {arcs.map((a, i) => {
        const geom = new THREE.BufferGeometry().setFromPoints(a.points.map(p => new THREE.Vector3(...p)))
        return (
          <group key={i}>
            <line geometry={geom}><lineBasicMaterial color={FIBRE_HOT} transparent opacity={a.strength} blending={THREE.AdditiveBlending} depthWrite={false} toneMapped={false} /></line>
            <Spark points={a.points} speed={0.6 + i * 0.1} delay={i * 0.2} />
            <mesh position={a.tgt}><sphereGeometry args={[0.22, 8, 8]} /><meshBasicMaterial color={NODE_HOT} toneMapped={false} /></mesh>
          </group>
        )
      })}
    </group>
  )
}

/* Under frameloop="demand" the canvas only repaints when a frame is requested.
 * This driver: (1) requests a repaint whenever interactive state changes so a
 * click/hover actually paints, and (2) keeps requesting frames while something
 * is animating (pulse + travelling sparks). Idle => no frames => quiet CPU. */
function FrameDriver({ active, deps }) {
  const invalidate = useThree(s => s.invalidate)
  // repaint on state change (click sets connections, hover sets node)
  useEffect(() => { invalidate() }, deps)
  // keep the loop alive while a highlight/synapse animation is active
  useFrame(() => { if (active) invalidate() })
  return null
}

function BrainScene({ structure, drawers, onDrawerClick, connections }) {
  const [shell, setShell] = useState(null)
  const [wire, setWire] = useState(null)
  useEffect(() => { loadBrainShell().then(setShell) }, [])
  useEffect(() => { loadBrainWire().then(setWire) }, [])
  const { nodes, edges, idIndex, wingAnchor, wingNames, ready } = useBrainLayout(structure, drawers, shell)
  const [hover, setHover] = useState(null)
  const activeNode = connections?.source?.id != null ? nodes[idIndex[connections.source.id]] : null

  if (!ready) return null

  return (
    <>
      <color attach="background" args={['#03070e']} />
      <fog attach="fog" args={['#03070e', 45, 130]} />

      <FrameDriver active={!!(hover || activeNode)} deps={[connections, hover]} />

      {wire && <BrainWire wire={wire} />}
      <FibreWeb nodes={nodes} edges={edges} />
      <NeuronField nodes={nodes} onPick={onDrawerClick} setHover={setHover} />
      <Highlight node={hover} color={NODE_HOT} />
      <Highlight node={activeNode} color={ACTIVE} />
      <ActiveSynapses connections={connections} idIndex={idIndex} nodes={nodes} />

      {wingNames.map(w => (
        <Text
          key={w}
          position={[wingAnchor[w][0], wingAnchor[w][1] + 2, wingAnchor[w][2]]}
          fontSize={1.1}
          color="#7fbfe0"
          anchorX="center"
          outlineWidth={0.04}
          outlineColor="#03070e"
        >
          {w.replace(/_/g, ' ').toUpperCase()}
        </Text>
      ))}

      <OrbitControls makeDefault enableDamping dampingFactor={0.08} minDistance={10} maxDistance={140} rotateSpeed={0.7} />

      <EffectComposer>
        <Bloom intensity={1.5} luminanceThreshold={0.12} luminanceSmoothing={0.9} radius={0.75} />
      </EffectComposer>
    </>
  )
}

export default function BrainView({ structure, drawers, onDrawerClick, connections }) {
  return (
    <Canvas
      camera={{ position: [0, 6, 60], fov: 55 }}
      gl={{ antialias: true, alpha: false, powerPreference: 'high-performance' }}
      frameloop="demand"
    >
      <BrainScene structure={structure} drawers={drawers} onDrawerClick={onDrawerClick} connections={connections} />
    </Canvas>
  )
}
