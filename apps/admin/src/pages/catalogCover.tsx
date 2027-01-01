import { useState } from 'react';
import clsx from 'clsx';
import { GamepadIcon } from '@/icons';

/**
 * A game's cover as the catalogue shows it: the picture plain (no art scrims, unlike `GameArt`, which is made for text
 * on top), on the art surface; with no link, or a link that does not load, the blueprint grid and a gamepad.
 */
export function Cover({ src, className }: { src: string | null | undefined; className?: string }): JSX.Element {
  const [failed, setFailed] = useState<string | null>(null);
  const shown = src && failed !== src ? src : null;
  return (
    <span
      aria-hidden="true"
      className={clsx('relative block shrink-0 overflow-hidden border border-line bg-art', className)}
    >
      {shown ? (
        <img
          key={shown}
          src={shown}
          alt=""
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setFailed(shown)}
          className="h-full w-full object-cover"
        />
      ) : (
        <span className="absolute inset-0 flex items-center justify-center text-muted/70">
          <span className="hud-grid absolute inset-0" />
          <GamepadIcon size={16} className="relative" />
        </span>
      )}
    </span>
  );
}
