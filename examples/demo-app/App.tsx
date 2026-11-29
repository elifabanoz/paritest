import { StatusBar } from 'expo-status-bar';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { AppBanner } from './src/components/AppBanner';
import { HomeScreen } from './src/screens/HomeScreen';
import { LoginScreen } from './src/screens/LoginScreen';
import { PaywallScreen } from './src/screens/PaywallScreen';
import { colors } from './src/theme';

// A tiny state-based router: the demo has three screens, so a navigation
// library would add more surface than it removes.
type Screen = 'login' | 'home' | 'paywall';

export default function App() {
  const [screen, setScreen] = useState<Screen>('login');
  const [email, setEmail] = useState<string | null>(null);
  const [isPremium, setIsPremium] = useState(false);

  const handleLogin = (userEmail: string) => {
    setEmail(userEmail);
    setScreen('home');
  };

  const handleLogout = () => {
    setEmail(null);
    setIsPremium(false);
    setScreen('login');
  };

  const handlePurchased = () => {
    setIsPremium(true);
    setScreen('home');
  };

  return (
    <View style={styles.root}>
      <StatusBar style="dark" />
      <AppBanner />
      {screen === 'login' && <LoginScreen onLogin={handleLogin} />}
      {screen === 'home' && email !== null && (
        <HomeScreen
          email={email}
          isPremium={isPremium}
          onUpgrade={() => setScreen('paywall')}
          onLogout={handleLogout}
        />
      )}
      {screen === 'paywall' && (
        <PaywallScreen onClose={() => setScreen('home')} onPurchased={handlePurchased} />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: colors.background,
    // The page itself never scrolls sideways; screens lay themselves out
    // inside the viewport.
    overflow: 'hidden',
    // A plain top inset instead of the deprecated react-native SafeAreaView
    // keeps the dependency list minimal.
    paddingTop: 48,
  },
});
