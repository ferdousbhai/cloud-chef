import { createContext, lazy, Suspense, useContext, useState, type ComponentType, type ReactNode } from 'react';
import { buttonClassNames, type ButtonVisualProps } from './Button';

export type MenuProps = {
  children: ReactNode;
  /** The trigger's look; its title also names it and the menu it opens. */
  buttonProps: Pick<ButtonVisualProps, 'children' | 'className' | 'icon' | 'inline' | 'size' | 'variant'> & {
    title: string;
  };
  /** Which edge of the trigger the menu lines up with: its end by default, its start for one at the left. */
  align?: 'start' | 'end';
};

type MenuPrimitives = {
  Item: ComponentType<{ className?: string; onSelect?: () => void; children?: ReactNode }>;
  Separator: ComponentType<{ className?: string }>;
};

export const MenuImplContext = createContext<MenuPrimitives | null>(null);

const loadMenuImpl = () => import('./MenuImpl').then((module) => ({ default: module.MenuImpl }));
const LazyMenuImpl = lazy(loadMenuImpl);
const preloadMenuImpl = () => {
  void loadMenuImpl();
};

export function Menu({ children, buttonProps, align = 'end' }: MenuProps) {
  const [engaged, setEngaged] = useState(false);

  const trigger = (
    <button
      type="button"
      aria-haspopup="menu"
      aria-expanded={false}
      aria-label={buttonProps.title}
      title={buttonProps.title}
      className={buttonClassNames({
        className: buttonProps.className,
        variant: buttonProps.variant,
        size: buttonProps.size,
        inline: buttonProps.inline,
      })}
      onPointerEnter={preloadMenuImpl}
      onFocus={preloadMenuImpl}
      onPointerDown={(event) => {
        if (event.button === 0 && !event.ctrlKey) {
          event.preventDefault();
          setEngaged(true);
        }
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ' || event.key === 'ArrowDown') {
          event.preventDefault();
          setEngaged(true);
        }
      }}
      onClick={() => setEngaged(true)}
    >
      {buttonProps.icon}
      {buttonProps.children}
    </button>
  );

  if (!engaged) {
    return trigger;
  }

  return (
    <Suspense fallback={trigger}>
      <LazyMenuImpl buttonProps={buttonProps} align={align}>
        {children}
      </LazyMenuImpl>
    </Suspense>
  );
}

export function MenuItem({
  children,
  action,
  danger = false,
}: {
  children: ReactNode;
  action?: () => void;
  /** A destructive item, in the error color. */
  danger?: boolean;
}) {
  const primitives = useContext(MenuImplContext);
  if (!primitives) {
    return null;
  }
  const Item = primitives.Item;
  return (
    <Item
      className={`flex min-h-10 w-full items-center gap-2.5 rounded-lg border-0 bg-transparent px-3 py-2 text-left text-sm font-medium outline-hidden transition-colors hover:bg-bolt-elements-background-depth-2 focus-visible:bg-bolt-elements-background-depth-2 ${danger ? 'text-content-error' : 'text-content-primary'}`}
      onSelect={action}
    >
      {children}
    </Item>
  );
}

export function MenuSeparator() {
  const primitives = useContext(MenuImplContext);
  if (!primitives) {
    return null;
  }
  const Separator = primitives.Separator;
  return <Separator className="my-1 h-px bg-bolt-elements-borderColor" />;
}
