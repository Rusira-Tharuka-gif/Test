import { memo, type CSSProperties, type MutableRefObject } from 'react';
import type { ChannelConfig, ChannelId, ExportFormat } from '../utils/audioTypes';

export interface SpeakerRingRefs {
  coreRing: Record<ChannelId, SVGCircleElement | null>;
  coreGlow: Record<ChannelId, SVGCircleElement | null>;
  driverCone: Record<ChannelId, SVGGElement | null>;
  auxGlow: Record<ChannelId, SVGGElement | null>;
  waveAura: Record<ChannelId, SVGGElement | null>;
  speakerCabinet: Record<ChannelId, SVGGElement | null>;
  lfePortGlow: SVGCircleElement | null;
  lfeCabinet: SVGGElement | null;
  lfeOuterGlow: SVGGElement | null;
}

interface SpeakerStage3DProps {
  channels: ChannelConfig[];
  effectiveGains: Record<ChannelId, number>;
  selectedChannel: ChannelId;
  activeSweepChannel: ChannelId | null;
  isAudioActive?: boolean;
  isPlaying?: boolean;
  spatialMode?: ExportFormat;
  ringRefs: MutableRefObject<SpeakerRingRefs>;
  onSelectSpeaker: (id: ChannelId) => void;
}

export interface SpeakerAnchor {
  cx: number;
  cy: number;
  baseR: number;
  hitLeftPct: number;
  hitTopPct: number;
  hitWidthPct: number;
  hitHeightPct: number;
  labelLeftPct: number;
  labelTopPct: number;
  roleTitle: string;
}

export const SPEAKER_ANCHORS: Record<ChannelId, SpeakerAnchor> = {
  SL: {
    cx: 70,
    cy: 278,
    baseR: 13,
    hitLeftPct: 4.5,
    hitTopPct: 56,
    hitWidthPct: 9.2,
    hitHeightPct: 22,
    labelLeftPct: 8.75,
    labelTopPct: 86.2,
    roleTitle: 'Surround Left (SL) satellite speaker',
  },
  FL: {
    cx: 179,
    cy: 118,
    baseR: 15.5,
    hitLeftPct: 18.2,
    hitTopPct: 12,
    hitWidthPct: 9.4,
    hitHeightPct: 68,
    labelLeftPct: 22.4,
    labelTopPct: 86.2,
    roleTitle: 'Front Left (FL) Samsung tallboy speaker',
  },
  C: {
    cx: 354,
    cy: 256,
    baseR: 13.5,
    hitLeftPct: 33.8,
    hitTopPct: 54,
    hitWidthPct: 20.8,
    hitHeightPct: 16,
    labelLeftPct: 44.25,
    labelTopPct: 86.2,
    roleTitle: 'Center (C) horizontal dialogue speaker',
  },
  FR: {
    cx: 527,
    cy: 118,
    baseR: 15.5,
    hitLeftPct: 61.6,
    hitTopPct: 12,
    hitWidthPct: 9.4,
    hitHeightPct: 68,
    labelLeftPct: 65.9,
    labelTopPct: 86.2,
    roleTitle: 'Front Right (FR) Samsung tallboy speaker',
  },
  LFE: {
    cx: 630,
    cy: 236,
    baseR: 23.5,
    hitLeftPct: 72.2,
    hitTopPct: 41,
    hitWidthPct: 13.2,
    hitHeightPct: 39,
    labelLeftPct: 78.75,
    labelTopPct: 86.2,
    roleTitle: 'Subwoofer (LFE) ivy-draped bass enclosure',
  },
  SR: {
    cx: 730,
    cy: 278,
    baseR: 13,
    hitLeftPct: 86.3,
    hitTopPct: 56,
    hitWidthPct: 9.2,
    hitHeightPct: 22,
    labelLeftPct: 91.25,
    labelTopPct: 86.2,
    roleTitle: 'Surround Right (SR) satellite speaker',
  },
};

const FIREFLIES = [
  { x: 54, y: 122, r: 1.5, glow: 5.0, color: '#fef08a', o: 0.56 },
  { x: 112, y: 82, r: 1.7, glow: 5.5, color: '#86efac', o: 0.58 },
  { x: 136, y: 196, r: 1.2, glow: 4.0, color: '#fde047', o: 0.44 },
  { x: 246, y: 112, r: 1.5, glow: 5.0, color: '#a7f3d0', o: 0.52 },
  { x: 288, y: 66, r: 1.4, glow: 4.5, color: '#fef08a', o: 0.52 },
  { x: 428, y: 74, r: 1.4, glow: 4.8, color: '#6ee7b7', o: 0.52 },
  { x: 468, y: 128, r: 1.3, glow: 4.2, color: '#bbf7d0', o: 0.46 },
  { x: 594, y: 92, r: 1.6, glow: 5.4, color: '#fde047', o: 0.54 },
  { x: 676, y: 118, r: 1.3, glow: 4.5, color: '#86efac', o: 0.5 },
  { x: 742, y: 154, r: 1.5, glow: 5.0, color: '#fef08a', o: 0.52 },
  { x: 108, y: 368, r: 1.3, glow: 4.2, color: '#6ee7b7', o: 0.46 },
  { x: 694, y: 374, r: 1.4, glow: 4.5, color: '#fef08a', o: 0.46 },
];

const STATIC_CENTER_STYLE: CSSProperties = {
  transformBox: 'fill-box',
  transformOrigin: 'center',
};

const ACTIVE_CENTER_STYLE: CSSProperties = {
  transformBox: 'fill-box',
  transformOrigin: 'center',
  willChange: 'transform, opacity',
};

interface BackdropTitleItem {
  id: string;
  headlineTop?: string;
  headline: string;
  modelTag?: string;
  subtitle: string;
  textColorClass: string;
  glowStyle: string;
  isBrand?: boolean;
}

const STAGE_BACKDROP_ITEMS: readonly BackdropTitleItem[] = [
  {
    id: 'surround-ready',
    headlineTop: '5.1 SURROUND',
    headline: 'READY',
    subtitle: 'DISCRETE 6-CH ENGINE',
    textColorClass: 'text-emerald-100',
    glowStyle:
      'drop-shadow(0 0 12px rgba(52, 211, 153, 0.75)) drop-shadow(0 0 28px rgba(56, 189, 248, 0.45)) drop-shadow(0 2px 8px rgba(0, 0, 0, 0.9))',
  },
  {
    id: 'surround-converter',
    headlineTop: '5.1 SURROUND',
    headline: 'CONVERTER',
    subtitle: 'AC3 · DTS · FLAC · 8D 5.1',
    textColorClass: 'text-sky-100',
    glowStyle:
      'drop-shadow(0 0 12px rgba(56, 189, 248, 0.78)) drop-shadow(0 0 28px rgba(139, 92, 246, 0.48)) drop-shadow(0 2px 8px rgba(0, 0, 0, 0.9))',
  },
  {
    id: 'brand-samsung',
    headline: 'SAMSUNG',
    modelTag: 'HT-F453RK/XL',
    subtitle: 'DOLBY DIGITAL 5.1 SETUP',
    textColorClass: 'text-white',
    glowStyle:
      'drop-shadow(0 0 14px rgba(59, 130, 246, 0.85)) drop-shadow(0 0 32px rgba(56, 189, 248, 0.55)) drop-shadow(0 2px 10px rgba(0, 0, 0, 0.92))',
    isBrand: true,
  },
  {
    id: 'brand-sony',
    headline: 'SONY',
    subtitle: 'DOLBY 5.1 CINEMA AUDIO',
    textColorClass: 'text-white',
    glowStyle:
      'drop-shadow(0 0 12px rgba(186, 230, 253, 0.75)) drop-shadow(0 0 26px rgba(56, 189, 248, 0.42)) drop-shadow(0 2px 8px rgba(0, 0, 0, 0.9))',
    isBrand: true,
  },
  {
    id: 'brand-yamaha',
    headline: 'YAMAHA',
    subtitle: 'DOLBY 5.1 AV RECEIVER',
    textColorClass: 'text-purple-100',
    glowStyle:
      'drop-shadow(0 0 12px rgba(192, 132, 252, 0.8)) drop-shadow(0 0 28px rgba(251, 191, 36, 0.35)) drop-shadow(0 2px 8px rgba(0, 0, 0, 0.9))',
    isBrand: true,
  },
  {
    id: 'brand-denon',
    headline: 'DENON',
    subtitle: 'DOLBY 5.1 HOME THEATER',
    textColorClass: 'text-teal-100',
    glowStyle:
      'drop-shadow(0 0 12px rgba(45, 212, 191, 0.8)) drop-shadow(0 0 28px rgba(16, 185, 129, 0.45)) drop-shadow(0 2px 8px rgba(0, 0, 0, 0.9))',
    isBrand: true,
  },
];

const PLAYING_FORMAT_LOCKUPS: Record<
  ExportFormat,
  {
    prefix: string;
    code: string;
    brandTitle: string;
    spec: string;
    textColorClass: string;
    accentColorClass: string;
    glowStyle: string;
    dividerClass: string;
  }
> = {
  ac3: {
    prefix: '5.1 SURROUND',
    code: 'AC3',
    brandTitle: 'DOLBY DIGITAL',
    spec: '48 kHz · DISCRETE 6-CH',
    textColorClass: 'text-sky-100',
    accentColorClass: 'text-cyan-200',
    dividerClass: 'via-sky-300/85',
    glowStyle:
      'drop-shadow(0 0 14px rgba(56, 189, 248, 0.88)) drop-shadow(0 0 34px rgba(14, 165, 233, 0.55)) drop-shadow(0 2px 10px rgba(0, 0, 0, 0.94))',
  },
  dts: {
    prefix: '5.1 SURROUND',
    code: 'DTS',
    brandTitle: 'DIGITAL SURROUND',
    spec: '48 kHz · COHERENT 6-CH',
    textColorClass: 'text-emerald-100',
    accentColorClass: 'text-teal-200',
    dividerClass: 'via-emerald-300/85',
    glowStyle:
      'drop-shadow(0 0 14px rgba(52, 211, 153, 0.88)) drop-shadow(0 0 34px rgba(16, 185, 129, 0.55)) drop-shadow(0 2px 10px rgba(0, 0, 0, 0.94))',
  },
  '8d-51-ac3': {
    prefix: '5.1 ROTATING 8D',
    code: 'AC3 8D',
    brandTitle: 'DOLBY DIGITAL',
    spec: '360° SPEAKER ORBIT · 48 kHz',
    textColorClass: 'text-purple-100',
    accentColorClass: 'text-cyan-200',
    dividerClass: 'via-violet-300/85',
    glowStyle:
      'drop-shadow(0 0 14px rgba(168, 85, 247, 0.88)) drop-shadow(0 0 34px rgba(56, 189, 248, 0.55)) drop-shadow(0 2px 10px rgba(0, 0, 0, 0.94))',
  },
  flac: {
    prefix: '5.1 LOSSLESS',
    code: 'FLAC',
    brandTitle: 'MASTER AUDIO',
    spec: '24-BIT · DISCRETE 6-CH',
    textColorClass: 'text-teal-100',
    accentColorClass: 'text-emerald-200',
    dividerClass: 'via-teal-300/85',
    glowStyle:
      'drop-shadow(0 0 14px rgba(45, 212, 191, 0.88)) drop-shadow(0 0 34px rgba(16, 185, 129, 0.5)) drop-shadow(0 2px 10px rgba(0, 0, 0, 0.94))',
  },
  '8d-spatial': {
    prefix: 'HEADPHONE 360°',
    code: '8D AUDIO',
    brandTitle: 'BINAURAL SPACE',
    spec: 'HRTF SPATIAL ORBIT',
    textColorClass: 'text-amber-100',
    accentColorClass: 'text-purple-200',
    dividerClass: 'via-amber-300/85',
    glowStyle:
      'drop-shadow(0 0 14px rgba(251, 191, 36, 0.85)) drop-shadow(0 0 34px rgba(168, 85, 247, 0.5)) drop-shadow(0 2px 10px rgba(0, 0, 0, 0.94))',
  },
};

export const SpeakerStage3D = memo(function SpeakerStage3D({
  channels,
  effectiveGains,
  selectedChannel,
  activeSweepChannel,
  isAudioActive = false,
  isPlaying = false,
  spatialMode = 'ac3',
  ringRefs,
  onSelectSpeaker,
}: SpeakerStage3DProps) {
  const GPU_CENTER_STYLE = isAudioActive ? ACTIVE_CENTER_STYLE : STATIC_CENTER_STYLE;
  const activeFormatLockup = PLAYING_FORMAT_LOCKUPS[spatialMode] ?? PLAYING_FORMAT_LOCKUPS.ac3;
  const byId = Object.fromEntries(channels.map((ch) => [ch.id, ch])) as Record<
    ChannelId,
    ChannelConfig
  >;
  const isNodePulsing = (id: ChannelId) => isAudioActive && (effectiveGains[id] ?? 0) > 0.001;

  return (
    <div
      className="glass-well relative w-full max-w-full min-w-0 aspect-[800/420] rounded-xl overflow-hidden select-none"
      style={{ contain: 'layout paint', transform: 'translate3d(0, 0, 0)' }}
      data-testid="speaker-stage-3d"
    >
      {/* LAYER 1 (z-0): Deep Moonlit Forest Sky, Trees, Fireflies & Stone Pedestal */}
      <svg
        viewBox="0 0 800 420"
        preserveAspectRatio="xMidYMid meet"
        className="absolute inset-0 z-0 w-full h-full block pointer-events-none"
        aria-hidden="true"
      >
        <defs>
          {/* Deep Moonlit Forest Green Canopy Sky */}
          <linearGradient id="forestSkyGrad" x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stopColor="#03120e" />
            <stop offset="42%" stopColor="#082e24" />
            <stop offset="76%" stopColor="#041913" />
            <stop offset="100%" stopColor="#020b08" />
          </linearGradient>

          {/* Cool Moonlit Mint-Cyan Canopy Glow Centering over Stage */}
          <radialGradient id="moonCanopyGlow" cx="46%" cy="14%" r="62%">
            <stop offset="0%" stopColor="rgba(167, 243, 208, 0.34)" />
            <stop offset="28%" stopColor="rgba(52, 211, 153, 0.18)" />
            <stop offset="62%" stopColor="rgba(16, 185, 129, 0.1)" />
            <stop offset="100%" stopColor="rgba(2, 12, 9, 0)" />
          </radialGradient>

          {/* Soft Volumetric Moonlight Beam Shimmer */}
          <linearGradient id="moonRayGrad" x1="50%" y1="0%" x2="50%" y2="100%">
            <stop offset="0%" stopColor="rgba(167, 243, 208, 0.18)" />
            <stop offset="55%" stopColor="rgba(45, 212, 191, 0.08)" />
            <stop offset="100%" stopColor="rgba(3, 18, 14, 0)" />
          </linearGradient>

          {/* Ground-Hugging Forest Emerald Mist */}
          <radialGradient id="stageFloorMistGrad" cx="48%" cy="50%" r="56%">
            <stop offset="0%" stopColor="rgba(52, 211, 153, 0.2)" />
            <stop offset="55%" stopColor="rgba(16, 185, 129, 0.09)" />
            <stop offset="100%" stopColor="rgba(2, 11, 8, 0)" />
          </radialGradient>

          {/* Brushed / Piano-Black Glossy Materials (Samsung HT-F453RK/XL style) */}
          <linearGradient id="pianoBlackGrad" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#353f58" />
            <stop offset="18%" stopColor="#161b29" />
            <stop offset="55%" stopColor="#090c14" />
            <stop offset="100%" stopColor="#030408" />
          </linearGradient>

          <linearGradient id="cabinetFrontGrad" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#2c334a" />
            <stop offset="22%" stopColor="#161b2e" />
            <stop offset="68%" stopColor="#0b0e1a" />
            <stop offset="100%" stopColor="#05060d" />
          </linearGradient>

          <linearGradient id="cabinetBevelRightGrad" x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stopColor="#13182a" />
            <stop offset="100%" stopColor="#04050c" />
          </linearGradient>

          <linearGradient id="cabinetBevelLeftGrad" x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stopColor="#04050c" />
            <stop offset="100%" stopColor="#181e36" />
          </linearGradient>

          <linearGradient id="cabinetTopGrad" x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stopColor="#465173" />
            <stop offset="100%" stopColor="#1a2036" />
          </linearGradient>

          <linearGradient id="samsungStemGrad" x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stopColor="#0a0e17" />
            <stop offset="35%" stopColor="#3d4963" />
            <stop offset="58%" stopColor="#151b29" />
            <stop offset="100%" stopColor="#05070c" />
          </linearGradient>

          <linearGradient id="samsungBaseGrad" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#3b455e" />
            <stop offset="45%" stopColor="#131824" />
            <stop offset="100%" stopColor="#04060b" />
          </linearGradient>

          <linearGradient id="avDeckFrontGrad" x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stopColor="#2a324a" />
            <stop offset="22%" stopColor="#0c101b" />
            <stop offset="100%" stopColor="#03050a" />
          </linearGradient>

          <linearGradient id="meshOverlayGrad" x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stopColor="rgba(15, 23, 42, 0.35)" />
            <stop offset="50%" stopColor="rgba(3, 6, 12, 0.52)" />
            <stop offset="100%" stopColor="rgba(2, 4, 9, 0.68)" />
          </linearGradient>

          <radialGradient id="wooferConeGrad" cx="40%" cy="35%" r="65%">
            <stop offset="0%" stopColor="#2a324a" />
            <stop offset="52%" stopColor="#0f1322" />
            <stop offset="86%" stopColor="#070912" />
            <stop offset="100%" stopColor="#030409" />
          </radialGradient>

          <radialGradient id="lfePortGrad" cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="rgba(110, 231, 183, 0.94)" />
            <stop offset="52%" stopColor="rgba(16, 185, 129, 0.44)" />
            <stop offset="100%" stopColor="rgba(5, 150, 105, 0)" />
          </radialGradient>

          {/* Subwoofer Perimeter & Floor Bass Glow (PRESERVED UNTOUCHED) */}
          <radialGradient id="lfeOuterAuraGrad" cx="50%" cy="52%" r="50%">
            <stop offset="0%" stopColor="rgba(52, 211, 153, 0.58)" />
            <stop offset="46%" stopColor="rgba(16, 185, 129, 0.28)" />
            <stop offset="76%" stopColor="rgba(16, 185, 129, 0.08)" />
            <stop offset="100%" stopColor="rgba(5, 150, 105, 0)" />
          </radialGradient>

          <radialGradient id="lfeFloorGlowGrad" cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="rgba(110, 231, 183, 0.62)" />
            <stop offset="50%" stopColor="rgba(16, 185, 129, 0.26)" />
            <stop offset="100%" stopColor="rgba(5, 150, 105, 0)" />
          </radialGradient>

          {/* Small Speaker Backlight Halos (glow smoothly BEHIND each speaker like the sub!) */}
          <radialGradient id="backGlowCyanGrad" cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="rgba(0, 240, 255, 0.56)" />
            <stop offset="45%" stopColor="rgba(56, 189, 248, 0.26)" />
            <stop offset="78%" stopColor="rgba(14, 165, 233, 0.08)" />
            <stop offset="100%" stopColor="rgba(14, 165, 233, 0)" />
          </radialGradient>

          <radialGradient id="backGlowAmberGrad" cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="rgba(251, 191, 36, 0.56)" />
            <stop offset="45%" stopColor="rgba(245, 158, 11, 0.26)" />
            <stop offset="78%" stopColor="rgba(217, 119, 6, 0.08)" />
            <stop offset="100%" stopColor="rgba(217, 119, 6, 0)" />
          </radialGradient>

          <radialGradient id="backGlowVioletGrad" cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="rgba(192, 132, 252, 0.56)" />
            <stop offset="45%" stopColor="rgba(168, 85, 247, 0.26)" />
            <stop offset="78%" stopColor="rgba(139, 92, 246, 0.08)" />
            <stop offset="100%" stopColor="rgba(139, 92, 246, 0)" />
          </radialGradient>

          <radialGradient id="innerConeCyanGlow" cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="rgba(186, 230, 253, 0.96)" />
            <stop offset="48%" stopColor="rgba(0, 240, 255, 0.56)" />
            <stop offset="100%" stopColor="rgba(14, 165, 233, 0)" />
          </radialGradient>

          <radialGradient id="innerConeAmberGlow" cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="rgba(254, 243, 199, 0.96)" />
            <stop offset="48%" stopColor="rgba(251, 191, 36, 0.56)" />
            <stop offset="100%" stopColor="rgba(245, 158, 11, 0)" />
          </radialGradient>

          <radialGradient id="innerConeVioletGlow" cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="rgba(243, 232, 255, 0.96)" />
            <stop offset="48%" stopColor="rgba(192, 132, 252, 0.56)" />
            <stop offset="100%" stopColor="rgba(168, 85, 247, 0)" />
          </radialGradient>

          <radialGradient id="innerConeLfeGlow" cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="rgba(167, 243, 208, 0.95)" />
            <stop offset="52%" stopColor="rgba(16, 185, 129, 0.52)" />
            <stop offset="100%" stopColor="rgba(5, 150, 105, 0)" />
          </radialGradient>

          {/* Lush Mossy Forest Stone Pedestal Gradients */}
          <linearGradient id="stoneTopGrad" x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stopColor="#1b3a2d" />
            <stop offset="48%" stopColor="#0f231b" />
            <stop offset="100%" stopColor="#06120e" />
          </linearGradient>

          <linearGradient id="stoneCliffGrad" x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stopColor="#122b21" />
            <stop offset="38%" stopColor="#081611" />
            <stop offset="100%" stopColor="#020806" />
          </linearGradient>

          <linearGradient id="mossCrestGrad" x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stopColor="#22c55e" />
            <stop offset="42%" stopColor="#15803d" />
            <stop offset="100%" stopColor="#06281c" />
          </linearGradient>

          <linearGradient id="ivyLeafGrad" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#4ade80" />
            <stop offset="50%" stopColor="#15803d" />
            <stop offset="100%" stopColor="#0a2e1f" />
          </linearGradient>
        </defs>

        {/* ================= 1. CLEAN DARK TWILIGHT FOREST ATMOSPHERE ================= */}
        <rect x="0" y="0" width="800" height="420" fill="url(#forestSkyGrad)" />
        <ellipse cx="364" cy="84" rx="360" ry="225" fill="url(#moonCanopyGlow)" />

        {/* Distant Misty Forest Tree Silhouettes */}
        <g opacity="0.4" fill="#03130e">
          <path d="M126,0 L146,0 L142,306 L120,306 Z" />
          <path d="M262,0 L276,0 L272,306 L256,306 Z" />
          <path d="M452,0 L468,0 L474,306 L454,306 Z" />
          <path d="M614,0 L632,0 L628,306 L608,306 Z" />
          <path d="M210,36 C255,68 308,58 344,24 L318,0 L190,0 Z" />
          <path d="M510,20 C464,58 418,44 378,12 L404,0 L526,0 Z" />
        </g>

        {/* Volumetric Moonlight Shafts Behind Center Stage */}
        <polygon points="295,0 426,0 538,314 196,314" fill="url(#moonRayGrad)" opacity="0.62" className="animate-moonray-drift" />
        <polygon points="334,0 388,0 448,314 274,314" fill="url(#moonRayGrad)" opacity="0.82" className="animate-moonray-drift" style={{ animationDelay: '-4.2s' }} />

        {/* Foreground Silhouetted Forest Canopy Pillars */}
        <g fill="#020c09">
          <path d="M0,0 L86,0 C74,56 64,124 68,205 C71,254 88,292 108,324 L0,336 Z" opacity="0.96" />
          <path d="M44,12 C112,56 178,66 248,18 C272,2 284,0 284,0 L42,0 Z" opacity="0.86" />
          <path d="M0,78 C48,88 86,120 112,158 C92,162 66,144 36,126 L0,122 Z" opacity="0.72" />
          <path d="M800,0 L712,0 C724,62 732,134 726,216 C722,262 706,294 688,324 L800,336 Z" opacity="0.96" />
          <path d="M754,10 C686,58 618,62 552,14 C534,0 520,0 520,0 L756,0 Z" opacity="0.86" />
          <path d="M800,82 C754,94 714,122 688,160 C708,164 734,146 764,128 L800,124 Z" opacity="0.72" />
        </g>

        {/* Subtle Forest Moss Highlights on Framing Branches */}
        <g fill="#15803d" opacity="0.48">
          <path d="M72,20 C114,48 164,54 222,22 C176,34 128,28 84,8 Z" />
          <path d="M728,18 C684,48 634,50 578,18 C624,30 672,26 716,6 Z" />
          <path d="M48,162 C64,186 64,220 56,248 C50,218 46,190 48,162 Z" />
          <path d="M746,166 C730,192 730,224 738,252 C744,222 748,194 746,166 Z" />
        </g>

        {/* Lightweight Firefly Bokeh */}
        {FIREFLIES.map((dot, idx) => (
          <g
            key={`firefly-${idx}`}
            opacity={dot.o}
            className="animate-firefly-twinkle"
            style={{
              animationDuration: `${3.2 + (idx % 5) * 0.65}s`,
              animationDelay: `${-(idx * 0.7)}s`,
            }}
          >
            <circle cx={dot.x} cy={dot.y} r={dot.glow} fill={dot.color} opacity="0.14" />
            <circle cx={dot.x} cy={dot.y} r={dot.r} fill={dot.color} />
          </g>
        ))}

        {/* ================= 2. STONE STAGE PEDESTAL & FLOOR MIST ================= */}
        <g>
          <polygon
            points="16,336 104,302 696,302 784,336 760,358 40,358"
            fill="url(#stoneTopGrad)"
            stroke="rgba(110, 231, 183, 0.24)"
            strokeWidth="1"
          />

          <ellipse cx="385" cy="314" rx="295" ry="20" fill="url(#stageFloorMistGrad)" />

          <polygon
            points="24,344 120,336 244,346 392,340 554,346 686,336 774,344 800,420 0,420"
            fill="url(#stoneCliffGrad)"
          />
          <polygon points="168,342 268,348 232,386 144,376" fill="rgba(110, 231, 183, 0.06)" />
          <polygon points="396,341 498,346 472,390 382,384" fill="rgba(110, 231, 183, 0.05)" />
          <polygon points="562,345 668,338 648,386 544,380" fill="rgba(110, 231, 183, 0.06)" />

          <path
            d="M28,342 Q64,328 104,339 Q142,331 182,344 Q146,360 98,356 Q56,360 28,342 Z"
            fill="url(#mossCrestGrad)"
            opacity="0.82"
          />
          <path
            d="M254,343 Q306,335 358,344 Q404,336 452,344 Q404,354 352,352 Q296,356 254,343 Z"
            fill="url(#mossCrestGrad)"
            opacity="0.72"
          />
          <path
            d="M608,343 Q652,330 698,340 Q742,331 774,343 Q740,360 692,356 Q646,358 608,343 Z"
            fill="url(#mossCrestGrad)"
            opacity="0.82"
          />
          <path d="M0,360 C46,354 88,376 116,420 L0,420 Z" fill="#020a07" />
          <path d="M800,360 C754,354 712,376 684,420 L800,420 Z" fill="#020a07" />
        </g>
      </svg>

      {/* LAYER 2 (z-10): High-Contrast Showroom Backdrop, Horizon Sweep & Marquee / Active Format Lockup BEHIND Speakers */}
      <div
        aria-hidden="true"
        data-testid="stage-backdrop-marquee"
        data-backdrop-mode={isPlaying ? 'playing-format' : 'idle-marquee'}
        data-active-format={spatialMode}
        className="pointer-events-none absolute inset-0 z-10 overflow-hidden"
      >
        {/* Accent #1: Dark translucent spotlight backdrop behind center arch so text pops clearly */}
        <div
          className="absolute left-[44.25%] top-[36%] -translate-x-1/2 -translate-y-1/2 w-[50%] h-[60%] rounded-full transition-opacity duration-500"
          style={{
            background: isPlaying
              ? 'radial-gradient(ellipse at center, rgba(2, 10, 18, 0.74) 0%, rgba(4, 18, 24, 0.42) 50%, rgba(2, 12, 14, 0) 80%)'
              : 'radial-gradient(ellipse at center, rgba(2, 10, 16, 0.62) 0%, rgba(4, 18, 22, 0.34) 48%, rgba(2, 12, 14, 0) 78%)',
          }}
        />

        {/* Accent #2: Subtle luminous stage horizon line & traveling shimmer beam behind Center/DVD deck */}
        <div className="absolute left-[10%] right-[10%] top-[69.5%] h-[1.5px] overflow-hidden rounded-full bg-gradient-to-r from-transparent via-cyan-300/45 to-transparent">
          {!isPlaying && (
            <div className="animate-stage-horizon-sweep w-[34%] h-full bg-gradient-to-r from-transparent via-emerald-200/90 to-transparent shadow-[0_0_10px_rgba(56,189,248,0.85)]" />
          )}
        </div>

        {/* Accent #3: Permanently readable etched setup model header centered over the moonlit arch */}
        <div className="absolute left-[44.25%] top-[4.8%] -translate-x-1/2 flex flex-col items-center whitespace-nowrap">
          <span
            className="font-mono font-semibold uppercase text-[clamp(0.36rem,0.86vw,0.62rem)] tracking-[0.22em] text-cyan-200/90"
            style={{ textShadow: '0 0 12px rgba(56, 189, 248, 0.65), 0 1px 6px rgba(0, 0, 0, 0.95)' }}
          >
            SAMSUNG HT-F453RK/XL · 5.1
          </span>
          <span className="mt-0.5 w-20 sm:w-28 h-[1px] bg-gradient-to-r from-transparent via-emerald-300/65 to-transparent" />
        </div>

        {/* Centered zero-clip band between FL & FR tallboy towers */}
        <div className="stage-marquee-mask absolute inset-x-0 top-[11%] bottom-[37%]">
          {isPlaying ? (
            <div
              key={`format-lockup-${spatialMode}`}
              data-testid="stage-playing-format"
              className="animate-stage-format-settle absolute left-[44.25%] inset-y-0 w-[34%] flex flex-col items-center justify-center text-center"
            >
              <span
                className={`font-mono font-semibold uppercase leading-none select-none whitespace-nowrap text-[clamp(0.34rem,0.78vw,0.58rem)] tracking-[0.22em] mb-1 ${activeFormatLockup.accentColorClass}`}
                style={{ textShadow: '0 1px 6px rgba(0, 0, 0, 0.95)' }}
              >
                {activeFormatLockup.prefix}
              </span>
              <span
                className={`font-display font-extrabold uppercase leading-none select-none whitespace-nowrap text-[clamp(0.95rem,2.75vw,2.15rem)] tracking-[0.14em] ${activeFormatLockup.textColorClass}`}
                style={{ filter: activeFormatLockup.glowStyle }}
              >
                {activeFormatLockup.code}
              </span>
              <span
                className={`mt-1 sm:mt-1.5 font-display font-bold uppercase leading-none select-none whitespace-nowrap text-[clamp(0.42rem,1.08vw,0.82rem)] tracking-[0.16em] ${activeFormatLockup.accentColorClass}`}
                style={{ filter: activeFormatLockup.glowStyle }}
              >
                {activeFormatLockup.brandTitle}
              </span>
              <span
                className={`mt-1.5 w-14 sm:w-20 h-[1px] bg-gradient-to-r from-transparent ${activeFormatLockup.dividerClass} to-transparent`}
              />
              <span
                className="mt-1 font-mono font-semibold uppercase select-none whitespace-nowrap text-[clamp(0.28rem,0.64vw,0.5rem)] tracking-[0.11em] sm:tracking-[0.16em] text-emerald-100/90"
                style={{ textShadow: '0 1px 5px rgba(0, 0, 0, 0.95)' }}
              >
                {activeFormatLockup.spec}
              </span>
            </div>
          ) : (
            STAGE_BACKDROP_ITEMS.map((item, idx) => (
              <div
                key={item.id}
                data-marquee-primary={idx === 0 ? 'true' : undefined}
                className="animate-stage-marquee absolute left-[44.25%] inset-y-0 w-[34%] flex flex-col items-center justify-center text-center"
                style={{ animationDelay: `${idx * 3.2}s` }}
              >
                {item.headlineTop && (
                  <span
                    className={`font-display font-bold uppercase leading-none select-none whitespace-nowrap text-[clamp(0.5rem,1.25vw,0.92rem)] tracking-[0.18em] mb-0.5 sm:mb-1 ${item.textColorClass}`}
                    style={{ filter: item.glowStyle }}
                  >
                    {item.headlineTop}
                  </span>
                )}
                <span
                  className={`font-display font-extrabold uppercase leading-none select-none whitespace-nowrap ${item.textColorClass} ${
                    item.isBrand
                      ? 'text-[clamp(0.9rem,2.6vw,1.95rem)] tracking-[0.18em]'
                      : 'text-[clamp(0.72rem,2.05vw,1.5rem)] tracking-[0.13em]'
                  }`}
                  style={{ filter: item.glowStyle }}
                >
                  {item.headline}
                </span>
                {item.modelTag && (
                  <span
                    className="mt-0.5 sm:mt-1 font-mono font-bold uppercase leading-none select-none whitespace-nowrap text-[clamp(0.42rem,1.02vw,0.74rem)] tracking-[0.16em] text-sky-200"
                    style={{ textShadow: '0 0 10px rgba(56, 189, 248, 0.78), 0 1px 6px rgba(0, 0, 0, 0.95)' }}
                  >
                    {item.modelTag}
                  </span>
                )}
                <span
                  className="mt-1 sm:mt-1.5 font-mono font-semibold uppercase select-none whitespace-nowrap text-[clamp(0.28rem,0.68vw,0.52rem)] tracking-[0.11em] sm:tracking-[0.18em] text-emerald-100/90"
                  style={{ textShadow: '0 1px 5px rgba(0, 0, 0, 0.95)' }}
                >
                  {item.subtitle}
                </span>
              </div>
            ))
          )}
        </div>
      </div>

      {/* LAYER 3 (z-20): Interactive Samsung 5.1 Speakers & Ivy Subwoofer in FRONT of Marquee */}
      <svg
        viewBox="0 0 800 420"
        preserveAspectRatio="xMidYMid meet"
        className="absolute inset-0 z-20 w-full h-full block pointer-events-none"
        aria-hidden="true"
      >
        {/* Ground Contact Shadows */}
        <ellipse cx="70" cy="316" rx="30" ry="5" fill="rgba(0,0,0,0.72)" />
        <ellipse cx="179" cy="318" rx="40" ry="6.5" fill="rgba(0,0,0,0.78)" />
        <ellipse cx="354" cy="316" rx="112" ry="6" fill="rgba(0,0,0,0.76)" />
        <ellipse cx="527" cy="318" rx="40" ry="6.5" fill="rgba(0,0,0,0.78)" />
        <ellipse cx="630" cy="325" rx="52" ry="7.5" fill="rgba(0,0,0,0.8)" />
        <ellipse cx="730" cy="316" rx="30" ry="5" fill="rgba(0,0,0,0.72)" />

        {/* ================= 3. SL: SAMSUNG HT-F453RK/XL SURROUND LEFT SATELLITE ================= */}
        <g>
          {/* Backlight halo glowing behind satellite speaker (zero arc lines!) */}
          <g
            ref={(el) => {
              ringRefs.current.waveAura.SL = el;
            }}
            data-speaker-aura="SL"
            pointerEvents="none"
            style={{ ...GPU_CENTER_STYLE, opacity: 0 }}
          >
            <ellipse cx="70" cy="279" rx="52" ry="56" fill="url(#backGlowVioletGrad)" />
            <ellipse cx="70" cy="314" rx="42" ry="12" fill="url(#backGlowVioletGrad)" opacity="0.72" />
          </g>

          {/* Subtle micro-shake cabinet wrapper */}
          <g
            ref={(el) => {
              ringRefs.current.speakerCabinet.SL = el;
            }}
            data-speaker-cabinet="SL"
            style={isAudioActive ? { willChange: 'transform' } : undefined}
          >
            {/* Compact angled base stand */}
            <ellipse cx="70" cy="310" rx="22" ry="5" fill="url(#samsungBaseGrad)" stroke="#334155" strokeWidth="0.7" />
            <rect x="65" y="302" width="10" height="8" rx="1.5" fill="url(#samsungStemGrad)" />

            {/* Glossy piano-black compact satellite housing */}
            <polygon points="48,250 58,243 96,243 92,250" fill="url(#cabinetTopGrad)" />
            <polygon points="92,250 96,243 96,296 92,304" fill="url(#cabinetBevelRightGrad)" />
            <rect
              x="48"
              y="250"
              width="44"
              height="54"
              rx="4"
              fill="url(#pianoBlackGrad)"
              stroke={selectedChannel === 'SL' || activeSweepChannel === 'SL' ? '#c084fc' : '#334155'}
              strokeWidth={selectedChannel === 'SL' || activeSweepChannel === 'SL' ? 1.5 : 0.9}
            />
            {/* Glossy dark acoustic mesh grille inset */}
            <rect x="52" y="254" width="36" height="46" rx="2.5" fill="url(#meshOverlayGrad)" stroke="rgba(148,163,184,0.16)" strokeWidth="0.6" />
            {/* Silver accent badge line */}
            <line x1="63" y1="296" x2="77" y2="296" stroke="rgba(203,213,225,0.45)" strokeWidth="0.8" />

            {/* Static mini tweeter */}
            <circle cx="70" cy="262" r="3.6" fill="#080d10" stroke="#475569" strokeWidth="0.7" />
            <g ref={(el) => { ringRefs.current.auxGlow.SL = el; }} pointerEvents="none" style={{ opacity: 0 }}>
              <circle cx="70" cy="262" r="5" fill="url(#innerConeVioletGlow)" />
              <circle cx="70" cy="262" r="1.8" fill="#f3e8ff" />
            </g>

            {/* Static main driver & ring (lights up by opacity ONLY, never changes size!) */}
            <circle cx="70" cy="279" r="13" fill="url(#wooferConeGrad)" stroke="#334155" strokeWidth="1" />
            <circle
              ref={(el) => { ringRefs.current.coreGlow.SL = el; }}
              cx="70" cy="279" r="12" fill="url(#innerConeVioletGlow)" pointerEvents="none" style={{ opacity: 0 }}
            />
            <circle
              ref={(el) => { ringRefs.current.coreRing.SL = el; }}
              data-speaker-ring="SL"
              cx="70" cy="279" r="10.2" fill="none"
              stroke={byId.SL?.muted ? '#475569' : '#c084fc'}
              strokeWidth="1.9"
              style={{ opacity: byId.SL?.muted ? 0.16 : 0.36 }}
            />
            <g ref={(el) => { ringRefs.current.driverCone.SL = el; }} data-speaker-cone="SL">
              <circle cx="70" cy="279" r="4.6" fill="#0a1014" stroke="#475569" strokeWidth="0.7" />
              <circle cx="70" cy="279" r="1.7" fill={byId.SL?.muted ? '#334155' : '#e9d5ff'} opacity={byId.SL?.muted ? 0.2 : 0.55} />
            </g>
          </g>
        </g>

        {/* ================= 4. FL: SAMSUNG HT-F453RK/XL FRONT LEFT TALLBOY ================= */}
        <g>
          {/* Backlight halo glowing behind tallboy speaker (zero arc lines!) */}
          <g
            ref={(el) => {
              ringRefs.current.waveAura.FL = el;
            }}
            data-speaker-aura="FL"
            pointerEvents="none"
            style={{ ...GPU_CENTER_STYLE, opacity: 0 }}
          >
            <ellipse cx="179" cy="148" rx="58" ry="118" fill="url(#backGlowCyanGrad)" />
            <ellipse cx="179" cy="312" rx="52" ry="14" fill="url(#backGlowCyanGrad)" opacity="0.72" />
          </g>

          {/* Subtle micro-shake tallboy cabinet wrapper */}
          <g
            ref={(el) => {
              ringRefs.current.speakerCabinet.FL = el;
            }}
            data-speaker-cabinet="FL"
            style={isAudioActive ? { willChange: 'transform' } : undefined}
          >
            {/* Sculpted glossy oval disc floor base (signature HT-F453RK tallboy!) */}
            <ellipse cx="179" cy="315" rx="34" ry="7.5" fill="#06080f" stroke="#1e293b" strokeWidth="0.8" />
            <ellipse cx="179" cy="312" rx="33" ry="6.8" fill="url(#samsungBaseGrad)" stroke="#475569" strokeWidth="0.75" />
            {/* Collar ring at base of slender pole */}
            <ellipse cx="179" cy="308" rx="10" ry="2.8" fill="#334155" />

            {/* Slender piano-black tallboy pedestal pole */}
            <rect x="172.5" y="182" width="13" height="127" rx="2" fill="url(#samsungStemGrad)" stroke="#1e293b" strokeWidth="0.7" />
            <line x1="177" y1="184" x2="177" y2="306" stroke="rgba(186,230,253,0.18)" strokeWidth="0.9" />

            {/* Slim glossy upper tallboy head */}
            <polygon points="159,56 170,49 208,49 199,56" fill="url(#cabinetTopGrad)" />
            <polygon points="199,56 208,49 208,178 199,186" fill="url(#cabinetBevelRightGrad)" />
            <rect
              x="159"
              y="56"
              width="40"
              height="130"
              rx="4"
              fill="url(#pianoBlackGrad)"
              stroke={selectedChannel === 'FL' || activeSweepChannel === 'FL' ? '#00f0ff' : '#334155'}
              strokeWidth={selectedChannel === 'FL' || activeSweepChannel === 'FL' ? 1.6 : 0.9}
            />
            {/* Dark fine metallic grille face */}
            <rect x="163" y="61" width="32" height="120" rx="2.5" fill="url(#meshOverlayGrad)" stroke="rgba(148,163,184,0.16)" strokeWidth="0.6" />
            {/* Subtle silver bottom brand stripe */}
            <line x1="171" y1="176" x2="187" y2="176" stroke="rgba(226,232,240,0.48)" strokeWidth="0.9" />

            {/* Static tweeter + dual midrange drivers */}
            <circle cx="179" cy="76" r="5" fill="#080d10" stroke="#475569" strokeWidth="0.75" />
            <circle cx="179" cy="112" r="14.5" fill="url(#wooferConeGrad)" stroke="#334155" strokeWidth="1.1" />
            <circle cx="179" cy="150" r="13.5" fill="url(#wooferConeGrad)" stroke="#334155" strokeWidth="1" />
            <circle cx="179" cy="150" r="4.6" fill="#090e11" stroke="#475569" strokeWidth="0.7" />

            {/* Synced stationary LED glow on tweeter & lower driver (opacity only!) */}
            <g ref={(el) => { ringRefs.current.auxGlow.FL = el; }} pointerEvents="none" style={{ opacity: 0 }}>
              <circle cx="179" cy="76" r="7" fill="url(#innerConeCyanGlow)" />
              <circle cx="179" cy="76" r="2.1" fill="#e0f2fe" />
              <circle cx="179" cy="150" r="12" fill="url(#innerConeCyanGlow)" opacity="0.68" />
              <circle cx="179" cy="150" r="10.2" fill="none" stroke="#00f0ff" strokeWidth="1.2" opacity="0.8" />
            </g>

            {/* Primary driver stationary glow & ring (lights up on sound, zero size pulse!) */}
            <circle
              ref={(el) => { ringRefs.current.coreGlow.FL = el; }}
              cx="179" cy="112" r="13.5" fill="url(#innerConeCyanGlow)" pointerEvents="none" style={{ opacity: 0 }}
            />
            <circle
              ref={(el) => { ringRefs.current.coreRing.FL = el; }}
              data-speaker-ring="FL"
              cx="179" cy="112" r="11.4" fill="none"
              stroke={byId.FL?.muted ? '#475569' : '#00f0ff'}
              strokeWidth="2.0"
              style={{ opacity: byId.FL?.muted ? 0.16 : 0.38 }}
            />
            <g ref={(el) => { ringRefs.current.driverCone.FL = el; }} data-speaker-cone="FL">
              <circle cx="179" cy="112" r="5.2" fill="#090e11" stroke="#475569" strokeWidth="0.8" />
              <circle cx="179" cy="112" r="2.2" fill={byId.FL?.muted ? '#334155' : '#bae6fd'} opacity={byId.FL?.muted ? 0.2 : 0.56} />
            </g>
          </g>
        </g>

        {/* ================= 5. C: SAMSUNG HT-F453RK/XL CENTER SPEAKER + DVD/AV RECEIVER PLAYER ================= */}
        <g>
          {/* Backlight halo glowing behind Center speaker (zero arc lines!) */}
          <g
            ref={(el) => {
              ringRefs.current.waveAura.C = el;
            }}
            data-speaker-aura="C"
            pointerEvents="none"
            style={{ ...GPU_CENTER_STYLE, opacity: 0 }}
          >
            <ellipse cx="354" cy="257" rx="92" ry="44" fill="url(#backGlowAmberGrad)" />
          </g>

          {/* ---- Samsung HT-F453RK/XL Glossy DVD / AV Receiver Player Deck ---- */}
          <g data-testid="samsung-player-deck">
            {/* Soft underside feet */}
            <rect x="260" y="311" width="14" height="4" rx="1" fill="#04060b" />
            <rect x="434" y="311" width="14" height="4" rx="1" fill="#04060b" />
            {/* Sleek brushed top bevel */}
            <polygon points="248,284 260,277 448,277 460,284" fill="url(#cabinetTopGrad)" />
            {/* Piano-black low-profile player chassis */}
            <rect
              x="248"
              y="284"
              width="212"
              height="28"
              rx="2.5"
              fill="url(#avDeckFrontGrad)"
              stroke="#334155"
              strokeWidth="0.9"
            />
            {/* Brushed silver top trim line */}
            <line x1="250" y1="285.5" x2="458" y2="285.5" stroke="rgba(226,232,240,0.34)" strokeWidth="0.8" />
            {/* Left DVD optical tray slot */}
            <rect x="260" y="291" width="70" height="8" rx="1" fill="#04070d" stroke="#283548" strokeWidth="0.7" />
            <line x1="266" y1="295" x2="324" y2="295" stroke="rgba(148,163,184,0.28)" strokeWidth="0.7" />
            {/* Micro Samsung-style silver badge text bar */}
            <rect x="284" y="303" width="22" height="2" rx="1" fill="rgba(226,232,240,0.5)" />

            {/* Center cyan-blue VFD digital display window */}
            <rect x="338" y="290" width="56" height="14" rx="1.5" fill="#030711" stroke="#1e293b" strokeWidth="0.8" />
            <rect
              x="340"
              y="292"
              width="52"
              height="10"
              rx="1"
              fill={isAudioActive ? 'rgba(56, 189, 248, 0.2)' : 'rgba(56, 189, 248, 0.08)'}
            />
            <text
              x="366"
              y="300"
              textAnchor="middle"
              fill={isAudioActive ? '#7dd3fc' : '#38bdf8'}
              fontSize="7"
              fontFamily="JetBrains Mono, monospace"
              fontWeight="600"
              letterSpacing="0.8"
            >
              {isAudioActive ? '5.1 ON' : 'DVD 5.1'}
            </text>

            {/* Right: Signature HT-F453RK USB Port + Dual Karaoke Mic Jacks + Touch Controls */}
            <rect x="404" y="293" width="11" height="5" rx="0.8" fill="#020509" stroke="#475569" strokeWidth="0.6" />
            <circle cx="424" cy="296" r="2.2" fill="#020509" stroke="#64748b" strokeWidth="0.65" />
            <circle cx="432" cy="296" r="2.2" fill="#020509" stroke="#64748b" strokeWidth="0.65" />
            {/* Tiny touch dots & standby LED */}
            <circle cx="442" cy="296" r="1.1" fill="#94a3b8" opacity="0.65" />
            <circle cx="450" cy="296" r="1.6" fill={isAudioActive ? '#38bdf8' : '#ef4444'} opacity={isAudioActive ? 0.95 : 0.72} />
            <text x="409.5" y="305" textAnchor="middle" fill="#64748b" fontSize="4.2" fontFamily="JetBrains Mono, monospace">USB</text>
            <text x="428" y="305" textAnchor="middle" fill="#64748b" fontSize="4.2" fontFamily="JetBrains Mono, monospace">MIC</text>
          </g>

          {/* Subtle micro-shake Center bar cabinet wrapper */}
          <g
            ref={(el) => {
              ringRefs.current.speakerCabinet.C = el;
            }}
            data-speaker-cabinet="C"
            style={isAudioActive ? { willChange: 'transform' } : undefined}
          >
            {/* Sleek horizontal glossy black Samsung Center speaker */}
            <polygon points="286,241 296,234 412,234 422,241" fill="url(#cabinetTopGrad)" />
            <rect
              x="286"
              y="241"
              width="136"
              height="33"
              rx="4"
              fill="url(#pianoBlackGrad)"
              stroke={selectedChannel === 'C' || activeSweepChannel === 'C' ? '#fbbf24' : '#334155'}
              strokeWidth={selectedChannel === 'C' || activeSweepChannel === 'C' ? 1.6 : 0.9}
            />
            <rect x="292" y="245" width="124" height="25" rx="2.5" fill="url(#meshOverlayGrad)" stroke="rgba(148,163,184,0.16)" strokeWidth="0.6" />

            {/* Static side dialogue cones + center cone */}
            <circle cx="314" cy="257.5" r="10.2" fill="url(#wooferConeGrad)" stroke="#334155" strokeWidth="1" />
            <circle cx="314" cy="257.5" r="3.4" fill="#090e11" stroke="#475569" strokeWidth="0.6" />
            <circle cx="394" cy="257.5" r="10.2" fill="url(#wooferConeGrad)" stroke="#334155" strokeWidth="1" />
            <circle cx="394" cy="257.5" r="3.4" fill="#090e11" stroke="#475569" strokeWidth="0.6" />
            <circle cx="354" cy="257.5" r="11.5" fill="url(#wooferConeGrad)" stroke="#334155" strokeWidth="1.1" />

            {/* Synced stationary amber glow on side cones */}
            <g ref={(el) => { ringRefs.current.auxGlow.C = el; }} pointerEvents="none" style={{ opacity: 0 }}>
              <circle cx="314" cy="257.5" r="9.4" fill="url(#innerConeAmberGlow)" opacity="0.68" />
              <circle cx="314" cy="257.5" r="7.8" fill="none" stroke="#fbbf24" strokeWidth="1.1" opacity="0.8" />
              <circle cx="394" cy="257.5" r="9.4" fill="url(#innerConeAmberGlow)" opacity="0.68" />
              <circle cx="394" cy="257.5" r="7.8" fill="none" stroke="#fbbf24" strokeWidth="1.1" opacity="0.8" />
            </g>

            {/* Primary center ring & glow (opacity only, zero size pulse!) */}
            <circle
              ref={(el) => { ringRefs.current.coreGlow.C = el; }}
              cx="354" cy="257.5" r="10.8" fill="url(#innerConeAmberGlow)" pointerEvents="none" style={{ opacity: 0 }}
            />
            <circle
              ref={(el) => { ringRefs.current.coreRing.C = el; }}
              data-speaker-ring="C"
              cx="354" cy="257.5" r="9.2" fill="none"
              stroke={byId.C?.muted ? '#475569' : '#fbbf24'}
              strokeWidth="1.9"
              style={{ opacity: byId.C?.muted ? 0.16 : 0.38 }}
            />
            <g ref={(el) => { ringRefs.current.driverCone.C = el; }} data-speaker-cone="C">
              <circle cx="354" cy="257.5" r="4.2" fill="#090e11" stroke="#475569" strokeWidth="0.7" />
              <circle cx="354" cy="257.5" r="1.8" fill={byId.C?.muted ? '#334155' : '#fef3c7'} opacity={byId.C?.muted ? 0.2 : 0.56} />
            </g>
          </g>
        </g>

        {/* ================= 6. FR: SAMSUNG HT-F453RK/XL FRONT RIGHT TALLBOY ================= */}
        <g>
          {/* Backlight halo glowing behind tallboy speaker (zero arc lines!) */}
          <g
            ref={(el) => {
              ringRefs.current.waveAura.FR = el;
            }}
            data-speaker-aura="FR"
            pointerEvents="none"
            style={{ ...GPU_CENTER_STYLE, opacity: 0 }}
          >
            <ellipse cx="527" cy="148" rx="58" ry="118" fill="url(#backGlowCyanGrad)" />
            <ellipse cx="527" cy="312" rx="52" ry="14" fill="url(#backGlowCyanGrad)" opacity="0.72" />
          </g>

          {/* Subtle micro-shake tallboy cabinet wrapper */}
          <g
            ref={(el) => {
              ringRefs.current.speakerCabinet.FR = el;
            }}
            data-speaker-cabinet="FR"
            style={isAudioActive ? { willChange: 'transform' } : undefined}
          >
            {/* Sculpted glossy oval disc floor base */}
            <ellipse cx="527" cy="315" rx="34" ry="7.5" fill="#06080f" stroke="#1e293b" strokeWidth="0.8" />
            <ellipse cx="527" cy="312" rx="33" ry="6.8" fill="url(#samsungBaseGrad)" stroke="#475569" strokeWidth="0.75" />
            <ellipse cx="527" cy="308" rx="10" ry="2.8" fill="#334155" />

            {/* Slender piano-black tallboy pedestal pole */}
            <rect x="520.5" y="182" width="13" height="127" rx="2" fill="url(#samsungStemGrad)" stroke="#1e293b" strokeWidth="0.7" />
            <line x1="529" y1="184" x2="529" y2="306" stroke="rgba(186,230,253,0.18)" strokeWidth="0.9" />

            {/* Slim glossy upper tallboy head */}
            <polygon points="507,56 498,49 536,49 547,56" fill="url(#cabinetTopGrad)" />
            <polygon points="498,49 507,56 507,186 498,178" fill="url(#cabinetBevelLeftGrad)" />
            <rect
              x="507"
              y="56"
              width="40"
              height="130"
              rx="4"
              fill="url(#pianoBlackGrad)"
              stroke={selectedChannel === 'FR' || activeSweepChannel === 'FR' ? '#00f0ff' : '#334155'}
              strokeWidth={selectedChannel === 'FR' || activeSweepChannel === 'FR' ? 1.6 : 0.9}
            />
            <rect x="511" y="61" width="32" height="120" rx="2.5" fill="url(#meshOverlayGrad)" stroke="rgba(148,163,184,0.16)" strokeWidth="0.6" />
            <line x1="519" y1="176" x2="535" y2="176" stroke="rgba(226,232,240,0.48)" strokeWidth="0.9" />

            {/* Static tweeter + dual midrange drivers */}
            <circle cx="527" cy="76" r="5" fill="#080d10" stroke="#475569" strokeWidth="0.75" />
            <circle cx="527" cy="112" r="14.5" fill="url(#wooferConeGrad)" stroke="#334155" strokeWidth="1.1" />
            <circle cx="527" cy="150" r="13.5" fill="url(#wooferConeGrad)" stroke="#334155" strokeWidth="1" />
            <circle cx="527" cy="150" r="4.6" fill="#090e11" stroke="#475569" strokeWidth="0.7" />

            {/* Synced stationary LED glow on tweeter & lower driver */}
            <g ref={(el) => { ringRefs.current.auxGlow.FR = el; }} pointerEvents="none" style={{ opacity: 0 }}>
              <circle cx="527" cy="76" r="7" fill="url(#innerConeCyanGlow)" />
              <circle cx="527" cy="76" r="2.1" fill="#e0f2fe" />
              <circle cx="527" cy="150" r="12" fill="url(#innerConeCyanGlow)" opacity="0.68" />
              <circle cx="527" cy="150" r="10.2" fill="none" stroke="#00f0ff" strokeWidth="1.2" opacity="0.8" />
            </g>

            {/* Primary driver stationary glow & ring (opacity only!) */}
            <circle
              ref={(el) => { ringRefs.current.coreGlow.FR = el; }}
              cx="527" cy="112" r="13.5" fill="url(#innerConeCyanGlow)" pointerEvents="none" style={{ opacity: 0 }}
            />
            <circle
              ref={(el) => { ringRefs.current.coreRing.FR = el; }}
              data-speaker-ring="FR"
              cx="527" cy="112" r="11.4" fill="none"
              stroke={byId.FR?.muted ? '#475569' : '#00f0ff'}
              strokeWidth="2.0"
              style={{ opacity: byId.FR?.muted ? 0.16 : 0.38 }}
            />
            <g ref={(el) => { ringRefs.current.driverCone.FR = el; }} data-speaker-cone="FR">
              <circle cx="527" cy="112" r="5.2" fill="#090e11" stroke="#475569" strokeWidth="0.8" />
              <circle cx="527" cy="112" r="2.2" fill={byId.FR?.muted ? '#334155' : '#bae6fd'} opacity={byId.FR?.muted ? 0.2 : 0.56} />
            </g>
          </g>
        </g>

        {/* ================= 7. LFE: IVY-DRAPED SUBWOOFER CABINET (100% UNTOUCHED) ================= */}
        <g>
          {/* Luminous emerald bass aura radiating all around the subwoofer cabinet & floor */}
          <g
            ref={(el) => {
              ringRefs.current.lfeOuterGlow = el;
            }}
            data-speaker-lfe-glow="LFE"
            pointerEvents="none"
            style={{ ...GPU_CENTER_STYLE, opacity: 0 }}
          >
            <ellipse cx="624" cy="248" rx="100" ry="110" fill="url(#lfeOuterAuraGrad)" />
            <ellipse cx="626" cy="246" rx="74" ry="86" fill="url(#lfeOuterAuraGrad)" opacity="0.88" />
            <ellipse cx="630" cy="322" rx="88" ry="20" fill="url(#lfeFloorGlowGrad)" />
          </g>

          {/* Subwoofer cabinet group shakes smoothly on bass hits */}
          <g
            ref={(el) => {
              ringRefs.current.lfeCabinet = el;
            }}
            data-speaker-cabinet="LFE"
            style={isAudioActive ? { willChange: 'transform' } : undefined}
          >
            <rect x="592" y="316" width="12" height="5" rx="1.5" fill="#050809" />
            <rect x="656" y="316" width="12" height="5" rx="1.5" fill="#050809" />
            <polygon points="586,184 570,172 654,172 674,184" fill="url(#cabinetTopGrad)" />
            <polygon points="570,172 586,184 586,316 570,304" fill="url(#cabinetBevelLeftGrad)" />
            <rect
              x="586"
              y="184"
              width="88"
              height="132"
              rx="3.5"
              fill="url(#cabinetFrontGrad)"
              stroke={selectedChannel === 'LFE' || activeSweepChannel === 'LFE' ? '#34d399' : '#234237'}
              strokeWidth={selectedChannel === 'LFE' || activeSweepChannel === 'LFE' ? 1.8 : 1.1}
            />
            {/* Recessed Sub-Bass Reflex Port */}
            <circle cx="630" cy="291" r="11" fill="#020405" stroke="#1e293b" strokeWidth="1.3" />
            <circle cx="630" cy="291" r="7.2" fill="#000000" />
            <circle
              ref={(el) => {
                ringRefs.current.lfePortGlow = el;
              }}
              cx="630"
              cy="291"
              r="12"
              fill="url(#lfePortGrad)"
              pointerEvents="none"
              style={{
                ...GPU_CENTER_STYLE,
                opacity: 0,
              }}
            />

            {/* Primary High-Excursion Sub Woofer & Reactive Emerald Ring (PRESERVED EXACTLY) */}
            {isNodePulsing('LFE') && (
              <circle
                cx="630"
                cy="236"
                r="34"
                fill="none"
                stroke="#34d399"
                strokeWidth="1.4"
                className="animate-speaker-node-pulse"
                pointerEvents="none"
              />
            )}
            <g
              ref={(el) => {
                ringRefs.current.driverCone.LFE = el;
              }}
              data-speaker-cone="LFE"
              style={GPU_CENTER_STYLE}
            >
              <circle cx="630" cy="236" r="30.5" fill="url(#wooferConeGrad)" stroke="#1e293b" strokeWidth="1.7" />
              <circle cx="630" cy="236" r="26.5" fill="none" stroke="#0c1418" strokeWidth="2.4" />
              <circle
                ref={(el) => {
                  ringRefs.current.coreGlow.LFE = el;
                }}
                cx="630"
                cy="236"
                r="29"
                fill="url(#innerConeLfeGlow)"
                pointerEvents="none"
                style={{ ...GPU_CENTER_STYLE, opacity: 0 }}
              />
              <circle cx="630" cy="236" r="11" fill="#080c0f" stroke="#334155" strokeWidth="1.1" />
              <circle
                ref={(el) => {
                  ringRefs.current.coreRing.LFE = el;
                }}
                data-speaker-ring="LFE"
                cx="630"
                cy="236"
                r="22.5"
                fill="none"
                stroke={byId.LFE?.muted ? '#475569' : '#34d399'}
                strokeWidth="3.3"
                style={{
                  ...GPU_CENTER_STYLE,
                  opacity: byId.LFE?.muted ? 0.2 : 0.68,
                }}
              />
            </g>

            {/* Natural Lush Forest Ivy Accents */}
            <g opacity="0.94">
              <path
                d="M576,177 C594,163 632,163 668,179 M588,178 C578,200 582,228 576,258 M602,174 C598,194 606,210 595,230 M658,175 C670,194 666,220 672,244"
                fill="none"
                stroke="#166534"
                strokeWidth="1.9"
                strokeLinecap="round"
              />
              {[
                { x: 580, y: 176, rot: -28, s: 1.05 },
                { x: 595, y: 170, rot: 14, s: 1.12 },
                { x: 612, y: 172, rot: -16, s: 0.95 },
                { x: 628, y: 169, rot: 22, s: 1.08 },
                { x: 646, y: 172, rot: 36, s: 0.95 },
                { x: 664, y: 180, rot: 54, s: 0.9 },
                { x: 672, y: 196, rot: 68, s: 0.85 },
                { x: 668, y: 214, rot: 48, s: 0.82 },
                { x: 582, y: 194, rot: -64, s: 1.0 },
                { x: 593, y: 187, rot: 24, s: 0.9 },
                { x: 579, y: 214, rot: -48, s: 0.95 },
                { x: 596, y: 205, rot: 18, s: 0.86 },
                { x: 580, y: 234, rot: -58, s: 0.9 },
                { x: 577, y: 252, rot: -40, s: 0.82 },
                { x: 591, y: 222, rot: 30, s: 0.78 },
              ].map((leaf, i) => (
                <path
                  key={`ivy-leaf-${i}`}
                  d="M0,-6 C4.2,-5.5 7,-1.5 0,7 C-7,-1.5 -4.2,-5.5 0,-6 Z"
                  transform={`translate(${leaf.x}, ${leaf.y}) rotate(${leaf.rot}) scale(${leaf.s})`}
                  fill="url(#ivyLeafGrad)"
                  stroke="#052e16"
                  strokeWidth="0.6"
                />
              ))}
            </g>
          </g>
        </g>

        {/* ================= 8. SR: SAMSUNG HT-F453RK/XL SURROUND RIGHT SATELLITE ================= */}
        <g>
          {/* Backlight halo glowing behind satellite speaker (zero arc lines!) */}
          <g
            ref={(el) => {
              ringRefs.current.waveAura.SR = el;
            }}
            data-speaker-aura="SR"
            pointerEvents="none"
            style={{ ...GPU_CENTER_STYLE, opacity: 0 }}
          >
            <ellipse cx="730" cy="279" rx="52" ry="56" fill="url(#backGlowVioletGrad)" />
            <ellipse cx="730" cy="314" rx="42" ry="12" fill="url(#backGlowVioletGrad)" opacity="0.72" />
          </g>

          {/* Subtle micro-shake cabinet wrapper */}
          <g
            ref={(el) => {
              ringRefs.current.speakerCabinet.SR = el;
            }}
            data-speaker-cabinet="SR"
            style={isAudioActive ? { willChange: 'transform' } : undefined}
          >
            {/* Compact angled base stand */}
            <ellipse cx="730" cy="310" rx="22" ry="5" fill="url(#samsungBaseGrad)" stroke="#334155" strokeWidth="0.7" />
            <rect x="725" y="302" width="10" height="8" rx="1.5" fill="url(#samsungStemGrad)" />

            {/* Glossy piano-black compact satellite housing */}
            <polygon points="708,250 704,243 742,243 752,250" fill="url(#cabinetTopGrad)" />
            <polygon points="704,243 708,250 708,304 704,296" fill="url(#cabinetBevelLeftGrad)" />
            <rect
              x="708"
              y="250"
              width="44"
              height="54"
              rx="4"
              fill="url(#pianoBlackGrad)"
              stroke={selectedChannel === 'SR' || activeSweepChannel === 'SR' ? '#c084fc' : '#334155'}
              strokeWidth={selectedChannel === 'SR' || activeSweepChannel === 'SR' ? 1.5 : 0.9}
            />
            <rect x="712" y="254" width="36" height="46" rx="2.5" fill="url(#meshOverlayGrad)" stroke="rgba(148,163,184,0.16)" strokeWidth="0.6" />
            <line x1="723" y1="296" x2="737" y2="296" stroke="rgba(203,213,225,0.45)" strokeWidth="0.8" />

            {/* Static mini tweeter */}
            <circle cx="730" cy="262" r="3.6" fill="#080d10" stroke="#475569" strokeWidth="0.7" />
            <g ref={(el) => { ringRefs.current.auxGlow.SR = el; }} pointerEvents="none" style={{ opacity: 0 }}>
              <circle cx="730" cy="262" r="5" fill="url(#innerConeVioletGlow)" />
              <circle cx="730" cy="262" r="1.8" fill="#f3e8ff" />
            </g>

            {/* Static main driver & ring (opacity only!) */}
            <circle cx="730" cy="279" r="13" fill="url(#wooferConeGrad)" stroke="#334155" strokeWidth="1" />
            <circle
              ref={(el) => { ringRefs.current.coreGlow.SR = el; }}
              cx="730" cy="279" r="12" fill="url(#innerConeVioletGlow)" pointerEvents="none" style={{ opacity: 0 }}
            />
            <circle
              ref={(el) => { ringRefs.current.coreRing.SR = el; }}
              data-speaker-ring="SR"
              cx="730" cy="279" r="10.2" fill="none"
              stroke={byId.SR?.muted ? '#475569' : '#c084fc'}
              strokeWidth="1.9"
              style={{ opacity: byId.SR?.muted ? 0.16 : 0.36 }}
            />
            <g ref={(el) => { ringRefs.current.driverCone.SR = el; }} data-speaker-cone="SR">
              <circle cx="730" cy="279" r="4.6" fill="#0a1014" stroke="#475569" strokeWidth="0.7" />
              <circle cx="730" cy="279" r="1.7" fill={byId.SR?.muted ? '#334155' : '#e9d5ff'} opacity={byId.SR?.muted ? 0.2 : 0.55} />
            </g>
          </g>
        </g>
      </svg>

      {/* Accessible Speaker Interaction Hotspots (clean stage with no bottom channel name pills) */}
      {channels.map((ch) => {
        const anchor = SPEAKER_ANCHORS[ch.id];
        const isSelected = selectedChannel === ch.id;

        return (
          <button
            key={`hotspot-${ch.id}`}
            type="button"
            onClick={() => onSelectSpeaker(ch.id)}
            aria-label={`Audition ${anchor.roleTitle}`}
            aria-pressed={isSelected}
            style={{
              left: `${anchor.hitLeftPct}%`,
              top: `${anchor.hitTopPct}%`,
              width: `${anchor.hitWidthPct}%`,
              height: `${anchor.hitHeightPct}%`,
            }}
            className="absolute z-30 rounded-lg cursor-pointer bg-transparent transition-colors duration-150 hover:bg-cyan-400/[0.06] active:bg-cyan-400/[0.12] focus-visible:outline-2 focus-visible:outline-sky-300"
          />
        );
      })}
    </div>
  );
});
