import { StyleSheet, Text, useWindowDimensions, View } from 'react-native';

import { usePointerKind } from '../device';
import { breakpoints, colors, spacing } from '../theme';

// Promotes the native app to visitors on desktop browsers. Phones already are
// the target audience of the native app, so the banner is not shown there.
// This is an intended platform difference, not a bug.
export function AppBanner() {
  const pointer = usePointerKind();
  const { width } = useWindowDimensions();

  if (pointer !== 'fine' && width < breakpoints.wide) {
    return null;
  }

  return (
    <View testID="app-banner" accessibilityRole="banner" style={styles.banner}>
      <Text style={styles.text}>Get the paritest demo app</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  banner: {
    backgroundColor: colors.primary,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.lg,
  },
  text: {
    color: colors.primaryText,
    fontSize: 14,
    fontWeight: '600',
  },
});
