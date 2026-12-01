import { StatusBar } from "expo-status-bar";
import { useEffect, useState } from "react";
import { ActivityIndicator, Pressable, SafeAreaView, StyleSheet, Text, View } from "react-native";
import { api, getToken, rememberCompanyTimeZone, setToken } from "./src/api";
import { flushQueue, queue } from "./src/offline";
import { AccountScreen } from "./src/screens/Account";
import { ChecklistScreen } from "./src/screens/Checklist";
import { JobDetailScreen } from "./src/screens/Detail";
import { JobListScreen } from "./src/screens/Jobs";
import { LoginScreen } from "./src/screens/Login";
import { MessagesScreen } from "./src/screens/Messages";
import { PasswordScreen } from "./src/screens/Password";
import { colors } from "./src/theme";

type Route =
  | { name: "jobs" }
  | { name: "job"; jobId: string }
  | { name: "checklist"; jobId: string }
  | { name: "messages"; jobId: string }
  | { name: "account" };

export default function App() {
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

  if (!ready) {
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

  return (
    <SafeAreaView style={styles.screen}>
      <StatusBar style="dark" />
      {pending > 0 || syncNote ? (
        <Pressable style={styles.banner} onPress={() => void syncNow()}>
          <Text style={styles.bannerText}>
            {pending > 0 ? `${pending} change${pending === 1 ? "" : "s"} saved on this phone. Tap to sync.` : syncNote}
          </Text>
        </Pressable>
      ) : null}
      <View style={styles.body}>
        {route.name === "jobs" ? <JobListScreen onOpen={(jobId) => setRoute({ name: "job", jobId })} /> : null}
        {route.name === "job" ? (
          <JobDetailScreen
            jobId={route.jobId}
            onBack={() => setRoute({ name: "jobs" })}
            onChecklist={() => setRoute({ name: "checklist", jobId: route.jobId })}
            onMessages={() => setRoute({ name: "messages", jobId: route.jobId })}
            onQueued={() => void refreshPending()}
          />
        ) : null}
        {route.name === "checklist" ? (
          <ChecklistScreen jobId={route.jobId} onBack={() => setRoute({ name: "job", jobId: route.jobId })} onQueued={() => void refreshPending()} />
        ) : null}
        {route.name === "account" ? (
          <AccountScreen
            onBack={() => setRoute({ name: "jobs" })}
            onDeleted={() => {
              void setToken(null);
              void queue.clear();
              setSignedIn(false);
              setRoute({ name: "jobs" });
            }}
          />
        ) : null}
        {route.name === "messages" ? (
          <MessagesScreen jobId={route.jobId} onBack={() => setRoute({ name: "job", jobId: route.jobId })} onQueued={() => void refreshPending()} />
        ) : null}
      </View>
      <View style={styles.footer}>
        <Pressable onPress={() => setRoute({ name: "account" })}>
          <Text style={styles.signOut}>Account</Text>
        </Pressable>
        <Pressable
          onPress={() => {
            void setToken(null);
            void queue.clear();
            setSignedIn(false);
            setRoute({ name: "jobs" });
          }}
        >
          <Text style={styles.signOut}>Sign out</Text>
        </Pressable>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.paper },
  center: { flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: colors.paper },
  body: { flex: 1 },
  banner: { backgroundColor: "#f3d7b0", paddingHorizontal: 16, paddingVertical: 10 },
  bannerText: { color: colors.ink, fontWeight: "700" },
  footer: { flexDirection: "row", justifyContent: "center", gap: 28 },
  signOut: { textAlign: "center", color: colors.muted, paddingBottom: 12, fontWeight: "600" },
});
