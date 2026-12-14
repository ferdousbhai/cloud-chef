import { classNames } from '~/utils/classNames';

function hueFor(name: string): number {
  let hash = 0;
  for (let index = 0; index < name.length; index += 1) {
    hash = (hash * 31 + name.charCodeAt(index)) >>> 0;
  }
  return hash % 360;
}

/** Round avatar: user photo or first letter on a calm deterministic surface tint. */
export function Avatar({
  name,
  image,
  size = 32,
  className,
}: {
  name: string;
  image: string | null;
  size?: number;
  className?: string;
}) {
  const fontSize = Math.max(11, Math.round(size * 0.42));
  if (image) {
    return (
      <img
        src={image}
        alt=""
        width={size}
        height={size}
        loading="lazy"
        decoding="async"
        referrerPolicy="no-referrer"
        className={classNames('showcase-avatar shrink-0 rounded-full object-cover', className)}
        style={{ width: size, height: size, fontSize }}
      />
    );
  }
  const hue = hueFor(name);
  return (
    <span
      aria-hidden
      className={classNames(
        'showcase-avatar inline-flex shrink-0 items-center justify-center rounded-full font-medium text-content-primary uppercase',
        className,
      )}
      style={{
        width: size,
        height: size,
        fontSize,
        background: `color-mix(in oklch, hsl(${hue} 55% 48%) 16%, var(--cc-background-tertiary))`,
      }}
    >
      {Array.from(name.trim())[0] ?? '?'}
    </span>
  );
}
