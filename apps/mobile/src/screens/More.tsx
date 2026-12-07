import { Pressable, ScrollView, Text, View } from "react-native";
import { ui } from "../office/ui";

/** Office "More" tab: Customers, Team (admins) and Account (the bottom bar holds five tabs). */
export function MoreScreen({ onCustomers, onAccount, onAsk, onIssues, issueCount = 0, onTeam, onInvoices, onPriceBook, onSettings, roleLabel }: { onCustomers: () => void; onAccount: () => void; onAsk?: () => void; onIssues?: () => void; issueCount?: number; onTeam?: () => void; onInvoices?: () => void; onPriceBook?: () => void; onSettings?: () => void; roleLabel: string }) {
  return (
    <ScrollView contentContainerStyle={ui.pad}>
      <Text style={ui.title}>More</Text>
      <Text style={ui.meta}>Signed in as {roleLabel}</Text>
      <Pressable style={ui.card} onPress={onCustomers} testID="more-customers" accessibilityRole="button">
        <Text style={ui.cardTitle}>Customers</Text>
        <Text style={ui.meta}>Search, call, text, and start an estimate</Text>
      </Pressable>
      {onIssues ? (
        <Pressable style={[ui.card, issueCount > 0 && { borderColor: "#c81e1e" }]} onPress={onIssues} testID="more-issues" accessibilityRole="button">
          <Text style={ui.cardTitle}>Photo issues{issueCount > 0 ? ` (${issueCount})` : ""}</Text>
          <Text style={ui.meta}>Issue photos flagged by the field and estimators</Text>
        </Pressable>
      ) : null}
      {onAsk ? (
        <Pressable style={ui.card} onPress={onAsk} testID="more-ask" accessibilityRole="button">
          <Text style={ui.cardTitle}>Ask SPL</Text>
          <Text style={ui.meta}>Ask about jobs, the schedule, or how to do something</Text>
        </Pressable>
      ) : null}
      {onInvoices ? (
        <Pressable style={ui.card} onPress={onInvoices} testID="more-invoices" accessibilityRole="button">
          <Text style={ui.cardTitle}>Invoices</Text>
          <Text style={ui.meta}>Create, send, and record payments</Text>
        </Pressable>
      ) : null}
      {onPriceBook ? (
        <Pressable style={ui.card} onPress={onPriceBook} testID="more-pricebook" accessibilityRole="button">
          <Text style={ui.cardTitle}>Price book</Text>
          <Text style={ui.meta}>Services, materials and prices</Text>
        </Pressable>
      ) : null}
      {onSettings ? (
        <Pressable style={ui.card} onPress={onSettings} testID="more-settings" accessibilityRole="button">
          <Text style={ui.cardTitle}>Company settings</Text>
          <Text style={ui.meta}>Business info, default deposit, discount types</Text>
        </Pressable>
      ) : null}
      {onTeam ? (
        <Pressable style={ui.card} onPress={onTeam} testID="more-team" accessibilityRole="button">
          <Text style={ui.cardTitle}>Team</Text>
          <Text style={ui.meta}>Change roles and what each person can see</Text>
        </Pressable>
      ) : null}
      <Pressable style={ui.card} onPress={onAccount} testID="more-account" accessibilityRole="button">
        <Text style={ui.cardTitle}>Account</Text>
        <Text style={ui.meta}>Privacy, terms, sign out, delete account</Text>
      </Pressable>
      <View style={{ marginTop: 16 }}>
        <Text style={ui.hint}>Reports, logo, terms and texting setup are on the web app.</Text>
      </View>
    </ScrollView>
  );
}
