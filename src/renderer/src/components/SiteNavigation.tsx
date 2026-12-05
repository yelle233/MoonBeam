import { useEffect, useRef, useState } from 'react'
import { ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react'
import type { SiteNavNode, SiteNeighbors } from '../../../shared/types'
import '../styles/site-navigation.css'

type Open = (docId: string, fragment?: string) => void
type Props = { siteId: string; title: string; current: string; fragment: string; readyCount: number; onOpen: Open }
type BranchProps = {
  siteId: string; parent: number | null; readyCount: number; selected: number | null; expanded: Set<number>
  toggle: (key: number) => void; visit: (node: SiteNavNode) => void
}

function Branch(props: BranchProps) {
  const { siteId, parent, readyCount, selected, expanded, toggle, visit } = props
  const [nodes, setNodes] = useState<SiteNavNode[] | null>(null)
  const [error, setError] = useState(false)
  useEffect(() => {
    let active = true
    void window.api.listSiteNavChildren(siteId, parent).then(rows => {
      if (active) { setNodes(rows); setError(false) }
    }, () => { if (active) setError(true) })
    return () => { active = false }
  }, [siteId, parent, readyCount])
  if (error) return <p role="status">无法读取站点目录</p>
  return <ul className={parent === null ? 'site-tree' : 'site-tree-branch'}>
    {nodes?.map(node => {
      const open = expanded.has(node.key)
      const arrow = open ? <ChevronDown size={14} /> : <ChevronRight size={14} />
      return <li key={node.key}>
        <div className="site-tree-row" data-current={selected === node.key || undefined}>
          {node.docId === null ? <button className="site-tree-group" aria-expanded={open} onClick={() => toggle(node.key)}>
            <span className="site-tree-marker">{arrow}</span>{node.title}</button> : <>
            {node.children ? <button type="button" className="site-tree-marker" aria-expanded={open}
              aria-label={`${open ? '折叠' : '展开'} ${node.title}`} onClick={() => toggle(node.key)}>{arrow}</button>
              : <span className="site-tree-marker" aria-hidden="true" />}
            <button type="button" className="site-tree-label" disabled={!node.ready}
              aria-current={selected === node.key ? (node.fragment ? 'location' : 'page') : undefined}
              onClick={() => visit(node)}>{node.title}{!node.ready && '（待导入）'}</button>
          </>}
        </div>
        {open && node.children && <Branch {...props} parent={node.key} />}
      </li>
    })}
  </ul>
}

function Neighbors({ current, readyCount, onOpen }: Pick<Props, 'current' | 'readyCount' | 'onOpen'>) {
  const [links, setLinks] = useState<SiteNeighbors | null>(null)
  useEffect(() => {
    let active = true
    void window.api.getSiteNeighbors(current).then(value => { if (active) setLinks(value) }, () => { if (active) setLinks(null) })
    return () => { active = false }
  }, [current, readyCount])
  return <div className="site-neighbors">{(['previous', 'next'] as const).map(key => {
    const link = links?.[key]
    return <button key={key} disabled={!link} title={link?.title} onClick={() => link && onOpen(link.id)}>
      {key === 'previous' ? <><ChevronLeft size={14} />上一页</> : <>下一页<ChevronRight size={14} /></>}
    </button>
  })}</div>
}

export function SiteNavigation({ siteId, title, current, fragment, readyCount, onOpen }: Props) {
  const [expanded, setExpanded] = useState<Set<number>>(() => new Set())
  const [selected, setSelected] = useState<number | null>(null)
  const picked = useRef<SiteNavNode | null>(null)
  useEffect(() => {
    // A click on a visible alias already has all its ancestors expanded.
    if (picked.current?.docId === current && picked.current.fragment === fragment) {
      setSelected(picked.current.key)
      return
    }
    if (picked.current?.docId !== current) picked.current = null
    let active = true
    const previousPick = picked.current
    void window.api.listSiteNavTrail(siteId, current, fragment).then(trail => {
      if (!active || picked.current !== previousPick) return
      setSelected(trail.at(-1) ?? null)
      if (trail.length > 1) setExpanded(old => new Set([...old, ...trail.slice(0, -1)]))
    }, () => { if (active) setSelected(null) })
    return () => { active = false }
  }, [siteId, current, fragment])
  function toggle(key: number) {
    setExpanded(old => { const next = new Set(old); if (!next.delete(key)) next.add(key); return next })
  }
  function visit(node: SiteNavNode) {
    if (!node.docId) return
    picked.current = node
    setSelected(node.key)
    onOpen(node.docId, node.fragment)
  }
  return <nav aria-label="站点目录" className="site-navigation">
    <header><small>站点目录</small><strong>{title}</strong></header>
    <div className="site-tree-scroll"><Branch siteId={siteId} parent={null} readyCount={readyCount}
      selected={selected} expanded={expanded} toggle={toggle} visit={visit} /></div>
    <Neighbors key={current} current={current} readyCount={readyCount} onOpen={onOpen} />
  </nav>
}
