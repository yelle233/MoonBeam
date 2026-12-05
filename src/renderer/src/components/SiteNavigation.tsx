import { useEffect, useState } from "react";
import type { SiteNavNode, SiteNeighbors } from "../../../shared/types";

type TreeProps = {
  siteId: string;
  parent: string | null;
  current: string;
  onOpen: (id: string) => void;
};
function Branch(props: TreeProps & { node: SiteNavNode }) {
  const [expanded, setExpanded] = useState(false);
  const { node, current, onOpen } = props;
  return (
    <li>
      {node.children && (
        <button
          type="button"
          aria-expanded={expanded}
          aria-label={`${expanded ? "折叠" : "展开"}${node.title}`}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? "▾" : "▸"}
        </button>
      )}
      <button
        type="button"
        aria-current={current === node.id ? "page" : undefined}
        disabled={!node.ready}
        onClick={() => onOpen(node.id)}
      >
        {node.title}
        {!node.ready && "（待导入）"}
      </button>
      {expanded && <Tree {...props} parent={node.path} />}
    </li>
  );
}
function Tree(props: TreeProps) {
  const [nodes, setNodes] = useState<SiteNavNode[]>([]);
  const [error, setError] = useState(false);
  useEffect(() => {
    let active = true;
    void window.api.listSiteNavChildren(props.siteId, props.parent).then(
      (rows) => {
        if (active) setNodes(rows);
      },
      () => {
        if (active) setError(true);
      },
    );
    return () => {
      active = false;
    };
  }, [props.siteId, props.parent]);
  return error ? (
    <p role="status">无法读取站点目录</p>
  ) : (
    <ul>
      {nodes.map((node) => (
        <Branch {...props} node={node} key={node.id} />
      ))}
    </ul>
  );
}
function Neighbors({ current, onOpen }: Pick<TreeProps, "current" | "onOpen">) {
  const [links, setLinks] = useState<SiteNeighbors | null>(null);
  useEffect(() => {
    let active = true;
    void window.api.getSiteNeighbors(current).then(
      (value) => {
        if (active) setLinks(value);
      },
      () => {},
    );
    return () => {
      active = false;
    };
  }, [current]);
  return (
    <div className="site-neighbors">
      {(["previous", "next"] as const).map((key) => {
        const link = links?.[key];
        return (
          <button
            key={key}
            type="button"
            disabled={!link}
            title={link?.title}
            onClick={() => link && onOpen(link.id)}
          >
            {key === "previous" ? "上一页" : "下一页"}
          </button>
        );
      })}
    </div>
  );
}
export function SiteNavigation(
  props: Omit<TreeProps, "parent"> & { title: string },
) {
  return (
    <nav aria-label="站点目录" className="site-navigation">
      <div className="drawer-tabs reader-documents-title">{props.title}</div>
      <div className="drawer-content">
        <Neighbors key={props.current} {...props} />
        <Tree {...props} parent={null} />
      </div>
    </nav>
  );
}
