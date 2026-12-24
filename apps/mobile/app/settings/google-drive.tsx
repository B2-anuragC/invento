import { ScrollView, StyleSheet, Text } from 'react-native';
import { AppScreen } from '@/components/invento-ui';
import { ScreenHeading } from '@/components/screen-heading';
import { DriveAccountCard, useDriveAccount } from '@/components/drive-account-card';
import { driveAvailable } from '@/services/google-drive';

export default function GoogleDriveSettingsScreen() {
  const { account, checking } = useDriveAccount();
  return (
    <AppScreen>
      <ScrollView contentContainerStyle={styles.content}>
        <ScreenHeading title="Google Drive" subtitle="Where the Gallery saves photos and files" />
        {driveAvailable ? <DriveAccountCard account={account} checking={checking} /> : <Text style={styles.body}>Saving to Google Drive is available in the Invento Android app.</Text>}
        <Text style={styles.body}>Each phone connects its own Google account. Files go to the “Invento” folder in that account’s Drive and are never sent to the Invento server. Photos, PDFs, Excel and CSV files shared to Invento from other apps are saved there too.</Text>
      </ScrollView>
    </AppScreen>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 16 },
  body: { fontSize: 14, lineHeight: 20, color: '#6B7280' },
});
