import { useEffect, useRef, useState } from 'react';
import { faviconSrc } from '@/lib/bookmarks';
import { detectIconTone, getCachedIconTone, type IconTone } from '@/lib/iconTone';
import { cn } from '@/lib/cn';

export function Favicon({
  url,
  fallbackText,
  className,
}: {
  url: string;
  fallbackText: string;
  className?: string;
}) {
  const src = faviconSrc(url);
  const imgRef = useRef<HTMLImageElement>(null);
  const [failed, setFailed] = useState(false);
  const [tone, setTone] = useState<IconTone>(() => getCachedIconTone(src) || 'normal');
  const ch = (fallbackText || '?').trim().slice(0, 1).toUpperCase() || '?';

  useEffect(() => {
    setFailed(false);
    const cached = getCachedIconTone(src);
    if (cached) {
      setTone(cached);
      return;
    }

    // 浏览器内存缓存命中时，img.complete 可能在挂载时已为 true，补做一次采样
    const el = imgRef.current;
    if (el && el.complete && el.naturalWidth > 0) {
      setTone(detectIconTone(el, src));
    } else {
      setTone('normal');
    }
  }, [src]);

  if (!src || failed) {
    return (
      <span
        aria-hidden="true"
        className={cn(
          'shrink-0 inline-flex items-center justify-center rounded-none bg-hover text-ink3 font-mono font-semibold select-none',
          className,
        )}
      >
        {ch}
      </span>
    );
  }

  // 把 padding 放到外层容器，避免对 dark-mono 反色时把图标底框一并反白
  return (
    <span
      className={cn(
        'shrink-0 inline-flex items-center justify-center rounded-none bg-[var(--ico-bg)] select-none overflow-hidden',
        tone === 'dark-color' && 'dark:bg-[var(--ico-bg-light)]',
        className,
      )}
    >
      <img
        ref={imgRef}
        src={src}
        alt=""
        draggable={false}
        loading="lazy"
        decoding="async"
        onError={() => setFailed(true)}
        onLoad={(e) => setTone(detectIconTone(e.currentTarget, src))}
        className={cn(
          'w-full h-full object-contain',
          tone === 'dark-mono' && 'dark:invert dark:brightness-95',
        )}
      />
    </span>
  );
}
