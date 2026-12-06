import { useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { layoutTree } from '../../lib/tree/layout';
import { clientDeltaToUnits } from '../../lib/tree/viewport';
import type { PersonCard, TreeWindow } from '../../lib/tree/types';
import DetailsPanel from './DetailsPanel';
import PersonNode, { CARD_H, CARD_W } from './PersonNode';

const STEP_X = 160;
const STEP_Y = 130;
const MARGIN = 40;
const MIN_ZOOM = 0.3;
const MAX_ZOOM = 3;
const DRAG_THRESHOLD = 6;

interface CanvasProps {
  win: TreeWindow;
  centerId: string;
  dir: 'ltr' | 'rtl';
  /** Lecture seule : ni navigation, ni détails, ni identification au toucher. */
  readOnly?: boolean;
}

export default function TreeCanvas({ win, centerId, dir, readOnly = false }: CanvasProps) {
  const navigate = useNavigate();
  const layout = useMemo(() => layoutTree(win, centerId, dir), [win, centerId, dir]);
  const byId = useMemo(() => new Map(win.persons.map((p) => [p.id, p])), [win]);
  const pos = useMemo(() => new Map(layout.nodes.map((n) => [n.id, { x: n.x * STEP_X, y: n.y * STEP_Y }])), [layout]);
  const [details, setDetails] = useState<PersonCard | null>(null);
  const [view, setView] = useState({ x: 0, y: 0, k: 1 });

  const xs = [...pos.values()].map((p) => p.x);
  const ys = [...pos.values()].map((p) => p.y);
  const minX = Math.min(0, ...xs) - CARD_W / 2 - MARGIN;
  const maxX = Math.max(0, ...xs) + CARD_W / 2 + MARGIN;
  const minY = Math.min(0, ...ys) - CARD_H / 2 - MARGIN;
  const maxY = Math.max(0, ...ys) + CARD_H / 2 + MARGIN;

  // Déplacement (1 doigt) et pincement (2 doigts) par évènements pointeur.
  const svgRef = useRef<SVGSVGElement>(null);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const moved = useRef(0);
  const pinch = useRef(0);
  const onPointerDown = (e: React.PointerEvent) => {
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size === 1) moved.current = 0;
    pinch.current = 0;
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const prev = pointers.current.get(e.pointerId);
    if (!prev) return;
    const cur = { x: e.clientX, y: e.clientY };
    pointers.current.set(e.pointerId, cur);
    if (pointers.current.size === 1) {
      moved.current += Math.abs(cur.x - prev.x) + Math.abs(cur.y - prev.y);
      if (moved.current > DRAG_THRESHOLD) {
        const el = svgRef.current;
        const d = clientDeltaToUnits(
          cur.x - prev.x,
          cur.y - prev.y,
          maxX - minX,
          maxY - minY,
          el?.clientWidth ?? 0,
          el?.clientHeight ?? 0,
        );
        setView((v) => ({ ...v, x: v.x + d.dx, y: v.y + d.dy }));
      }
    } else if (pointers.current.size === 2) {
      moved.current = DRAG_THRESHOLD + 1;
      const [a, b] = [...pointers.current.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      if (pinch.current > 0 && d > 0) {
        const ratio = d / pinch.current;
        setView((v) => ({ ...v, k: Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, v.k * ratio)) }));
      }
      pinch.current = d;
    }
  };
  const onPointerUp = (e: React.PointerEvent) => {
    pointers.current.delete(e.pointerId);
    pinch.current = 0;
  };

  return (
    <div className="tree-canvas">
      <svg
        ref={svgRef}
        className="tree-svg"
        viewBox={`${minX} ${minY} ${maxX - minX} ${maxY - minY}`}
        preserveAspectRatio="xMidYMid meet"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onWheel={(e) => {
          const f = e.deltaY < 0 ? 1.1 : 1 / 1.1;
          setView((v) => ({ ...v, k: Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, v.k * f)) }));
        }}
      >
        <g transform={`translate(${view.x} ${view.y}) scale(${view.k})`}>
          {layout.edges.map((e) => {
            const a = pos.get(e.from)!;
            const b = pos.get(e.to)!;
            const spouse = e.kind === 'spouse_of';
            // Parent -> enfant : du bas de la carte du parent au haut de celle de l'enfant.
            const [x1, y1, x2, y2] = spouse
              ? [a.x, a.y, b.x, b.y]
              : [a.x, a.y + CARD_H / 2, b.x, b.y - CARD_H / 2];
            return (
              <line
                key={`${e.kind}-${e.from}-${e.to}`}
                data-kind={e.kind}
                data-status={e.status}
                x1={x1}
                y1={y1}
                x2={x2}
                y2={y2}
                className={e.status === 'disputed' ? 'tree-edge tree-edge-disputed' : 'tree-edge'}
                stroke={e.status === 'disputed' ? '#c0392b' : '#555'}
                strokeWidth={2}
                strokeDasharray={e.status === 'confirmed' ? undefined : '6 4'}
              />
            );
          })}
          {layout.nodes.map((n) => {
            const person = byId.get(n.id)!;
            return (
              <PersonNode
                key={n.id}
                person={person}
                isCenter={n.id === centerId}
                cx={pos.get(n.id)!.x}
                cy={pos.get(n.id)!.y}
                wasDragged={() => moved.current > DRAG_THRESHOLD}
                readOnly={readOnly}
                onSelect={(id) => navigate(`/tree/${id}`)}
                onDetails={setDetails}
                onIdentify={(id) => navigate(`/declare?identify=${encodeURIComponent(id)}`)}
              />
            );
          })}
        </g>
      </svg>
      {details && <DetailsPanel person={details} onClose={() => setDetails(null)} />}
    </div>
  );
}
