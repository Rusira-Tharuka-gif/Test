import { motion } from 'motion/react';
import { Sparkles, Heart } from 'lucide-react';

export function CreativeThinkingCard() {
  return (
    <motion.aside
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.26, delay: 0.14, ease: [0.16, 1, 0.3, 1] }}
      aria-label="Creative Thinking & Appreciation"
      className="w-full max-w-[1380px] mx-auto pt-4 pb-2 overflow-x-clip"
    >
      {/* 1px GPU Gradient Border Shimmer Frame */}
      <motion.div
        whileHover={{ y: -2 }}
        transition={{ type: 'spring', stiffness: 520, damping: 28 }}
        className="premium-border-shimmer group relative rounded-xl p-[1px] shadow-[0_12px_30px_-14px_rgba(0,240,255,0.22)]"
      >
        <div className="relative overflow-hidden rounded-[11px] px-4 py-3 sm:px-5 sm:py-3.5 bg-[#090D16]">
          {/* Soft obsidian ambient glow kept strictly within container bounds (zero Gaussian blur pass) */}
          <div
            aria-hidden="true"
            className="absolute right-0 top-0 w-36 h-36 rounded-full pointer-events-none opacity-25 transition-opacity duration-200 group-hover:opacity-50"
            style={{
              background:
                'radial-gradient(circle, rgba(0,240,255,0.34) 0%, rgba(168,85,247,0.14) 48%, transparent 72%)',
            }}
          />

          <div className="relative z-10 flex flex-col sm:flex-row items-center justify-between gap-2.5 text-center sm:text-left">
            <div className="flex items-center gap-2.5">
              <span className="inline-flex items-center justify-center w-7 h-7 rounded-lg bg-[#0D1422] border border-cyan-400/40 text-cyan-300 shadow-[inset_0_1px_0_rgba(255,255,255,0.15),0_0_12px_rgba(0,240,255,0.22)] shrink-0 transition-transform duration-200 group-hover:scale-110 group-hover:rotate-6">
                <Sparkles className="w-3.5 h-3.5 text-cyan-300" aria-hidden="true" />
              </span>
              <div className="flex flex-col sm:flex-row sm:items-center gap-0.5 sm:gap-2.5">
                <h3 className="font-display text-sm font-bold tracking-tight text-white">
                  Creative Thinking
                </h3>
                <span className="hidden sm:inline text-cyan-400/45" aria-hidden="true">·</span>
                <p className="font-mono text-xs text-cyan-300/95">
                  by Rusira Tharuka
                </p>
              </div>
            </div>

            <div className="inline-flex items-center justify-center gap-2 px-3 py-1.5 rounded-lg bg-[#070B12] border border-emerald-400/30 text-emerald-200/95 font-mono text-[11px] sm:text-xs shadow-[inset_0_1px_2px_rgba(0,0,0,0.75)] max-w-full transition-colors duration-180 group-hover:border-emerald-400/55">
              <Heart className="w-3 h-3 text-emerald-400 fill-emerald-400/30 shrink-0 transition-transform duration-200 group-hover:scale-125" aria-hidden="true" />
              <span className="leading-snug text-center sm:text-left">
                Thanks to Minidu Madusith &amp; ChamathZ for technical &amp; coding support
              </span>
            </div>
          </div>

          {/* Two Distinct Brothers' Appreciation Lines */}
          <div className="relative z-10 mt-2.5 pt-2.5 border-t border-cyan-400/15 grid grid-cols-1 md:grid-cols-2 gap-1.5 md:gap-4 text-center sm:text-left">
            <p className="text-[11px] sm:text-xs text-slate-300/90 leading-relaxed transition-colors duration-200 group-hover:text-slate-200">
              <span className="font-semibold text-cyan-200">ChamathZ</span>
              {' '}— Software engineering insight, flow review, and technical perspective.
            </p>
            <p className="text-[11px] sm:text-xs text-slate-300/90 leading-relaxed transition-colors duration-200 group-hover:text-slate-200">
              <span className="font-semibold text-emerald-200">Minidu Madusith</span>
              {' '}— Steady brotherly backing and real-world support along the build.
            </p>
          </div>
        </div>
      </motion.div>

      {/* Separate Compact Bottom Footer Slot */}
      <footer
        data-testid="studio-bottom-footer"
        className="mt-3 pt-1 pb-1 text-center"
      >
        <p className="font-mono text-[11px] sm:text-xs text-slate-400/85 tracking-wide">
          All rights reserved. Developed by rusira
        </p>
      </footer>
    </motion.aside>
  );
}
