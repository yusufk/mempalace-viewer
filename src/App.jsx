import { useState, useEffect, useMemo, useCallback } from 'react'
import Sidebar from './components/Sidebar'
import PalaceView from './components/PalaceView'
import BrainView from './components/BrainView'
import DrawerPanel from './components/DrawerPanel'
import './App.css'

const API = 'http://127.0.0.1:3001/api'

export default function App() {
  const [structure, setStructure] = useState({})
  const [stats, setStats] = useState({ total: 0 })
  const [selected, setSelected] = useState(null)
  const [drawers, setDrawers] = useState([])
  const [activeDrawer, setActiveDrawer] = useState(null)
  const [searchQuery, setSearchQuery] = useState('')
  const [searchResults, setSearchResults] = useState(null)
  const [sidebarOpen, setSidebarOpen] = useState(true)
  const [hidden, setHidden] = useState(new Set())
  const [connections, setConnections] = useState(null) // { source, similar }
  const [showConnections, setShowConnections] = useState(true)
  const [tunnels, setTunnels] = useState([])
  const [showTunnels, setShowTunnels] = useState(true)
  const [viewMode, setViewMode] = useState('palace') // 'palace' | 'brain'

  useEffect(() => {
    fetch(`${API}/stats`).then(r => r.json()).then(setStats)
    fetch(`${API}/structure`).then(r => r.json()).then(setStructure)
    // Load every drawer's position data (no content); content is fetched on click.
    ;(async () => {
      const all = []
      for (let offset = 0; ; offset += 5000) {
        const page = await fetch(`${API}/drawers?content=0&limit=5000&offset=${offset}`).then(r => r.json())
        all.push(...page)
        if (page.length < 5000) break
      }
      setDrawers(all)
    })()
    fetch(`${API}/tunnels`).then(r => r.json()).then(setTunnels).catch(() => setTunnels([]))
  }, [])

  // Selection is now camera-only — drawers stay loaded via visibility toggles

  const handleSearch = async (q) => {
    setSearchQuery(q)
    if (!q.trim()) { setSearchResults(null); return }
    const res = await fetch(`${API}/search?q=${encodeURIComponent(q)}&limit=20`)
    setSearchResults(await res.json())
  }

  const handleDrawerClick = useCallback(async (drawer) => {
    setActiveDrawer(drawer)
    if (drawer.id && drawer.content === undefined) {
      fetch(`${API}/drawer?id=${encodeURIComponent(drawer.id)}`)
        .then(r => (r.ok ? r.json() : { content: 'This drawer no longer exists in the palace. Reload the page to refresh the view.' }))
        .catch(() => ({ content: 'Could not reach the viewer API on 127.0.0.1:3001.' }))
        .then(full => setActiveDrawer(cur => (cur && cur.id === drawer.id ? { ...drawer, ...full } : cur)))
    }
    // Navigate camera to the drawer's room
    setSelected({ wing: drawer.wing, room: drawer.room })
    if (showConnections && drawer.id) {
      const res = await fetch(`${API}/similar?id=${encodeURIComponent(drawer.id)}&limit=8`)
      setConnections(await res.json())
    }
  }, [showConnections])

  const toggleHidden = (key) => {
    setHidden(prev => {
      const next = new Set(prev)
      next.has(key) ? next.delete(key) : next.add(key)
      return next
    })
  }

  const isHidden = (wing, room) => {
    if (hidden.has(wing)) return true
    if (room && hidden.has(`${wing}/${room}`)) return true
    return false
  }

  const visibleStructure = useMemo(() => {
    const s = {}
    for (const [wing, rooms] of Object.entries(structure)) {
      if (hidden.has(wing)) continue
      const visRooms = {}
      for (const [room, count] of Object.entries(rooms)) {
        if (!hidden.has(`${wing}/${room}`)) visRooms[room] = count
      }
      if (Object.keys(visRooms).length > 0) s[wing] = visRooms
    }
    return s
  }, [structure, hidden])

  const visibleDrawers = useMemo(() => {
    const source = searchResults || drawers
    return source.filter(d => !isHidden(d.wing, d.room))
  }, [searchResults, drawers, hidden])

  return (
    <div className="app">
      <Sidebar
        open={sidebarOpen}
        onToggle={() => setSidebarOpen(!sidebarOpen)}
        structure={structure}
        stats={stats}
        selected={selected}
        onSelect={setSelected}
        onSearch={handleSearch}
        searchQuery={searchQuery}
        searchResults={searchResults}
        onDrawerClick={handleDrawerClick}
        hidden={hidden}
        onToggleHidden={toggleHidden}
        onShowAll={() => setHidden(new Set())}
        onHideAll={() => {
          const all = new Set()
          for (const wing of Object.keys(structure)) all.add(wing)
          setHidden(all)
        }}
        showConnections={showConnections}
        onToggleConnections={() => { setShowConnections(v => !v); if (showConnections) setConnections(null) }}
        showTunnels={showTunnels}
        onToggleTunnels={() => setShowTunnels(v => !v)}
        tunnelCount={tunnels.length}
      />
      <main className={`main ${sidebarOpen ? '' : 'expanded'}`}>
        <div className="view-toggle">
          <button
            className={viewMode === 'palace' ? 'active' : ''}
            onClick={() => setViewMode('palace')}
          >
            🏛 Palace
          </button>
          <button
            className={viewMode === 'brain' ? 'active' : ''}
            onClick={() => setViewMode('brain')}
          >
            🧠 Brain
          </button>
        </div>
        {viewMode === 'palace' ? (
          <PalaceView
            structure={visibleStructure}
            selected={selected}
            onSelect={setSelected}
            drawers={visibleDrawers}
            onDrawerClick={handleDrawerClick}
            connections={showConnections ? connections : null}
            tunnels={showTunnels ? tunnels : []}
          />
        ) : (
          <BrainView
            structure={visibleStructure}
            drawers={visibleDrawers}
            onDrawerClick={handleDrawerClick}
            connections={showConnections ? connections : null}
            tunnels={showTunnels ? tunnels : []}
          />
        )}
      </main>
      {activeDrawer && (
        <DrawerPanel drawer={activeDrawer} onClose={() => { setActiveDrawer(null) }} />
      )}
    </div>
  )
}
