import forestStudioBg from '../assets/images/forest_home_theater_1794652035767.jpg';

export function BackdropStage() {
  return (
    <div
      className="fixed inset-0 z-0 studio-canvas-bg pointer-events-none select-none overflow-hidden"
      style={{ contain: 'strict', transform: 'translate3d(0, 0, 0)' }}
      aria-hidden="true"
    >
      {/* Clear Forest Home Theater studio photography so liquid glass visibly refracts it */}
      <img
        src={forestStudioBg}
        alt=""
        decoding="async"
        referrerPolicy="no-referrer"
        className="absolute inset-0 w-full h-full object-cover object-center opacity-[0.62] saturate-[1.15] contrast-[1.06] scale-[1.02]"
        style={{ transform: 'translate3d(0, 0, 0) scale(1.02)' }}
      />

      {/* Measured cinematic vignette scrim preserving legibility while letting the forest theater breathe */}
      <div
        className="absolute inset-0"
        style={{
          background:
            'radial-gradient(ellipse 92% 78% at 50% 34%, rgba(6, 16, 22, 0.28) 0%, rgba(5, 9, 20, 0.68) 68%, rgba(4, 6, 14, 0.9) 100%)',
        }}
      />

      {/* Subtle top/bottom linear gradient anchor for header & footer contrast */}
      <div
        className="absolute inset-0"
        style={{
          background:
            'linear-gradient(180deg, rgba(4, 7, 18, 0.56) 0%, rgba(4, 8, 18, 0.14) 24%, rgba(4, 8, 18, 0.18) 76%, rgba(4, 6, 16, 0.72) 100%)',
        }}
      />

      {/* Soft ambient forest-emerald & violet-blue depth orbs */}
      <div
        className="absolute -top-28 left-1/4 w-[38rem] h-[38rem] rounded-full opacity-75"
        style={{
          background:
            'radial-gradient(circle, rgba(139, 92, 246, 0.16) 0%, rgba(59, 130, 246, 0.08) 44%, transparent 72%)',
        }}
      />
      <div
        className="absolute -bottom-32 right-1/5 w-[40rem] h-[40rem] rounded-full opacity-75"
        style={{
          background:
            'radial-gradient(circle, rgba(16, 185, 129, 0.18) 0%, rgba(56, 189, 248, 0.08) 46%, transparent 72%)',
        }}
      />
    </div>
  );
}
