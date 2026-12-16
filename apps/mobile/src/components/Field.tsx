import { useState } from 'react';
import { TextInput, StyleSheet, type TextInputProps } from 'react-native';
import { useTheme } from '../theme/use-theme.js';

/** Retain platform text editing, autofill and IME while sharing our field states. */
export function Field({ style, onFocus, onBlur, ...props }: TextInputProps) {
  const t = useTheme();
  const [focused, setFocused] = useState(false);
  const boxed = Boolean(StyleSheet.flatten(style)?.borderWidth);
  return (
    <TextInput
      accessibilityLabel={props.placeholder}
      selectionColor={t.accentBorder}
      cursorColor={t.accent}
      placeholderTextColor={t.fgTertiary}
      underlineColorAndroid="transparent"
      {...props}
      style={[
        { color: t.fgPrimary, fontSize: t.type.body.fontSize },
        style,
        focused && boxed && { borderColor: t.accent, backgroundColor: t.bgCard },
        props.editable === false && { opacity: 0.55 },
      ]}
      onFocus={(event) => { setFocused(true); onFocus?.(event); }}
      onBlur={(event) => { setFocused(false); onBlur?.(event); }}
    />
  );
}
