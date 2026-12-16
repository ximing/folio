import { RefreshControl, type RefreshControlProps } from 'react-native';
import { useTheme } from '../theme/use-theme.js';

// Forward the ScrollView's injected style and children to keep native pull gestures.
export function PullToRefresh(props: RefreshControlProps) {
  const t = useTheme();
  return (
    <RefreshControl
      accessibilityLabel={props.refreshing ? '正在刷新' : '下拉刷新'}
      accessibilityState={{ busy: props.refreshing }}
      colors={[t.accent, t.accentHover]}
      tintColor={t.accent}
      progressBackgroundColor={t.bgCard}
      {...props}
    />
  );
}
