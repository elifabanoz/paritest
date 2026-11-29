import { StyleSheet, Text, View } from 'react-native';

import { Button } from '../components/Button';
import { colors, spacing } from '../theme';

type HomeScreenProps = {
  email: string;
  isPremium: boolean;
  onUpgrade: () => void;
  onLogout: () => void;
};

export function HomeScreen({ email, isPremium, onUpgrade, onLogout }: HomeScreenProps) {
  return (
    <View testID="home-screen" style={styles.container}>
      <Text testID="home-greeting" style={styles.greeting}>
        {`Welcome, ${email}`}
      </Text>

      {isPremium && (
        <View testID="premium-badge" accessibilityLabel="Premium member" style={styles.badge}>
          <Text style={styles.badgeText}>Premium</Text>
        </View>
      )}

      <Button testID="upgrade-button" label="Go Premium" onPress={onUpgrade} />
      <Button testID="logout-button" label="Log out" variant="secondary" onPress={onLogout} />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    padding: spacing.lg,
    gap: spacing.md,
  },
  greeting: {
    fontSize: 22,
    fontWeight: '600',
    color: colors.text,
  },
  badge: {
    alignSelf: 'flex-start',
    backgroundColor: colors.premium,
    borderRadius: 999,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
  },
  badgeText: {
    color: colors.primaryText,
    fontWeight: '700',
  },
});
