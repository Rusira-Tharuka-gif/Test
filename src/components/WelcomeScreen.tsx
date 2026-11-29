import { useState } from 'react';
import { motion } from 'motion/react';
import { ArrowRight, Play, Sliders, Speaker, Cpu } from 'lucide-react';

const FINAL_THEATER_IMAGE = '/assets/aistudio/1794649766228_86899eeb.jpg';
const HEADER_EMBLEM = '/assets/aistudio/surround_x_emblem.png';

interface WelcomeScreenProps {
  onEnterStudio: () => void;
  onLaunchWithDemo: () => void;
}

const CAPABILITIES = [
  {
    icon: Speaker,
    title: '3D Acoustic Stage',
    detail: 'Interactive 6-speaker spatial layout with real-time LED core reactivity.',
  },
  {
    icon: Sliders,
    title: 'Precision Channel Matrix',
    detail: 'Cinema Pro, Ambient Hall, and Discrete upmixing with per-channel trim.',
  },
  {
    icon: Cpu,
    title: 'WASM 5.1 AC3 Engine',
    detail: 'Encode 48 kHz Dolby Digital AC3 up to 640 kbps locally in your browser.',
  },
];

const EASE_OUT = [0.16, 1, 0.3, 1] as const;

export function WelcomeScreen({ onEnterStudio, onLaunchWithDemo }: WelcomeScreenProps) {
  const [imageFailed, setImageFailed] = useState(false);
  const [emblemFailed, setEmblemFailed] = useState(false);

  return (
    <main
      data-testid="welcome-screen"
      className="relative z-10 min-h-[100dvh] w-full overflow-x-hidden flex flex-col justify-between"
      style={{
        background:
          'radial-gradient(circle at 50% 42%, #0D111A 0%, #090C14 58%, #07090E 100%)',
      }}
    >
      {/* Full-Screen Cinematic Forest Home Theater Background */}
      {!imageFailed && (
        <img
          src={FINAL_THEATER_IMAGE}
          alt="Surround X forest home theater backdrop"
          referrerPolicy="no-referrer"
          onError={() => setImageFailed(true)}
          className="fixed inset-0 w-full h-full object-cover object-[50%_38%] opacity-70 select-none pointer-events-none"
        />
      )}

      {/* Deep Obsidian Midnight Gradient + Radial Vignette (single composite scrim) */}
      <div
        aria-hidden="true"
        className="fixed inset-0 pointer-events-none"
        style={{
          background:
            'radial-gradient(ellipse 78% 70% at 50% 44%, transparent 25%, rgba(7, 9, 14, 0.72) 75%, rgba(7, 9, 14, 0.97) 100%), linear-gradient(180deg, rgba(7, 9, 14, 0.88) 0%, rgba(13, 17, 26, 0.62) 42%, rgba(9, 12, 19, 0.9) 70%, rgba(7, 9, 14, 0.98) 88%)',
        }}
      />

      {/* Top Minimal Brand Header */}
      <motion.header
        initial={{ opacity: 0, y: -8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.24, ease: EASE_OUT }}
        className="relative z-10 w-full max-w-6xl mx-auto px-4 sm:px-8 pt-5 sm:pt-7 flex items-center justify-between gap-4"
      >
        <div className="flex items-center gap-2.5 whitespace-nowrap shrink-0">
          <motion.span
            whileHover={{ scale: 1.08, rotate: -4 }}
            whileTap={{ scale: 0.95 }}
            transition={{ type: 'spring', stiffness: 520, damping: 24 }}
            className="inline-flex items-center justify-center w-9 h-9 rounded-xl hardware-badge overflow-hidden shrink-0"
          >
            {!emblemFailed ? (
              <img
                src={HEADER_EMBLEM}
                alt=""
                referrerPolicy="no-referrer"
                onError={() => setEmblemFailed(true)}
                className="w-full h-full object-cover"
              />
            ) : (
              <span className="font-display text-base font-bold text-[#00F0FF]">X</span>
            )}
          </motion.span>
          <span className="font-display text-lg sm:text-xl font-bold tracking-tight text-white">
            Surround X
          </span>
        </div>

        <p className="hidden sm:flex items-center gap-2 font-mono text-xs text-slate-300 whitespace-nowrap shrink-0">
          <span className="w-1.5 h-1.5 rounded-full bg-[#00F0FF] animate-badge-breathe" aria-hidden="true" />
          <span>48 kHz</span>
          <span className="text-cyan-400/50" aria-hidden="true">·</span>
          <span>6-Channel AC3</span>
          <span className="text-cyan-400/50" aria-hidden="true">·</span>
          <span>Browser WASM</span>
        </p>
      </motion.header>

      {/* Centered Hero Glassmorphic Panel + Capability Strip */}
      <div className="relative z-10 flex-1 flex items-center justify-center px-4 sm:px-6 py-8 sm:py-10">
        <div className="w-full max-w-3xl flex flex-col gap-4">
          <motion.section
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.28, ease: EASE_OUT }}
            aria-label="Surround X Welcome"
            className="glass-panel rounded-2xl px-5 py-7 sm:px-10 sm:py-11 text-center overflow-hidden"
          >
            <motion.p
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.22, delay: 0.04, ease: EASE_OUT }}
              className="font-mono text-xs sm:text-sm font-medium tracking-[0.16em] text-cyan-300 mb-3"
            >
              Spatial Audio Studio
            </motion.p>

            <motion.h1
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.24, delay: 0.08, ease: EASE_OUT }}
              className="font-display text-3xl sm:text-5xl font-bold tracking-tight text-white leading-[1.12] text-balance max-w-2xl mx-auto"
            >
              Stereo to 5.1 Dolby Digital AC3 Converter
            </motion.h1>

            <motion.p
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.24, delay: 0.12, ease: EASE_OUT }}
              className="mt-4 text-sm sm:text-base text-slate-200/85 leading-relaxed max-w-xl mx-auto"
            >
              Upmix stereo tracks into discrete 6-channel surround sound directly inside your browser. Preview live signal dynamics on the 3D Acoustic Stage Monitor, fine-tune every speaker channel, and export compliant 48 kHz AC3 streams.
            </motion.p>

            <motion.div
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.24, delay: 0.16, ease: EASE_OUT }}
              className="mt-7 flex flex-col sm:flex-row items-stretch sm:items-center justify-center gap-3"
            >
              <motion.button
                type="button"
                whileHover={{ y: -2, scale: 1.02 }}
                whileTap={{ scale: 0.97 }}
                transition={{ type: 'spring', stiffness: 540, damping: 28 }}
                onClick={onEnterStudio}
                className="hardware-cta-primary group relative inline-flex items-center justify-center gap-2 px-7 py-3.5 min-h-[46px] rounded-xl font-semibold text-sm cursor-pointer whitespace-nowrap focus-visible:outline-2 focus-visible:outline-cyan-300"
              >
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-y-0 left-0 w-1/3 bg-gradient-to-r from-transparent via-white/40 to-transparent animate-cta-sheen"
                />
                <span className="relative z-10">Enter Studio</span>
                <ArrowRight className="relative z-10 w-4 h-4 transition-transform duration-150 group-hover:translate-x-1" aria-hidden="true" />
              </motion.button>

              <motion.button
                type="button"
                whileHover={{ y: -2, scale: 1.015 }}
                whileTap={{ scale: 0.97 }}
                transition={{ type: 'spring', stiffness: 540, damping: 28 }}
                onClick={onLaunchWithDemo}
                className="hardware-btn group inline-flex items-center justify-center gap-2 px-6 py-3.5 min-h-[46px] rounded-xl text-cyan-100 font-semibold text-sm hover:text-white cursor-pointer whitespace-nowrap focus-visible:outline-2 focus-visible:outline-cyan-300"
              >
                <Play className="w-4 h-4 text-[#00F0FF] transition-transform duration-150 group-hover:scale-115 group-hover:translate-x-0.5" aria-hidden="true" />
                <span>Launch with Demo Track</span>
              </motion.button>
            </motion.div>
          </motion.section>

          {/* Single-Elevation Studio Highlights */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {CAPABILITIES.map((item, idx) => {
              const Icon = item.icon;
              return (
                <motion.div
                  key={item.title}
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.24, delay: 0.18 + idx * 0.045, ease: EASE_OUT }}
                  whileHover={{ y: -3, borderColor: 'rgba(0, 240, 255, 0.45)' }}
                  className="glass-subpanel group rounded-xl p-4 text-left"
                >
                  <div className="flex items-center gap-2 mb-1.5">
                    <span className="inline-flex items-center justify-center w-6 h-6 rounded-md bg-cyan-500/10 border border-cyan-400/25 transition-transform duration-180 group-hover:scale-110 group-hover:rotate-3 group-hover:border-cyan-400/55">
                      <Icon className="w-3.5 h-3.5 text-cyan-300 shrink-0" aria-hidden="true" />
                    </span>
                    <h2 className="font-display text-sm font-semibold text-white">
                      {item.title}
                    </h2>
                  </div>
                  <p className="text-xs text-slate-300/85 leading-relaxed">{item.detail}</p>
                </motion.div>
              );
            })}
          </div>
        </div>
      </div>

      {/* Subtle Bottom Footer Spacer */}
      <motion.footer
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.26, delay: 0.24 }}
        className="relative z-10 w-full max-w-6xl mx-auto px-4 sm:px-8 pb-5 text-center sm:text-left"
      >
        <p className="text-xs text-slate-400/80 font-mono">
          Client-side WebAssembly processing · Private local audio workflow
        </p>
      </motion.footer>
    </main>
  );
}
