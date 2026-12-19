import {
  useCallback,
  useRef,
  useState,
  type AnchorHTMLAttributes,
  type ButtonHTMLAttributes,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import { motion } from 'motion/react';

export type LiquidGlassVariant = 'clear' | 'primary' | 'tint-emerald' | 'tint-rose';

/**
 * Reserved global defs mount kept for backwards-compatible imports.
 * Liquid Glass optical lensing now runs via pure GPU-accelerated CSS
 * backdrop-filter + multi-layer specular bevels for lag-free 60fps scrolling.
 */
export function LiquidGlassDefs() {
  return null;
}

interface SharedGlassProps {
  variant?: LiquidGlassVariant;
  interactive?: boolean;
  pill?: boolean;
  children: ReactNode;
  className?: string;
}

type LiquidGlassButtonProps = SharedGlassProps &
  Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children' | 'className'>;

type LiquidGlassLinkProps = SharedGlassProps &
  Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'children' | 'className'>;

const VARIANT_LENS_CLASS: Record<LiquidGlassVariant, string> = {
  clear: 'apple-tahoe-lens-clear',
  primary: 'apple-tahoe-lens-primary',
  'tint-emerald': 'apple-tahoe-lens-emerald',
  'tint-rose': 'apple-tahoe-lens-rose',
};

const VARIANT_TEXT_CLASS: Record<LiquidGlassVariant, string> = {
  clear: 'text-white/95 hover:text-white',
  primary: 'text-white',
  'tint-emerald': 'text-emerald-50 hover:text-white',
  'tint-rose': 'text-rose-100 hover:text-white',
};

const GLASS_SPRING = {
  type: 'spring' as const,
  stiffness: 420,
  damping: 28,
  mass: 0.55,
};

function GlassLayers({
  variant,
  spotlight,
}: {
  variant: LiquidGlassVariant;
  spotlight: { x: number; y: number; active: boolean };
}) {
  return (
    <>
      {/* Isolated refraction lens layer (keeps text crisp with zero ghosting) */}
      <span
        aria-hidden="true"
        className={`apple-tahoe-lens pointer-events-none absolute inset-0 z-0 rounded-[inherit] ${VARIANT_LENS_CLASS[variant]}`}
      />

      {/* Top caustic rim & bottom internal bounce specular stack */}
      <span
        aria-hidden="true"
        className="apple-tahoe-specular pointer-events-none absolute inset-0 z-[1] rounded-[inherit]"
      />

      {/* Pointer-tracked subtle liquid sheen */}
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 z-[2] rounded-[inherit] transition-opacity duration-200"
        style={{
          opacity: spotlight.active ? 1 : 0,
          background: `radial-gradient(120px circle at ${spotlight.x}% ${spotlight.y}%, rgba(255, 255, 255, 0.34), rgba(255, 255, 255, 0.06) 42%, transparent 72%)`,
        }}
      />
    </>
  );
}

export function LiquidGlassButton({
  variant = 'clear',
  interactive = true,
  pill = false,
  className = '',
  children,
  disabled,
  type = 'button',
  onPointerMove,
  onPointerEnter,
  onPointerLeave,
  ...rest
}: LiquidGlassButtonProps) {
  const ref = useRef<HTMLButtonElement | null>(null);
  const [spotlight, setSpotlight] = useState({ x: 50, y: 20, active: false });

  const updateSpot = useCallback(
    (e: ReactPointerEvent<HTMLButtonElement>) => {
      if (!interactive || disabled) return;
      const el = ref.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const x = ((e.clientX - rect.left) / rect.width) * 100;
      const y = ((e.clientY - rect.top) / rect.height) * 100;
      setSpotlight({ x, y, active: true });
    },
    [disabled, interactive],
  );

  return (
    <motion.button
      ref={ref}
      type={type}
      disabled={disabled}
      whileHover={interactive && !disabled ? { scale: 1.022, y: -1 } : undefined}
      whileTap={interactive && !disabled ? { scale: 0.968, y: 0 } : undefined}
      transition={GLASS_SPRING}
      onPointerEnter={(e) => {
        updateSpot(e);
        onPointerEnter?.(e);
      }}
      onPointerMove={(e) => {
        updateSpot(e);
        onPointerMove?.(e);
      }}
      onPointerLeave={(e) => {
        setSpotlight((prev) => ({ ...prev, active: false }));
        onPointerLeave?.(e);
      }}
      className={`apple-tahoe-shell relative isolate inline-flex items-center justify-center overflow-hidden ${
        pill ? 'rounded-full' : 'rounded-2xl'
      } ${VARIANT_TEXT_CLASS[variant]} ${className}`}
      {...(rest as Record<string, unknown>)}
    >
      <GlassLayers variant={variant} spotlight={spotlight} />
      <span className="relative z-10 inline-flex items-center justify-center gap-2 min-w-0 w-full [text-shadow:0_1px_2px_rgba(0,0,0,0.45)]">
        {children}
      </span>
    </motion.button>
  );
}

export function LiquidGlassLink({
  variant = 'clear',
  interactive = true,
  pill = false,
  className = '',
  children,
  onPointerMove,
  onPointerEnter,
  onPointerLeave,
  ...rest
}: LiquidGlassLinkProps) {
  const ref = useRef<HTMLAnchorElement | null>(null);
  const [spotlight, setSpotlight] = useState({ x: 50, y: 20, active: false });

  const updateSpot = useCallback(
    (e: ReactPointerEvent<HTMLAnchorElement>) => {
      if (!interactive) return;
      const el = ref.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const x = ((e.clientX - rect.left) / rect.width) * 100;
      const y = ((e.clientY - rect.top) / rect.height) * 100;
      setSpotlight({ x, y, active: true });
    },
    [interactive],
  );

  return (
    <motion.a
      ref={ref}
      whileHover={interactive ? { scale: 1.022, y: -1 } : undefined}
      whileTap={interactive ? { scale: 0.968, y: 0 } : undefined}
      transition={GLASS_SPRING}
      onPointerEnter={(e) => {
        updateSpot(e);
        onPointerEnter?.(e);
      }}
      onPointerMove={(e) => {
        updateSpot(e);
        onPointerMove?.(e);
      }}
      onPointerLeave={(e) => {
        setSpotlight((prev) => ({ ...prev, active: false }));
        onPointerLeave?.(e);
      }}
      className={`apple-tahoe-shell relative isolate inline-flex items-center justify-center overflow-hidden ${
        pill ? 'rounded-full' : 'rounded-2xl'
      } ${VARIANT_TEXT_CLASS[variant]} ${className}`}
      {...(rest as Record<string, unknown>)}
    >
      <GlassLayers variant={variant} spotlight={spotlight} />
      <span className="relative z-10 inline-flex items-center justify-center gap-2 min-w-0 w-full [text-shadow:0_1px_2px_rgba(0,0,0,0.45)]">
        {children}
      </span>
    </motion.a>
  );
}
