/** The burner's coin, from GlobalBoost Burner: a machined bezel around a brushed-steel face, tinted by the key. */
import type { CSSProperties } from 'react';
import { initials } from '../../core/names';

const TICKS = Array.from({ length: 48 }, (_, i) => i);

export function Coin({ name, hue, size = 96 }: { name: string; hue: number; size?: number }) {
  const style = { width: size, height: size, ['--hue' as string]: String(hue) } as CSSProperties;
  return (
    <div className="coin" style={style} role="img" aria-label={name}>
      <svg viewBox="0 0 100 100" aria-hidden>
        {TICKS.map((i) => (
          <line key={i} x1="50" y1="1.5" x2="50" y2={i % 4 === 0 ? 5.5 : 4} stroke="var(--line-strong)" strokeWidth={i % 4 === 0 ? 1.2 : 0.7} transform={`rotate(${(i * 360) / 48} 50 50)`} />
        ))}
        <circle cx="50" cy="50" r="44" fill="none" stroke="var(--surface-3)" strokeWidth="4.5" />
      </svg>
      <div className="face" style={{ fontSize: size * 0.25 }}>
        {initials(name)}
      </div>
    </div>
  );
}
