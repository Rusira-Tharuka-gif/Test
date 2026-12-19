import { useCallback, useState } from 'react';
import { AnimatePresence, MotionConfig, motion } from 'motion/react';
import { BackdropStage } from './components/BackdropStage';
import { ConverterStudio } from './components/ConverterStudio';
import { SplashScreen } from './components/SplashScreen';
import { WelcomeScreen } from './components/WelcomeScreen';
import { LiquidGlassDefs } from './components/LiquidGlassButton';
import type { ExportFormat } from './utils/audioTypes';

type AppStage = 'splash' | 'welcome' | 'studio';

export default function App() {
  const [stage, setStage] = useState<AppStage>(() => {
    if (typeof window === 'undefined') return 'studio';
    const params = new URLSearchParams(window.location.search);
    if (params.get('studio') === '1') return 'studio';
    if (params.get('welcome') === '1') return 'welcome';
    if (params.get('splash') === '0') return 'studio';
    return 'splash';
  });

  const [demoRequestKey, setDemoRequestKey] = useState(() => {
    if (typeof window === 'undefined') return 0;
    const params = new URLSearchParams(window.location.search);
    return params.get('demo') === '1' ? 1 : 0;
  });

  const [initialExportFormat, setInitialExportFormat] = useState<ExportFormat>(() => {
    if (typeof window === 'undefined') return 'ac3';
    const params = new URLSearchParams(window.location.search);
    const fmt = params.get('format');
    if (fmt === '8d-51-ac3' || fmt === '8d-spatial' || fmt === 'dts' || fmt === 'flac' || fmt === 'ac3') {
      return fmt;
    }
    return 'ac3';
  });

  const handleSplashComplete = useCallback(() => {
    setStage((prev) => (prev === 'splash' ? 'welcome' : prev));
  }, []);

  const handleEnterStudio = useCallback(() => {
    setDemoRequestKey(0);
    setInitialExportFormat('ac3');
    setStage('studio');
  }, []);

  const handleLaunchWithDemo = useCallback(() => {
    setDemoRequestKey((k) => k + 1);
    setInitialExportFormat('ac3');
    setStage('studio');
  }, []);

  const handleLaunch51Rotating8D = useCallback(() => {
    setDemoRequestKey(0);
    setInitialExportFormat('8d-51-ac3');
    setStage('studio');
  }, []);

  return (
    <MotionConfig reducedMotion="user">
      <div className="relative min-h-[100dvh] w-full bg-[#03070e] text-slate-100">
        <LiquidGlassDefs />
        <BackdropStage />

        <AnimatePresence mode="wait">
          {stage === 'splash' && (
            <motion.div
              key="stage-splash"
              initial={{ opacity: 1 }}
              exit={{ opacity: 0, y: -6 }}
              transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
            >
              <SplashScreen onComplete={handleSplashComplete} />
            </motion.div>
          )}

          {stage === 'welcome' && (
            <motion.div
              key="stage-welcome"
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
            >
              <WelcomeScreen
                onEnterStudio={handleEnterStudio}
                onLaunchWithDemo={handleLaunchWithDemo}
                onLaunch51Rotating8D={handleLaunch51Rotating8D}
              />
            </motion.div>
          )}

          {stage === 'studio' && (
            <motion.div
              key="stage-studio"
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 6 }}
              transition={{ duration: 0.24, ease: [0.16, 1, 0.3, 1] }}
            >
              <ConverterStudio
                demoRequestKey={demoRequestKey}
                initialExportFormat={initialExportFormat}
                onReturnWelcome={() => setStage('welcome')}
              />
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </MotionConfig>
  );
}
