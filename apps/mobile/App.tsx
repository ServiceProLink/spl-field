import { Barlow_700Bold } from "@expo-google-fonts/barlow/700Bold";
import { Barlow_800ExtraBold } from "@expo-google-fonts/barlow/800ExtraBold";
import { Inter_400Regular } from "@expo-google-fonts/inter/400Regular";
import { Inter_500Medium } from "@expo-google-fonts/inter/500Medium";
import { Inter_600SemiBold } from "@expo-google-fonts/inter/600SemiBold";
import { Inter_700Bold } from "@expo-google-fonts/inter/700Bold";
import { useFonts } from "expo-font";
import { StatusBar } from "expo-status-bar";
import { useEffect, useState } from "react";
import { ActivityIndicator, Pressable, SafeAreaView, StyleSheet, Text, View } from "react-native";
import { api, clearDeviceData, getToken, rememberCompanyTimeZone, setToken } from "./src/api";
import { flushQueue, queue } from "./src/offline";
import { AccountScreen } from "./src/screens/Account";
import { ChecklistScreen } from "./src/screens/Checklist";
import { JobDetailScreen } from "./src/screens/Detail";
import { JobListScreen } from "./src/screens/Jobs";
import { LoginScreen } from "./src/screens/Login";
import { MessagesScreen } from "./src/screens/Messages";
import { PasswordScreen } from "./src/screens/Password";
import { ScheduleScreen } from "./src/screens/Schedule";
import { colors, fonts, MAX_CONTENT_WIDTH } from "./src/theme";

type Tab = "jobs" | "schedule" | "account";
/** Which list a job was opened from, so "back" returns there. */
type From = "jobs" | "schedule";
type Route =
  | { name: "jobs" }
  | { name: "schedule" }
  | { name: "job"; jobId: string; from: From }
  | { name: "checklist"; jobId: string; from: From }
  | { name: "messages"; jobId: string; from: From }
  | { name: "account" };

/** Bottom tabs. Messages live inside each job, so there is no Messages tab. */
const TABS: { key: Tab; label: string }[] = [
  { key: "jobs", label: "Jobs" },
  { key: "schedule", label: "Schedule" },
  { key: "account", label: "Account" },
];

export default function App() {
  const [fontsLoaded, fontError] = useFonts({
    Barlow_700Bold,
    Barlow_800ExtraBold,
    Inter_400Regular,
    Inter_500Medium,
    Inter_600SemiBold,
    Inter_700Bold,
  });
  const [ready, setReady] = useState(false);
  const [signedIn, setSignedIn] = useState(false);
  const [mustChangePassword, setMustChangePassword] = useState(false);
  const [route, setRoute] = useState<Route>({ name: "jobs" });
  const [pending, setPending] = useState(0);
  const [syncNote, setSyncNote] = useState("");

  async function refreshPending() {
    setPending(await queue.count());
  }

  useEffect(() => {
    getToken().then(async (token) => {
      if (!token) {
        setReady(true);
        return;
      }
      try {
        const me = await api<{ user: { mustChangePassword?: boolean }; company?: { timezone?: string } }>("/auth/me");
        rememberCompanyTimeZone(me.company?.timezone);
        setMustChangePassword(Boolean(me.user.mustChangePassword));
        setSignedIn(true);
      } catch {
        await setToken(null);
      } finally {
        setReady(true);
      }
    });
  }, []);

  useEffect(() => {
    if (!signedIn) return;
    void refreshPending();
    void flushQueue().then(() => refreshPending());
  }, [signedIn, route.name]);

  async function syncNow() {
    setSyncNote("Syncing…");
    const result = await flushQueue();
    await refreshPending();
    setSyncNote(result.kept ? result.error || "Some changes are still on this phone." : result.sent ? "Synced." : "Nothing waiting.");
  }

  /** Sign-out and account deletion both wipe this phone's copy of jobs, user and queue. */
  async function signOut() {
    await queue.clear();
    await clearDeviceData();
    await setToken(null);
    setPending(0);
    setSyncNote("");
    setSignedIn(false);
    setMustChangePassword(false);
    setRoute({ name: "jobs" });
  }

  // Fonts are bundled, so this is a split second. If they ever fail, carry on with system fonts.
  if (!ready || (!fontsLoaded && !fontError)) {
    return (
      <SafeAreaView style={styles.center}>
        <ActivityIndicator color={colors.accent} />
      </SafeAreaView>
    );
  }

  if (!signedIn) {
    return (
      <SafeAreaView style={styles.screen}>
        <StatusBar style="dark" />
        <LoginScreen
          onSignedIn={async (token, mustChange) => {
            await setToken(token);
            setMustChangePassword(mustChange);
            setSignedIn(true);
          }}
        />
      </SafeAreaView>
    );
  }

  if (mustChangePassword) {
    return (
      <SafeAreaView style={styles.screen}>
        <StatusBar style="dark" />
        <PasswordScreen onChanged={() => setMustChangePassword(false)} />
      </SafeAreaView>
    );
  }

  const activeTab: Tab = route.name === "account" ? "account" : route.name === "schedule" || ("from" in route && route.from === "schedule") ? "schedule" : "jobs";
  const onListHome = route.name === "jobs" || route.name === "schedule";

  return (
    <SafeAreaView style={styles.shell}>
      <StatusBar style="light" />
      {pending > 0 || syncNote ? (
        <Pressable style={styles.banner} onPress={() => void syncNow()} accessibilityRole="button">
          <Text style={styles.bannerText}>
            {pending > 0 ? `${pending} change${pending === 1 ? "" : "s"} saved on this phone. Tap to sync.` : syncNote}
          </Text>
        </Pressable>
      ) : null}
      <View style={styles.body}>
        <View style={onListHome ? styles.fill : styles.content}>
          {route.name === "jobs" ? <JobListScreen onOpen={(jobId) => setRoute({ name: "job", jobId, from: "jobs" })} /> : null}
          {route.name === "schedule" ? <ScheduleScreen onOpen={(jobId) => setRoute({ name: "job", jobId, from: "schedule" })} /> : null}
          {route.name === "job" ? (
            <JobDetailScreen
              jobId={route.jobId}
              backLabel={route.from === "schedule" ? "Schedule" : "Jobs"}
              onBack={() => setRoute({ name: route.from } as Route)}
              onChecklist={() => setRoute({ name: "checklist", jobId: route.jobId, from: route.from })}
              onMessages={() => setRoute({ name: "messages", jobId: route.jobId, from: route.from })}
              onQueued={() => void refreshPending()}
            />
          ) : null}
          {route.name === "checklist" ? (
            <ChecklistScreen jobId={route.jobId} onBack={() => setRoute({ name: "job", jobId: route.jobId, from: route.from })} onQueued={() => void refreshPending()} />
          ) : null}
          {route.name === "account" ? (
            <AccountScreen
              unsynced={pending}
              onBack={() => setRoute({ name: "jobs" })}
              onDeleted={() => void signOut()}
              onSignOut={() => void signOut()}
            />
          ) : null}
          {route.name === "messages" ? (
            <MessagesScreen jobId={route.jobId} onBack={() => setRoute({ name: "job", jobId: route.jobId, from: route.from })} onQueued={() => void refreshPending()} />
          ) : null}
        </View>
      </View>
      <View style={styles.tabBar}>
        <View style={styles.tabRow} accessibilityRole="tablist">
        {TABS.map((tab) => {
          const on = activeTab === tab.key;
          return (
            <Pressable
              key={tab.key}
              accessibilityRole="tab"
              accessibilityState={{ selected: on }}
              style={styles.tab}
              onPress={() => setRoute({ name: tab.key } as Route)}
              testID={`tab-${tab.key}`}
            >
              <View style={[styles.tabMark, on && styles.tabMarkOn]} />
              <Text style={[styles.tabText, on && styles.tabTextOn]}>{tab.label}</Text>
            </Pressable>
          );
        })}
        </View>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.paper },
  shell: { flex: 1, backgroundColor: colors.navy },
  center: { flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: colors.paper },
  body: { flex: 1, backgroundColor: colors.paper },
  fill: { flex: 1 },
  content: { flex: 1, width: "100%", maxWidth: MAX_CONTENT_WIDTH, alignSelf: "center" },
  banner: { backgroundColor: colors.accent, paddingHorizontal: 16, paddingVertical: 10 },
  bannerText: { color: colors.onAccent, fontFamily: fonts.bold, textAlign: "center" },
  tabBar: { backgroundColor: colors.navy, borderTopWidth: 1, borderTopColor: "rgba(255,255,255,0.12)" },
  tabRow: { flexDirection: "row", width: "100%", maxWidth: 520, alignSelf: "center" },
  tab: { flex: 1, alignItems: "center", paddingTop: 0, paddingBottom: 12, minHeight: 56 },
  tabMark: { height: 3, width: 36, borderRadius: 2, backgroundColor: "transparent", marginBottom: 9 },
  tabMarkOn: { backgroundColor: colors.accent },
  tabText: { color: colors.navyMuted, fontFamily: fonts.semibold, fontSize: 15 },
  tabTextOn: { color: colors.white, fontFamily: fonts.bold },
});
