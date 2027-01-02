import { useEffect, useState } from 'react';

/** Decorative-only Figma Glass & Motion background. No polling, API or interaction. */
export function AdminAmbientBackdrop(): JSX.Element {
  const [hidden, setHidden] = useState(() => document.hidden);
  useEffect(() => {
    const onVisibility = () => setHidden(document.hidden);
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, []);
  return <div className="ez-ambient" aria-hidden="true" data-paused={hidden ? 'true' : 'false'}>
    <div className="ez-ambient-wallpaper" />
    <div className="ez-ambient-veil" />
    <div className="ez-ambient-glow ez-ambient-glow-a" />
    <div className="ez-ambient-glow ez-ambient-glow-b" />
    <div className="ez-ambient-glow ez-ambient-glow-c" />
  </div>;
}
