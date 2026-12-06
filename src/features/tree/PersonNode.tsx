import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Name from '../../components/Name';
import { supabase } from '../../lib/supabase';
import type { PersonCard } from '../../lib/tree/types';

export const CARD_W = 140;
export const CARD_H = 96;
const LONG_PRESS_MS = 500;
const LONG_PRESS_SLOP = 8;

function initials(p: PersonCard): string {
  const n = p.names[0];
  return n ? [n.given_name, n.family_name].filter(Boolean).map((s) => [...(s as string)][0]).join('').slice(0, 2) : '?';
}

function usePhotoUrl(path: string | null): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    setUrl(null);
    if (!path) return;
    let live = true;
    supabase.storage
      .from('photos')
      .createSignedUrl(path, 3600)
      .then(({ data }) => live && setUrl(data?.signedUrl ?? null))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [path]);
  return url;
}

interface Props {
  person: PersonCard;
  isCenter: boolean;
  /** Position du centre de la carte, en pixels. */
  cx: number;
  cy: number;
  /** Vrai si le geste en cours est un déplacement (le toucher ne doit pas recentrer). */
  wasDragged: () => boolean;
  readOnly?: boolean;
  onSelect: (id: string) => void;
  onDetails: (p: PersonCard) => void;
  onIdentify: (id: string) => void;
}

export default function PersonNode({ person, isCenter, cx, cy, wasDragged, readOnly = false, onSelect, onDetails, onIdentify }: Props) {
  const { t } = useTranslation();
  const photo = usePhotoUrl(person.photo_path);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const longPressed = useRef(false);
  const origin = useRef({ x: 0, y: 0 });
  const cancel = () => clearTimeout(timer.current);
  useEffect(() => cancel, []);

  return (
    <foreignObject x={cx - CARD_W / 2} y={cy - CARD_H / 2} width={CARD_W} height={CARD_H}>
      <div
        data-testid={`node-${person.id}`}
        className={`tree-node${person.is_placeholder ? ' tree-node-placeholder' : ''}${isCenter ? ' tree-node-center' : ''}`}
        role={readOnly ? undefined : 'button'}
        tabIndex={readOnly ? undefined : 0}
        onPointerDown={(e) => {
          if (readOnly) return;
          if ((e.target as HTMLElement).closest('button')) return;
          longPressed.current = false;
          origin.current = { x: e.clientX, y: e.clientY };
          timer.current = setTimeout(() => {
            longPressed.current = true;
            onDetails(person);
          }, LONG_PRESS_MS);
        }}
        onPointerMove={(e) => {
          if (Math.hypot(e.clientX - origin.current.x, e.clientY - origin.current.y) > LONG_PRESS_SLOP) cancel();
        }}
        onPointerUp={cancel}
        onPointerLeave={cancel}
        onPointerCancel={cancel}
        onClick={(e) => {
          if (readOnly) return;
          if ((e.target as HTMLElement).closest('button') || longPressed.current || wasDragged()) return;
          onSelect(person.id);
        }}
        onKeyDown={(e) => !readOnly && e.key === 'Enter' && onSelect(person.id)}
      >
        <div className="tree-node-head">
          {photo ? (
            <img className="tree-photo" src={photo} alt="" />
          ) : (
            <span className="tree-photo tree-initials" aria-hidden="true">
              {initials(person)}
            </span>
          )}
          <div className="tree-node-text">
            <Name person={person} />
            <small>
              {person.birth_year ?? ''}
              {person.is_deceased ? ` ✝` : ''}
            </small>
          </div>
        </div>
        {!readOnly && (
          <div className="tree-node-actions">
            {person.is_placeholder && (
              <button type="button" onClick={() => onIdentify(person.id)}>
                {t('tree.identify')}
              </button>
            )}
            <button type="button" onClick={() => onDetails(person)}>
              {t('tree.details')}
            </button>
          </div>
        )}
      </div>
    </foreignObject>
  );
}
