import { useState } from 'react';
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';

import { Button } from '../components/Button';
import { usePointerKind } from '../device';
import { formatTrialEnd } from '../format';
import { PLANS, type Plan, TRIAL_OFFER } from '../plans';
import { lookupPreviousPurchases } from '../purchases';
import { breakpoints, colors, spacing } from '../theme';

type PaywallScreenProps = {
  onClose: () => void;
  onPurchased: () => void;
};

export function PaywallScreen({ onClose, onPurchased }: PaywallScreenProps) {
  const [pendingPlan, setPendingPlan] = useState<Plan | null>(null);
  const [restoreMessage, setRestoreMessage] = useState<string | null>(null);
  const pointer = usePointerKind();
  const { width } = useWindowDimensions();
  // Deliberate bug (README, "Deliberate bugs"): the compact breakpoint was
  // meant for small phones but 400 also catches a 393 px wide iPhone 15.
  const isCompact = width < breakpoints.compact;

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

      <Text testID="plan-hint" style={styles.muted}>
        {pointer === 'fine' ? 'Click a plan to continue' : 'Tap a plan to continue'}
      </Text>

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
          {/* Compact cards keep to two lines: the badge takes the price's place. */}
          {isCompact && plan.badge !== undefined ? (
            <Text testID={`plan-${plan.id}-badge`} style={styles.planBadge}>
              {plan.badge}
            </Text>
          ) : (
            <Text testID={`plan-${plan.id}-price`} style={styles.planPrice}>
              {plan.price}
            </Text>
          )}
          {!isCompact && plan.badge !== undefined && (
            <Text testID={`plan-${plan.id}-badge`} style={styles.planBadge}>
              {plan.badge}
            </Text>
          )}
          {plan.trial !== undefined && (
            <Text testID={`plan-${plan.id}-trial`} style={styles.planTrial}>
              {plan.trial}
            </Text>
          )}
        </Pressable>
      ))}

      <Text testID="trial-end" style={styles.muted}>
        {formatTrialEnd(TRIAL_OFFER.trial_ends_at)}
      </Text>

      <Button
        testID="restore-purchases"
        label="Restore purchases"
        variant="secondary"
        style={styles.restore}
        onPress={() => {
          setRestoreMessage(null);
          void lookupPreviousPurchases().then(setRestoreMessage);
        }}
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
  planBadge: {
    fontSize: 14,
    fontWeight: '600',
    color: colors.premium,
  },
  muted: {
    color: colors.muted,
    fontSize: 14,
  },
  // Deliberate bug (README, "Deliberate bugs"): a fixed width taken from the
  // desktop mock. Phones narrower than 464 px (440 + padding) cut the button off.
  restore: {
    alignSelf: 'flex-start',
    minWidth: 440,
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
