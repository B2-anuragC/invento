// Fallback for using MaterialIcons on Android and web.

import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import { SymbolWeight } from 'expo-symbols';
import { ComponentProps } from 'react';
import type { ColorValue, StyleProp, TextStyle } from 'react-native';

/**
 * Add your SF Symbols to Material Icons mappings here.
 * - see Material Icons in the [Icons Directory](https://icons.expo.fyi).
 * - see SF Symbols in the [SF Symbols](https://developer.apple.com/sf-symbols/) app.
 */
const MAPPING = {
  'house.fill': 'home',
  'square.grid.2x2.fill': 'grid-view',
  'arrow.left.arrow.right': 'swap-horiz',
  'person.2.fill': 'people',
  'paperplane.fill': 'send',
  'chevron.left.forwardslash.chevron.right': 'code',
  'chevron.right': 'chevron-right',
  'cube.fill': 'inventory-2',
  'indianrupeesign.circle.fill': 'currency-rupee',
  'cart.fill': 'shopping-cart',
  'shippingbox.fill': 'inventory-2',
  'person.fill': 'person',
  'photo.on.rectangle': 'photo-library',
} satisfies Record<string, ComponentProps<typeof MaterialIcons>['name']>;

type IconSymbolName = keyof typeof MAPPING;

// @expo/vector-icons' types predate React Native 0.88, whose ColorValue also
// allows numbers; the Text the icon renders accepts every ColorValue.
const iconColor = (color: ColorValue | null) => (color ?? undefined) as ComponentProps<typeof MaterialIcons>['color'];

/**
 * An icon component that uses native SF Symbols on iOS, and Material Icons on Android and web.
 * This ensures a consistent look across platforms, and optimal resource usage.
 * Icon `name`s are based on SF Symbols and require manual mapping to Material Icons.
 */
export function IconSymbol({
  name,
  size = 24,
  color,
  style,
}: {
  name: IconSymbolName;
  size?: number;
  // The colour a tab bar or button passes; tab colours may be null.
  color: ColorValue | null;
  style?: StyleProp<TextStyle>;
  weight?: SymbolWeight;
}) {
  // Decorative: the tab or button label names it (see ./icon.tsx).
  return <MaterialIcons aria-hidden accessible={false} importantForAccessibility="no-hide-descendants" color={iconColor(color)} size={size} name={MAPPING[name]} style={style} />;
}
