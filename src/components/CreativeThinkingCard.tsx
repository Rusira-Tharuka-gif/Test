import { motion } from 'motion/react';

export function CreativeThinkingCard() {
  return (
    <motion.aside
      aria-label="Creative Thinking & Appreciation"
      initial={{ opacity: 0, y: 10 }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true, amount: 0.2 }}
      transition={{ duration: 0.35, ease: [0.16, 1, 0.3, 1] }}
      className="w-full max-w-[1440px] mx-auto pt-5 pb-2"
    >
      <div className="glass-panel rounded-2xl px-4 py-4 sm:px-6 sm:py-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-left">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
            <h3 className="font-display text-sm font-semibold text-white">
              Creative Thinking &amp; Architecture
            </h3>
            <span className="text-violet-400/60" aria-hidden="true">·</span>
            <p className="font-mono text-xs text-sky-300">
              By Rusira Tharuka
            </p>
          </div>

          <p className="text-xs text-violet-300/95 font-medium">
            Supported by advanced AI engineering &amp; local WASM DSP mastery
          </p>
        </div>

        <div className="mt-3 pt-3 border-t border-indigo-400/15 text-left">
          <p className="text-xs text-slate-300 leading-relaxed">
            <span className="font-semibold text-white">Surround X Studio</span> — Built with precision WebAssembly DSP algorithms, 6-channel 48 kHz Dolby AC3/DTS/FLAC encoding, 360° 8D binaural spatial rotation, and iOS-grade Liquid Glass UI design.
          </p>
        </div>
      </div>

      <footer
        data-testid="studio-bottom-footer"
        className="mt-4 pb-1 text-center sm:text-left"
      >
        <p className="font-mono text-xs text-indigo-200/65">
          All rights reserved. Developed with passion by Rusira Tharuka.
        </p>
      </footer>
    </motion.aside>
  );
}
