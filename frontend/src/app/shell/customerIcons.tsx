import type { ReactElement } from 'react';
import { Icon, type IconName } from '../../ui';

/**
 * Commerce glyphs for the customer app (navigation, orders, food delivery), drawn like the shared ui set:
 * 24px grid, 1.75 stroke, round caps and joins. `<CustomerIcon>` also renders every shared ui icon name, so
 * customer features import one component:
 *   <CustomerIcon name="cart" />   <CustomerIcon name="truck" />
 */
const GLYPHS = {
  home: <path d="M4 10.5 12 4l8 6.5V19a1.5 1.5 0 0 1-1.5 1.5H15v-5.5H9v5.5H5.5A1.5 1.5 0 0 1 4 19v-8.5Z" />,
  store: (
    <>
      <path d="M4 9.5 5.6 4.5h12.8L20 9.5" />
      <path d="M4 9.5a2.7 2.7 0 0 0 5.3 0 2.7 2.7 0 0 0 5.4 0 2.7 2.7 0 0 0 5.3 0" />
      <path d="M5.5 11.8v7.7h13v-7.7" />
      <path d="M10 19.5v-4.5h4v4.5" />
    </>
  ),
  food: (
    <>
      <path d="M3.5 12.5h17a8.5 7.5 0 0 1-17 0Z" />
      <path d="M9 4c-.9.9-.9 1.8 0 2.7s.9 1.8 0 2.7M12.5 4c-.9.9-.9 1.8 0 2.7s.9 1.8 0 2.7M16 4c-.9.9-.9 1.8 0 2.7s.9 1.8 0 2.7" />
    </>
  ),
  cart: (
    <>
      <circle cx="9" cy="19.5" r="1.4" />
      <circle cx="17" cy="19.5" r="1.4" />
      <path d="M3 4h2.2l2.3 11.1a1.5 1.5 0 0 0 1.5 1.2h8.4a1.5 1.5 0 0 0 1.5-1.1L20.6 8H6" />
    </>
  ),
  package: (
    <>
      <path d="M12 3.5 20 7.5v9L12 20.5 4 16.5v-9L12 3.5Z" />
      <path d="m4 7.5 8 4 8-4M12 11.5v9M8 5.5l8 4" />
    </>
  ),
  flag: (
    <>
      <path d="M5.5 20.5v-16" />
      <path d="M5.5 4.5h12l-2.4 4 2.4 4h-12" />
    </>
  ),
  help: (
    <>
      <path d="M12 4.5c4.6 0 8.3 3 8.3 6.8S16.6 18 12 18c-1 0-2-.1-2.9-.4l-4.6 1.9 1.2-3.7c-1.2-1.2-1.9-2.8-1.9-4.5 0-3.8 3.6-6.8 8.2-6.8Z" />
      <path d="M10.1 9.6a1.9 1.9 0 1 1 2.7 1.8c-.5.2-.8.6-.8 1.1v.4" />
      <path d="M12 15h.01" />
    </>
  ),
  plus: <path d="M12 5v14M5 12h14" />,
  minus: <path d="M5 12h14" />,
  star: <path d="m12 4 2.4 4.9 5.4.8-3.9 3.8.9 5.4L12 16.4l-4.8 2.5.9-5.4-3.9-3.8 5.4-.8L12 4Z" />,
  pin: (
    <>
      <path d="M12 20.5s-6.5-5.6-6.5-10.5a6.5 6.5 0 0 1 13 0c0 4.9-6.5 10.5-6.5 10.5Z" />
      <circle cx="12" cy="10" r="2.3" />
    </>
  ),
  camera: (
    <>
      <path d="M4.5 7.5h3L9 5h6l1.5 2.5h3A1.5 1.5 0 0 1 21 9v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18V9a1.5 1.5 0 0 1 1.5-1.5Z" />
      <circle cx="12" cy="13" r="3.5" />
    </>
  ),
  wallet: (
    <>
      <path d="M18.5 7.5V6A1.5 1.5 0 0 0 17 4.5H5A1.5 1.5 0 0 0 3.5 6v12A1.5 1.5 0 0 0 5 19.5h14a1.5 1.5 0 0 0 1.5-1.5V9a1.5 1.5 0 0 0-1.5-1.5H5" />
      <path d="M16.5 13.5h.01" />
    </>
  ),
  scooter: (
    <>
      <circle cx="6" cy="17" r="2.5" />
      <circle cx="18" cy="17" r="2.5" />
      <path d="M8.5 17h6.3l2.4-7H14M17.2 10l-1.3-4H13" />
      <path d="M3.5 12.5h6l1.5 2.5" />
    </>
  ),
  utensils: (
    <>
      <path d="M7 3.5v17M4.5 3.5v5a2.5 2.5 0 0 0 5 0v-5" />
      <path d="M17.5 20.5v-17c-2.3 1.3-3.7 3.8-3.7 6.6v3.9h3.7" />
    </>
  ),
  tag: (
    <>
      <path d="M3.5 12.3V5A1.5 1.5 0 0 1 5 3.5h7.3l8.2 8.2a1.5 1.5 0 0 1 0 2.1l-6.7 6.7a1.5 1.5 0 0 1-2.1 0L3.5 12.3Z" />
      <circle cx="8" cy="8" r="1.4" />
    </>
  ),
  'box-check': (
    <>
      <path d="M20 11.5V7.5L12 3.5 4 7.5v9l8 4 1.5-.75" />
      <path d="m4 7.5 8 4 8-4M12 11.5v9" />
      <path d="m15.5 17.5 1.8 1.8 3.7-3.8" />
    </>
  ),
  'arrow-right': <path d="M5 12h14M13 6l6 6-6 6" />,
} satisfies Record<string, ReactElement>;

export type CustomerGlyph = keyof typeof GLYPHS;
export type CustomerIconName = CustomerGlyph | IconName;

export interface CustomerIconProps {
  name: CustomerIconName;
  size?: number;
  /** When set, the icon is announced (role="img" + <title>); otherwise it is aria-hidden. */
  title?: string;
  className?: string;
  strokeWidth?: number;
}

function isGlyph(name: string): name is CustomerGlyph {
  return Object.prototype.hasOwnProperty.call(GLYPHS, name);
}

export function CustomerIcon({ name, size = 20, title, className, strokeWidth = 1.75 }: CustomerIconProps) {
  if (!isGlyph(name)) return <Icon name={name} size={size} title={title} className={className} strokeWidth={strokeWidth} />;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden={title ? undefined : true}
      role={title ? 'img' : undefined}
      focusable="false"
      style={{ flexShrink: 0 }}
    >
      {title ? <title>{title}</title> : null}
      {GLYPHS[name]}
    </svg>
  );
}
