// Invento's own Android code (modules/invento-native): sending a file to a
// WhatsApp chat, opening a file in another app and drawing PDF pages. Null on iOS, web and in Expo Go.
import { requireOptionalNativeModule } from 'expo-modules-core';

export type WhatsappPackage = 'com.whatsapp' | 'com.whatsapp.w4b';

type InventoNativeModule = {
  whatsappApps(): WhatsappPackage[];
  sendToWhatsApp(fileUri: string, mimeType: string, phone: string, whatsappPackage: WhatsappPackage, caption: string | null): Promise<boolean>;
  pdfPageCount(fileUri: string): Promise<number>;
  renderPdfPage(fileUri: string, pageIndex: number, width: number): Promise<string>;
  /** Missing in app builds made before it was added. */
  openWith?(fileUri: string, mimeType: string, title: string): Promise<boolean>;
};

export const InventoNative = requireOptionalNativeModule<InventoNativeModule>('InventoNative');
