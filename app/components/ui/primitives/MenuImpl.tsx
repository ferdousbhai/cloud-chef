import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { buttonClassNames } from './Button';
import { MenuImplContext, type MenuProps } from './Menu';

const radixMenuPrimitives = {
  Item: DropdownMenu.Item,
  Separator: DropdownMenu.Separator,
};

export function MenuImpl({ children, buttonProps, align = 'end' }: MenuProps) {
  return (
    <DropdownMenu.Root defaultOpen>
      <DropdownMenu.Trigger asChild>
        <button
          type="button"
          aria-label={buttonProps.title}
          title={buttonProps.title}
          className={buttonClassNames({
            className: buttonProps.className,
            variant: buttonProps.variant,
            size: buttonProps.size,
            inline: buttonProps.inline,
          })}
        >
          {buttonProps.icon}
          {buttonProps.children}
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align={align}
          sideOffset={8}
          collisionPadding={8}
          aria-label={buttonProps.title}
          className="z-50 max-h-(--radix-dropdown-menu-content-available-height) min-w-52 max-w-[calc(100vw-1rem)] overflow-y-auto rounded-lg border border-bolt-elements-borderColor bg-bolt-elements-background-depth-1 p-1.5 text-content-primary shadow-panel outline-hidden backdrop-blur-xl"
        >
          <MenuImplContext.Provider value={radixMenuPrimitives}>{children}</MenuImplContext.Provider>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
