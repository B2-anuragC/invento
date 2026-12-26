import type { ErrorBoundaryProps } from 'expo-router';
import { useState } from 'react';
import { ScrollView, StyleSheet, Text } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ActionButton } from '@/components/invento-ui';

/**
 * Shown instead of a screen that crashed, so one bad value does not close the
 * whole app. Saved bills and drafts are kept; Try again redraws the screen.
 */
export function AppError({ error, retry }: ErrorBoundaryProps) {
  const [retrying, setRetrying] = useState(false);
  return (
    <SafeAreaView style={styles.screen}>
      <ScrollView contentContainerStyle={styles.content}>
        <Text accessibilityRole="header" style={styles.title}>Something went wrong on this screen</Text>
        <Text style={styles.body}>Your saved bills and records are safe on this phone. Try again, or go back and check the last value you typed.</Text>
        <ActionButton title={retrying ? 'Trying again…' : 'Try again'} disabled={retrying} onPress={() => { setRetrying(true); void retry().finally(() => setRetrying(false)); }} />
        <Text selectable style={styles.detail}>Details: {error.message}</Text>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#F6F7F4' },
  content: { padding: 24, gap: 16 },
  title: { fontSize: 22, fontWeight: '800', color: '#24332A' },
  body: { fontSize: 15, lineHeight: 22, color: '#3F4A44' },
  detail: { fontSize: 12, color: '#69766E' },
});
