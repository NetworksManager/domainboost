/** A domain name stamped into steel. See "the plate" in app.css. */
import type { CSSProperties } from 'react';

export type PlateLook = 'steel' | 'dark' | 'hot' | 'struck';

export function Plate({ name, look = 'steel' }: { name: string; look?: PlateLook }) {
  const dot = name.indexOf('.');
  const label = dot < 0 ? name : name.slice(0, dot);
  return (
    <div className="plate" data-look={look} data-long={name.length > 30 || undefined} style={{ ['--n' as string]: String(Math.max(name.length, 9)) } as CSSProperties}>
      <div className="metal">
        <b>
          {label}
          {dot >= 0 && <i>{name.slice(dot)}</i>}
        </b>
      </div>
    </div>
  );
}
