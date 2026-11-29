import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { Button } from '../components/Button';
import { PLANS, type Plan } from '../plans';
import { colors, spacing } from '../theme';

type PaywallScreenProps = {
  onClose: () => void;
  onPurchased: () => void;
};

export function PaywallScreen({ onClose, onPurchased }: PaywallScreenProps) {
  const [pendingPlan, setPendingPlan] = useState<Plan | null>(null);
  const [restoreMessage, setRestoreMessage] = useState<string | null>(null);

  return (
    <View testID="paywall" style={styles.container}>
      <View style={styles.header}>
        <Text style={styles.title}>Go Premium</Text>
        <Pressable
          testID="paywall-close"
          accessibilityRole="button"
          accessibilityLabel="Close paywall"
          onPress={onClose}
          hitSlop={12}
        >
          <Text style={styles.close}>Close</Text>
        </Pressable>
      </View>

      {PLANS.map((plan) => (
        <Pressable
          key={plan.id}
          testID={`plan-${plan.id}`}
          accessibilityRole="button"
          accessibilityLabel={`${plan.title} plan, ${plan.price}`}
          onPress={() => setPendingPlan(plan)}
          style={({ pressed }) => [styles.plan, pressed && styles.pressed]}
        >
          <Text style={styles.planTitle}>{plan.title}</Text>
          <Text testID={`plan-${plan.id}-price`} style={styles.planPrice}>
            {plan.price}
          </Text>
          {plan.trial !== undefined && (
            <Text testID={`plan-${plan.id}-trial`} style={styles.planTrial}>
              {plan.trial}
            </Text>
          )}
        </Pressable>
      ))}

      <Button
        testID="restore-purchases"
        label="Restore purchases"
        variant="secondary"
        onPress={() => setRestoreMessage('No previous purchases found')}
      />
      {restoreMessage !== null && (
        <Text testID="restore-result" style={styles.muted}>
          {restoreMessage}
        </Text>
      )}

      {pendingPlan !== null && (
        <SandboxPurchaseConfirm
          plan={pendingPlan}
          onCancel={() => setPendingPlan(null)}
          onConfirm={() => {
            setPendingPlan(null);
            onPurchased();
          }}
        />
      )}
    </View>
  );
}

type SandboxPurchaseConfirmProps = {
  plan: Plan;
  onCancel: () => void;
  onConfirm: () => void;
};

// An in-app overlay rather than Alert.alert: react-native-web does not
// implement Alert, and a rendered view gives every platform the same testIDs.
// No payment SDK is involved; confirming only flips local state.
function SandboxPurchaseConfirm({ plan, onCancel, onConfirm }: SandboxPurchaseConfirmProps) {
  return (
    <View testID="purchase-confirm" accessibilityViewIsModal style={styles.overlay}>
      <View style={styles.dialog}>
        <Text style={styles.dialogTitle}>Sandbox purchase</Text>
        <Text testID="purchase-confirm-message" style={styles.muted}>
          {`Confirm ${plan.title} (${plan.price}). This is a sandbox purchase; no payment is made.`}
        </Text>
        <Button testID="purchase-confirm-ok" label="Confirm" onPress={onConfirm} />
        <Button
          testID="purchase-confirm-cancel"
          label="Cancel"
          variant="secondary"
          onPress={onCancel}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    padding: spacing.lg,
    gap: spacing.md,
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  title: {
    fontSize: 26,
    fontWeight: '700',
    color: colors.text,
  },
  close: {
    fontSize: 16,
    color: colors.primary,
  },
  plan: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: 12,
    padding: spacing.md,
    gap: spacing.xs,
  },
  pressed: {
    opacity: 0.8,
  },
  planTitle: {
    fontSize: 18,
    fontWeight: '600',
    color: colors.text,
  },
  planPrice: {
    fontSize: 16,
    color: colors.text,
  },
  planTrial: {
    fontSize: 14,
    color: colors.success,
  },
  muted: {
    color: colors.muted,
    fontSize: 14,
  },
  overlay: {
    ...StyleSheet.absoluteFill,
    backgroundColor: 'rgba(0, 0, 0, 0.4)',
    justifyContent: 'center',
    padding: spacing.lg,
  },
  dialog: {
    backgroundColor: colors.surface,
    borderRadius: 14,
    padding: spacing.lg,
    gap: spacing.md,
  },
  dialogTitle: {
    fontSize: 20,
    fontWeight: '700',
    color: colors.text,
  },
});
