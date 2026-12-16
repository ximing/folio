import { useEffect, useRef } from 'react';
import { Animated, Easing } from 'react-native';
import { LoaderCircle } from 'lucide-react-native';

export function Spinner({ color }: { color: string }) {
  const value = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const animation = Animated.loop(Animated.timing(value, {
      toValue: 1, duration: 1000, easing: Easing.linear, useNativeDriver: true,
      isInteraction: false,
    }));
    animation.start();
    return () => animation.stop();
  }, [value]);
  return (
    <Animated.View
      accessible accessibilityRole="progressbar" accessibilityLabel="加载中"
      style={{ alignSelf: 'center', transform: [
        { rotate: value.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] }) },
      ] }}
    >
      <LoaderCircle size={19} color={color} />
    </Animated.View>
  );
}
