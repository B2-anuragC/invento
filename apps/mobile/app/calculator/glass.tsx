import { useMemo, useState } from 'react';
import { BackButton } from '@/components/back-button';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { ActionButton, AppScreen } from '@/components/invento-ui';
import { formatMoney } from '@/services/format';
import { acceptDecimalInput } from '@/services/search-helpers';
import { MAX_MEASUREMENT, measurementQuantity, measurementTarget, sendMeasurement } from '@/services/measurement-handoff';

type DimensionUnit = 'in' | 'cm' | 'mm';
const unitOptions: DimensionUnit[] = ['in', 'cm', 'mm'];

export default function GlassCalculatorScreen() {
  const router = useRouter();
  const { productId, for: opener } = useLocalSearchParams<{ productId?: string; for?: string }>();
  const target = measurementTarget(opener);
  const [width, setWidth] = useState('');
  const [height, setHeight] = useState('');
  const [unit, setUnit] = useState<DimensionUnit>('in');
  const [pricePerSquareFoot, setPricePerSquareFoot] = useState('');
  // Which field last got text that is not a plain decimal ("1,5", "1.2.3"); that text is refused, not computed as 0.
  const [invalidField, setInvalidField] = useState<'width' | 'height' | 'price' | null>(null);
  const decimalSetter = (field: 'width' | 'height' | 'price', set: (value: string) => void, decimals = 3) => (value: string) => {
    const accepted = acceptDecimalInput(value, decimals);
    if (accepted === null) { setInvalidField(field); return; }
    setInvalidField((current) => (current === field ? null : current));
    set(accepted);
  };
  const invalidHint = <Text accessibilityLiveRegion="polite" style={styles.invalid}>Use digits and one dot (for example 1.5). Commas are not allowed.</Text>;

  const squareFeet = useMemo(() => {
    const widthValue = Number(width);
    const heightValue = Number(height);
    if (!Number.isFinite(widthValue) || !Number.isFinite(heightValue) || widthValue <= 0 || heightValue <= 0) return 0;
    const inchesPerUnit = unit === 'in' ? 1 : unit === 'cm' ? 1 / 2.54 : 1 / 25.4;
    return (widthValue * inchesPerUnit * heightValue * inchesPerUnit) / 144;
  }, [height, unit, width]);
  const total = squareFeet * Number(pricePerSquareFoot || 0);

  const useMeasurement = () => {
    const quantity = measurementQuantity(squareFeet);
    if (!productId || !quantity) return;
    if (router.canGoBack()) {
      // Return to the sale or purchase that opened the calculator, keeping its state.
      sendMeasurement({ target, productId, quantity });
      router.back();
    } else {
      router.replace(`/${target}/create?productId=${encodeURIComponent(productId)}&quantity=${quantity}`);
    }
  };

  return (
    <AppScreen>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <View style={styles.header}>
          <BackButton style={styles.back} />
          <View>
            <Text style={styles.title}>Glass calculator</Text>
            <Text style={styles.headerSubtitle}>QUICK MEASURE</Text>
          </View>
        </View>
        <Text style={styles.subtitle}>Enter the glass dimensions to calculate the {target} quantity in square feet.</Text>

        <View style={styles.card}>
          <Text style={styles.label}>Dimension unit</Text>
          <View accessibilityRole="radiogroup" accessibilityLabel="Dimension unit" style={styles.unitOptions}>
            {unitOptions.map((value) => (
              <Pressable key={value} accessibilityRole="radio" accessibilityLabel={value === 'in' ? 'Inches' : value === 'cm' ? 'Centimetres' : 'Millimetres'} accessibilityState={{ selected: unit === value, checked: unit === value }} onPress={() => setUnit(value)} style={[styles.unitOption, unit === value && styles.unitSelected]}>
                <Text style={[styles.unitText, unit === value && styles.unitTextSelected]}>{value}</Text>
              </Pressable>
            ))}
          </View>

          <View style={styles.dimensions}>
            <View style={styles.dimensionField}>
              <Text style={styles.label}>Width</Text>
              <TextInput accessibilityLabel="Width" value={width} onChangeText={decimalSetter('width', setWidth)} style={styles.input} placeholder="0" placeholderTextColor="#89918C" keyboardType="decimal-pad" />
            </View>
            <Text aria-hidden accessible={false} importantForAccessibility="no-hide-descendants" style={styles.multiply}>×</Text>
            <View style={styles.dimensionField}>
              <Text style={styles.label}>Height</Text>
              <TextInput accessibilityLabel="Height" value={height} onChangeText={decimalSetter('height', setHeight)} style={styles.input} placeholder="0" placeholderTextColor="#89918C" keyboardType="decimal-pad" />
            </View>
          </View>
          {invalidField === 'width' || invalidField === 'height' ? invalidHint : null}

          <View style={styles.result}>
            <Text style={styles.resultLabel}>Calculated quantity</Text>
            <Text style={styles.resultValue}>{squareFeet.toLocaleString('en-IN', { maximumFractionDigits: 3 })} sq ft</Text>
            <Text style={styles.formula}>Converted area in square inches ÷ 144</Text>
          </View>

          <Text style={styles.label}>{target === 'purchase' ? 'Buying' : 'Selling'} price per sq ft · optional</Text>
          <TextInput accessibilityLabel={`${target === 'purchase' ? 'Buying' : 'Selling'} price per square foot`} value={pricePerSquareFoot} onChangeText={decimalSetter('price', setPricePerSquareFoot, 2)} style={styles.input} placeholder="₹ 0.00" placeholderTextColor="#89918C" keyboardType="decimal-pad" />
          {invalidField === 'price' ? invalidHint : null}
          <View style={styles.estimate}>
            <Text style={styles.estimateLabel}>Estimated line total</Text>
            <Text style={styles.estimateValue}>{formatMoney(total)}</Text>
          </View>
          {productId && squareFeet > MAX_MEASUREMENT ? (
            <Text accessibilityRole="alert" style={styles.hint}>This area is too large for a bill line. Check the width, height and unit.</Text>
          ) : null}
          {productId ? (
            <ActionButton title={`Use quantity in ${target}`} onPress={useMeasurement} disabled={!measurementQuantity(squareFeet)} />
          ) : (
            <Text style={styles.hint}>Open this calculator from a square-foot product in a sale or purchase to use the result directly.</Text>
          )}
        </View>
      </ScrollView>
    </AppScreen>
  );
}


const styles = StyleSheet.create({
  content: { paddingHorizontal: 20, paddingBottom: 36, width: '100%', maxWidth: 600, alignSelf: 'center', backgroundColor: '#F5F5F5' },
  header: { minHeight: 90, marginHorizontal: -20, paddingHorizontal: 20, backgroundColor: '#FFFFFF', flexDirection: 'row', alignItems: 'center', marginBottom: 14 },
  back: { marginRight: 12 },
  title: { color: '#1D2B25', fontSize: 25, fontWeight: '800' },
  headerSubtitle: { color: '#737B77', fontSize: 11, marginTop: 4 },
  subtitle: { color: '#68746E', fontSize: 13, lineHeight: 19, marginTop: 3, marginBottom: 14 },
  card: { backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#E1E1E1', borderRadius: 17, padding: 16 },
  label: { color: '#56645C', fontSize: 11, fontWeight: '700', marginBottom: 7 },
  unitOptions: { flexDirection: 'row', gap: 8, marginBottom: 17 },
  unitOption: { minWidth: 55, minHeight: 44, justifyContent: 'center', alignItems: 'center', backgroundColor: '#F5F5F5', borderWidth: 1, borderColor: '#E1E1E1', borderRadius: 10, paddingVertical: 9 },
  unitSelected: { backgroundColor: '#E7F2ED', borderColor: '#95B9A4' },
  unitText: { color: '#657269', fontSize: 12, fontWeight: '700' },
  unitTextSelected: { color: '#176B50' },
  dimensions: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  dimensionField: { flex: 1 },
  multiply: { color: '#78837C', fontSize: 20, marginTop: 17 },
  input: { minHeight: 46, backgroundColor: '#F5F5F5', borderWidth: 1, borderColor: '#E1E1E1', borderRadius: 12, paddingHorizontal: 12, color: '#17241E', fontSize: 14 },
  result: { backgroundColor: '#E7F2ED', borderRadius: 15, padding: 15, marginVertical: 17 },
  resultLabel: { color: '#65766B', fontSize: 11, fontWeight: '700' },
  resultValue: { color: '#176B50', fontSize: 28, fontWeight: '800', marginTop: 6 },
  formula: { color: '#6A796F', fontSize: 10, marginTop: 5 },
  estimate: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', borderTopWidth: 1, borderTopColor: '#E8EDE8', paddingTop: 14, marginTop: 12, marginBottom: 15 },
  estimateLabel: { color: '#6A766F', fontSize: 12 },
  estimateValue: { color: '#176B50', fontSize: 16, fontWeight: '800' },
  invalid: { color: '#A74737', fontSize: 11, lineHeight: 16, marginTop: 6 },
  hint: { color: '#78837C', fontSize: 11, lineHeight: 16, textAlign: 'center', marginTop: 9 },
});
