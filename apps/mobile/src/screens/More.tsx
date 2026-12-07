import { Pressable, ScrollView, Text, View } from "react-native";
import { ui } from "../office/ui";

/** Office "More" tab: Customers and Account (the bottom bar holds five tabs). */
export function MoreScreen({ onCustomers, onAccount, roleLabel }: { onCustomers: () => void; onAccount: () => void; roleLabel: string }) {
  return (
    <ScrollView contentContainerStyle={ui.pad}>
      <Text style={ui.title}>More</Text>
      <Text style={ui.meta}>Signed in as {roleLabel}</Text>
      <Pressable style={ui.card} onPress={onCustomers} testID="more-customers" accessibilityRole="button">
        <Text style={ui.cardTitle}>Customers</Text>
        <Text style={ui.meta}>Search, call, text, and start an estimate</Text>
      </Pressable>
      <Pressable style={ui.card} onPress={onAccount} testID="more-account" accessibilityRole="button">
        <Text style={ui.cardTitle}>Account</Text>
        <Text style={ui.meta}>Privacy, terms, sign out, delete account</Text>
      </Pressable>
      <View style={{ marginTop: 16 }}>
        <Text style={ui.hint}>Price book, invoices, settings and reports are on the web app for now.</Text>
      </View>
    </ScrollView>
  );
}
