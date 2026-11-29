import { useState } from 'react';
import { StyleSheet, Text, TextInput, View } from 'react-native';

import { checkCredentials } from '../auth';
import { Button } from '../components/Button';
import { colors, spacing } from '../theme';

type LoginScreenProps = {
  onLogin: (email: string) => void;
};

export function LoginScreen({ onLogin }: LoginScreenProps) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = () => {
    const result = checkCredentials(email, password);
    if (result.ok) {
      setError(null);
      onLogin(result.email);
    } else {
      setError(result.error);
    }
  };

  return (
    <View testID="login-screen" style={styles.container}>
      <Text style={styles.title}>Sign in</Text>

      <TextInput
        testID="login-email"
        accessibilityLabel="Email"
        placeholder="Email"
        value={email}
        onChangeText={setEmail}
        autoCapitalize="none"
        autoComplete="email"
        autoCorrect={false}
        keyboardType="email-address"
        style={styles.input}
      />
      <TextInput
        testID="login-password"
        accessibilityLabel="Password"
        placeholder="Password"
        value={password}
        onChangeText={setPassword}
        secureTextEntry
        autoCapitalize="none"
        autoComplete="password"
        onSubmitEditing={handleSubmit}
        style={styles.input}
      />

      {error !== null && (
        <Text testID="login-error" accessibilityRole="alert" style={styles.error}>
          {error}
        </Text>
      )}

      <Button testID="login-submit" label="Log in" onPress={handleSubmit} />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    padding: spacing.lg,
    gap: spacing.md,
  },
  title: {
    fontSize: 28,
    fontWeight: '700',
    color: colors.text,
    marginBottom: spacing.sm,
  },
  input: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.md - 4,
    fontSize: 16,
    color: colors.text,
  },
  error: {
    color: colors.error,
    fontSize: 14,
  },
});
