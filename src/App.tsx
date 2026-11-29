import { useCallback, useState } from 'react';
import { AnimatePresence, MotionConfig, motion } from 'motion/react';
import { BackdropStage } from './components/BackdropStage';
import { ConverterStudio } from './components/ConverterStudio';
import { SplashScreen } from './components/SplashScreen';
import { WelcomeScreen } from './components/WelcomeScreen';

type AppStage = 'splash' | 'welcome' | 'studio';

export default function App() {
  const [stage, setStage] = useState<AppStage>(() => {
    if (typeof window === 'undefined') return 'splash';
    const params = new URLSearchParams(window.location.search);
    if (params.get('autostart') === '1') return 'studio';
    if (params.get('welcome') === '1') return 'welcome';
    return 'splash';
  });

  const [demoRequestKey, setDemoRequestKey] = useState(() => {
    if (typeof window === 'undefined') return 0;
    const params = new URLSearchParams(window.location.search);
    return params.get('demo') === '1' ? 1 : 0;
  });

  const handleSplashComplete = useCallback(() => {
    setStage((prev) => (prev === 'splash' ? 'welcome' : prev));
  }, []);

  const handleEnterStudio = useCallback(() => {
    setDemoRequestKey(0);
    setStage('studio');
  }, []);

  const handleLaunchWithDemo = useCallback(() => {
    setDemoRequestKey((k) => k + 1);
    setStage('studio');
  }, []);

  return (
    <MotionConfig reducedMotion="user">
      <div className="relative min-h-[100dvh] w-full bg-[#07090E] text-slate-100">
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
                onReturnWelcome={() => setStage('welcome')}
              />
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </MotionConfig>
  );
}
