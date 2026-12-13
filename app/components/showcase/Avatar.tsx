import { classNames } from '~/utils/classNames';

const AVATAR_GRADIENTS = [
  'from-orange-500 to-rose-500',
  'from-indigo-500 to-violet-500',
  'from-emerald-500 to-teal-500',
  'from-sky-500 to-blue-600',
  'from-fuchsia-500 to-pink-500',
  'from-amber-500 to-orange-600',
] as const;

function gradientFor(name: string): string {
  let hash = 0;
  for (let index = 0; index < name.length; index += 1) {
    hash = (hash * 31 + name.charCodeAt(index)) >>> 0;
  }
  return AVATAR_GRADIENTS[hash % AVATAR_GRADIENTS.length] ?? AVATAR_GRADIENTS[0];
}

/** A person's picture, round, or their first letter on a vibrant studio gradient when they have none. */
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
  const style = { width: size, height: size, fontSize: Math.max(11, Math.round(size * 0.42)) };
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
        style={style}
      />
    );
  }
  return (
    <span
      aria-hidden
      className={classNames(
        'inline-flex shrink-0 items-center justify-center rounded-full bg-linear-to-br font-semibold text-white uppercase shadow-xs',
        gradientFor(name),
        className,
      )}
      style={style}
    >
      {Array.from(name.trim())[0] ?? '?'}
    </span>
  );
}
