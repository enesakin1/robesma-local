import React, {useEffect, useRef, useState, type MutableRefObject} from 'react';
import {StyleSheet, View} from 'react-native';

const BAR_COUNT = 25;

/**
 * Live voice waveform: rounded bars following the microphone level while
 * listening and a gentle ripple while idle. Pure JS counterpart of the
 * Kotlin app's VoiceWaveView.
 */
export function VoiceWave({
  active,
  levelRef,
  color,
}: {
  active: boolean;
  levelRef: MutableRefObject<number>;
  color: string;
}): React.JSX.Element {
  const [frame, setFrame] = useState(0);
  const smoothedRef = useRef(0);

  useEffect(() => {
    let raf = 0;
    let last = 0;
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      if (now - last < 33) return;
      last = now;
      const target = active ? levelRef.current : 0;
      smoothedRef.current += (target - smoothedRef.current) * (active ? 0.35 : 0.08);
      setFrame(now);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [active, levelRef]);

  const centerIndex = Math.floor(BAR_COUNT / 2);
  const speed = active ? 0.005 : 0.0022;
  const level = smoothedRef.current;

  return (
    <View style={styles.row} pointerEvents="none">
      {Array.from({length: BAR_COUNT}, (_, index) => {
        const envelope = 1 - 0.45 * (Math.abs(index - centerIndex) / Math.max(1, centerIndex));
        const wave = 0.5 + 0.5 * Math.sin(frame * speed + index * 0.6);
        const fraction = Math.min(
          1,
          (0.3 + 0.7 * Math.min(1, Math.max(0, level))) * (0.55 + 0.45 * wave) * envelope,
        );
        const height = Math.max(6, 62 * fraction);
        return (
          <View
            key={index}
            style={[
              styles.bar,
              {height, backgroundColor: color, opacity: active ? 1 : 0.55},
            ]}
          />
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    height: 72,
    gap: 5,
  },
  bar: {width: 7, borderRadius: 4},
});
