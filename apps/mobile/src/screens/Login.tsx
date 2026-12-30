import { useEffect, useState } from "react";
import { Image, ImageBackground, KeyboardAvoidingView, Linking, Platform, Pressable, ScrollView, StyleSheet, View, useWindowDimensions } from "react-native";
import { Text, TextInput } from "../i18n";
import { API_URL, ApiError, DEMO_API_URL, WEB_URL, setDemoSession, setPublicDemoSession } from "../api";
import { PasswordField } from "../components/PasswordField";
import { KeyboardScrollView, useRevealFocusedInput } from "../office/KeyboardScroll";
import { colors, fonts } from "../theme";

const showLocalHint = process.env.EXPO_PUBLIC_DEMO_HINT !== "0";
/** Demo builds only (EXPO_PUBLIC_DEMO_MODE=1, pointed at the demo server): sign in as a sample person, no password. The API only has /auth/demo when DEMO_MODE=1. */
const demoBuild = process.env.EXPO_PUBLIC_DEMO_MODE === "1";
const DEMO_ROLES: { as: "owner" | "dispatcher" | "crew"; label: string; who: string }[] = [
  { as: "owner", label: "Admin / Owner", who: "Demo Owner" },
  { as: "dispatcher", label: "Office staff", who: "Dana Dispatch" },
  { as: "crew", label: "Field tech", who: "Jamie Tech" },
];
const SUPPORT_EMAIL = "admin@serviceprolink.io";

type Mode = "signin" | "demo" | "signup";
type Choice = { companyId: string; companyName: string; role: string };
type Plans = { signupOpen?: boolean; trialDays?: number; cardRequired?: boolean };

function deviceTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "America/Chicago";
  } catch {
    return "America/Chicago";
  }
}

/**
 * Store sign-in screen (Dec 10 2026): Sign in for people who already have an account, Try the demo (no account; sample
 * company on the separate demo server, nothing is sent), and Create account (free trial for a new company, no payment
 * in the app).
 */
export function LoginScreen({ onSignedIn }: { onSignedIn: (token: string, mustChangePassword: boolean) => void | Promise<void> }) {
  const [mode, setMode] = useState<Mode>("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [choices, setChoices] = useState<Choice[] | null>(null);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);

  async function submit(companyId?: string) {
    setPending(true);
    setError("");
    try {
      await setDemoSession(false);
      const response = await fetch(`${API_URL}/auth/login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: email.trim(), password, companyId }),
      });
      const data = (await response.json()) as { token?: string; mustChangePassword?: boolean; user?: { mustChangePassword?: boolean }; chooseCompany?: boolean; companies?: Choice[]; error?: { message?: string } };
      if (response.ok && data.chooseCompany && data.companies?.length) {
        setChoices(data.companies);
        return;
      }
      if (!response.ok || !data.token) throw new ApiError(data.error?.message || "Sign-in failed.", response.status);
      setChoices(null);
      await onSignedIn(data.token, Boolean(data.mustChangePassword || data.user?.mustChangePassword));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Can't reach ServiceProLink. Check your connection and try again.");
    } finally {
      setPending(false);
    }
  }

  async function demo(as: string) {
    setPending(true);
    setError("");
    try {
      // Demo builds already point at the demo server. Store builds switch this session to the demo server.
      const base = demoBuild ? API_URL : DEMO_API_URL;
      const response = await fetch(`${base}/auth/demo?as=${as}`, { method: "POST" });
      const data = (await response.json().catch(() => ({}))) as { token?: string; error?: { message?: string } };
      if (!response.ok || !data.token) throw new ApiError(data.error?.message || "The demo isn't available right now. Try again in a minute.", response.status);
      if (!demoBuild) await setDemoSession(true);
      await onSignedIn(data.token, false);
    } catch (err) {
      if (!demoBuild) await setDemoSession(false);
      setError(err instanceof ApiError ? err.message : "The demo is waking up. Wait a few seconds and try again.");
    } finally {
      setPending(false);
    }
  }

  /** Store builds: the public sample company on this build's own API (GB-118). No account; nothing is sent; resets nightly. */
  async function publicDemo() {
    setPending(true);
    setError("");
    try {
      const response = await fetch(`${API_URL}/auth/public-demo`, { method: "POST" });
      const data = (await response.json().catch(() => ({}))) as { token?: string; error?: { message?: string } };
      if (!response.ok || !data.token) throw new ApiError(data.error?.message || "The demo isn't available right now. Try again in a minute.", response.status);
      await setPublicDemoSession(true);
      await onSignedIn(data.token, false);
    } catch (err) {
      await setPublicDemoSession(false);
      setError(err instanceof ApiError ? err.message : "Can't reach ServiceProLink. Check your connection and try again.");
    } finally {
      setPending(false);
    }
  }

  if (mode === "signup") return <SignupForm onBack={() => { setMode("signin"); setError(""); }} onSignedIn={onSignedIn} />;

  const roles = (
    <View testID="demo-roles">
      {DEMO_ROLES.map((role) => (
        <Pressable key={role.as} testID={`demo-${role.as}`} style={[styles.button, { marginTop: 8 }]} onPress={() => void demo(role.as)} disabled={pending}>
          <Text style={styles.buttonText}>{role.label} · {role.who}</Text>
        </Pressable>
      ))}
    </View>
  );

  if (mode === "demo") {
    return (
      <ScrollView contentContainerStyle={styles.wrap} keyboardShouldPersistTaps="handled" testID="demo-picker">
        <Text style={styles.brand}>Try the demo</Text>
        <Text style={styles.lead}>Look around a sample floor coating company. No account needed. Everything here is made up, nothing is texted, emailed or charged, and the sample data resets every night.</Text>
        {!demoBuild ? (
          <>
            <Pressable testID="demo-public" style={[styles.button, { marginTop: 8 }]} onPress={() => void publicDemo()} disabled={pending}>
              <Text style={styles.buttonText}>Sample company · Bayshore Concrete Coatings</Text>
            </Pressable>
            <Text style={[styles.label, { marginTop: 16 }]}>Or see the app as a role</Text>
          </>
        ) : (
          <Text style={styles.label}>Pick a role to see the app as</Text>
        )}
        {roles}
        {error ? <Text style={[styles.error, { marginTop: 12 }]}>{error}</Text> : null}
        <Pressable onPress={() => { setMode("signin"); setError(""); }} style={styles.textButton} testID="demo-back">
          <Text style={styles.link}>‹ Back to sign in</Text>
        </Pressable>
      </ScrollView>
    );
  }

  if (choices) {
    return (
      <ScrollView contentContainerStyle={styles.wrap} testID="company-picker">
        <Text style={styles.brand}>Pick a company</Text>
        <Text style={styles.lead}>{email.trim()} works for more than one company. Which one do you want to open?</Text>
        {choices.map((item) => (
          <Pressable key={item.companyId} style={styles.choice} onPress={() => void submit(item.companyId)} disabled={pending} testID={`company-${item.companyId}`}>
            <Text style={styles.choiceName}>{item.companyName}</Text>
            <Text style={styles.hintSmall}>{item.role.replace("_", " ")}</Text>
          </Pressable>
        ))}
        {error ? <Text style={styles.error}>{error}</Text> : null}
        <Pressable onPress={() => setChoices(null)} style={styles.textButton}>
          <Text style={styles.link}>Use a different account</Text>
        </Pressable>
      </ScrollView>
    );
  }

  return (
    <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === "ios" ? "padding" : undefined} testID="login-screen">
    <KeyboardScrollView contentContainerStyle={styles.loginScroll} keyboardShouldPersistTaps="handled">
      <LoginHero />
      <View style={styles.card} testID="login-card">
      <Text style={styles.label}>Email</Text>
      <TextInput testID="login-email" style={styles.input} autoCapitalize="none" autoCorrect={false} keyboardType="email-address" textContentType="username" autoComplete="email" placeholder="you@company.com" placeholderTextColor={colors.muted} value={email} onChangeText={setEmail} />
      <Text style={styles.label}>Password</Text>
      <LoginPassword value={password} onChangeText={setPassword} onSubmit={() => void submit()} />
      {error ? <Text style={styles.error}>{error}</Text> : null}
      <Pressable testID="login-submit" style={styles.button} onPress={() => void submit()} disabled={pending}>
        <Text style={styles.buttonText}>{pending ? "Signing in…" : "Sign in"}</Text>
      </Pressable>
      {demoBuild ? (
        <View style={{ marginTop: 22 }}>
          <Text style={styles.label}>Demo: try a role (sample data, nothing is sent)</Text>
          {roles}
        </View>
      ) : (
        <View style={styles.paths}>
          <Pressable testID="try-demo" style={styles.secondary} onPress={() => { setMode("demo"); setError(""); }} disabled={pending}>
            <Text style={styles.secondaryText}>Try the demo</Text>
            <Text style={styles.hintSmall}>No account needed. Sample data, nothing is sent.</Text>
          </Pressable>
          <Pressable testID="create-account" style={styles.secondary} onPress={() => { setMode("signup"); setError(""); }} disabled={pending}>
            <Text style={styles.secondaryText}>Create account</Text>
            <Text style={styles.hintSmall}>New company? Start a free trial.</Text>
          </Pressable>
        </View>
      )}
      <View style={styles.legal}>
        <Pressable onPress={() => void Linking.openURL(`${WEB_URL}/privacy`)}><Text style={styles.legalLink}>Privacy</Text></Pressable>
        <Text style={styles.hintSmall}> · </Text>
        <Pressable onPress={() => void Linking.openURL(`${WEB_URL}/terms`)}><Text style={styles.legalLink}>Terms</Text></Pressable>
      </View>
      {showLocalHint && !demoBuild ? <Text style={styles.hint}>Local test build: sign in with a seeded crew login. The first sign-in asks for a new password.</Text> : null}
      </View>
    </KeyboardScrollView>
    </KeyboardAvoidingView>
  );
}

/** Keeps the password field and Sign in button above the keyboard, including Fold cover and inner screens. */
function LoginPassword({ value, onChangeText, onSubmit }: { value: string; onChangeText: (value: string) => void; onSubmit: () => void }) {
  const reveal = useRevealFocusedInput();
  return (
    <PasswordField
      testID="login-password"
      value={value}
      onChangeText={onChangeText}
      onFocus={() => reveal(120)}
      onSubmitEditing={onSubmit}
    />
  );
}

/**
 * Login hero (Dec 16, 2026, Michael picked "Option A"): floor-coating photo with a navy fade, the ServiceProLink globe
 * logo (soft dark glow baked into the image so the white swoosh reads on the light floor), "SPL Field" and
 * "MANAGEMENT APP". Height follows the window so small phones keep the form visible and the Fold / tablets don't
 * get a giant photo.
 */
function LoginHero() {
  const { width, height } = useWindowDimensions();
  const heroHeight = Math.round(Math.max(250, Math.min(height * 0.42, 380, width * 0.95)));
  const logo = Math.round(Math.min(150, heroHeight * 0.44));
  return (
    <ImageBackground source={require("../../assets/login-hero.jpg")} style={[styles.hero, { height: heroHeight }]} resizeMode="cover" testID="login-hero" accessibilityIgnoresInvertColors>
      <Image source={require("../../assets/login-hero-fade.png")} style={StyleSheet.absoluteFill} resizeMode="stretch" />
      <View style={styles.heroInner}>
        <Image source={require("../../assets/spl-logo-glow.png")} style={{ width: logo, height: logo, marginBottom: -Math.round(logo * 0.12) }} resizeMode="contain" accessibilityLabel="ServiceProLink logo" testID="login-logo" />
        <Text style={styles.heroTitle} accessibilityRole="header">SPL Field</Text>
        <Text style={styles.heroSub}>MANAGEMENT APP</Text>
      </View>
    </ImageBackground>
  );
}

function SignupForm({ onBack, onSignedIn }: { onBack: () => void; onSignedIn: (token: string, mustChangePassword: boolean) => void | Promise<void> }) {
  const [plans, setPlans] = useState<Plans | null>(null);
  const [loadError, setLoadError] = useState("");
  const [form, setForm] = useState({ companyName: "", ownerName: "", email: "", phone: "", password: "" });
  const [accept, setAccept] = useState(false);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);

  useEffect(() => {
    fetch(`${API_URL}/public/plans`)
      .then((response) => response.json() as Promise<Plans>)
      .then(setPlans)
      .catch(() => setLoadError("Can't reach ServiceProLink. Check your connection and try again."));
  }, []);

  const set = (key: keyof typeof form) => (value: string) => setForm((current) => ({ ...current, [key]: value }));

  async function create() {
    setPending(true);
    setError("");
    try {
      await setDemoSession(false);
      const response = await fetch(`${API_URL}/public/signup`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...form, email: form.email.trim(), plan: "standard", timezone: deviceTimeZone(), acceptTerms: accept }),
      });
      const data = (await response.json().catch(() => ({}))) as { token?: string; error?: { message?: string } };
      if (!response.ok || !data.token) throw new ApiError(data.error?.message || "We couldn't create the account.", response.status);
      await onSignedIn(data.token, false);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Can't reach ServiceProLink. Check your connection and try again.");
    } finally {
      setPending(false);
    }
  }

  const closed = plans && plans.signupOpen === false;
  return (
    <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === "ios" ? "padding" : undefined}>
    <KeyboardScrollView contentContainerStyle={styles.wrap} keyboardShouldPersistTaps="handled" testID="signup-screen">
      <Pressable onPress={onBack} style={{ marginBottom: 8 }} testID="signup-back"><Text style={styles.link}>‹ Back to sign in</Text></Pressable>
      <Text style={styles.brand}>Create account</Text>
      {loadError ? <Text style={styles.error}>{loadError}</Text> : null}
      {!plans && !loadError ? <Text style={styles.lead}>Loading…</Text> : null}
      {closed ? (
        <View testID="signup-closed">
          <Text style={styles.lead}>New accounts are set up with ServiceProLink right now. Email {SUPPORT_EMAIL} or call (844) 484-3800 and we'll get your company started. You can try the demo in the meantime.</Text>
          <Pressable style={styles.button} onPress={() => void Linking.openURL(`mailto:${SUPPORT_EMAIL}`)}>
            <Text style={styles.buttonText}>Email ServiceProLink</Text>
          </Pressable>
        </View>
      ) : null}
      {plans && !closed ? (
        <View>
          <Text style={styles.lead}>Set up your company and start a {plans.trialDays ?? 30}-day free trial. Nothing is charged in this app.{plans.cardRequired ? " A few setup steps are finished on the ServiceProLink website." : ""}</Text>
          <Text style={styles.label}>Company name</Text>
          <TextInput testID="signup-company" style={styles.input} value={form.companyName} onChangeText={set("companyName")} autoCapitalize="words" textContentType="organizationName" />
          <Text style={styles.label}>Your name</Text>
          <TextInput testID="signup-name" style={styles.input} value={form.ownerName} onChangeText={set("ownerName")} autoCapitalize="words" textContentType="name" autoComplete="name" />
          <Text style={styles.label}>Email</Text>
          <TextInput testID="signup-email" style={styles.input} value={form.email} onChangeText={set("email")} autoCapitalize="none" autoCorrect={false} keyboardType="email-address" textContentType="username" autoComplete="email" />
          <Text style={styles.label}>Phone (optional)</Text>
          <TextInput testID="signup-phone" style={styles.input} value={form.phone} onChangeText={set("phone")} keyboardType="phone-pad" textContentType="telephoneNumber" autoComplete="tel" />
          <Text style={styles.label}>Password (10+ characters)</Text>
          <SignupPassword value={form.password} onChangeText={set("password")} />
          <View style={styles.acceptRow}>
            <Pressable testID="signup-accept" style={styles.acceptTap} onPress={() => setAccept((on) => !on)} accessibilityRole="checkbox" accessibilityState={{ checked: accept }} accessibilityLabel="I agree to the ServiceProLink terms and privacy policy" hitSlop={8}>
              <View style={[styles.box, accept && styles.boxOn]}>{accept ? <Text style={styles.boxTick}>✓</Text> : null}</View>
              <Text style={styles.acceptText}>I agree to the ServiceProLink </Text>
            </Pressable>
            <Pressable onPress={() => void Linking.openURL(`${WEB_URL}/terms`)} accessibilityRole="link"><Text style={styles.legalLink}>terms</Text></Pressable>
            <Text style={styles.acceptText}> and </Text>
            <Pressable onPress={() => void Linking.openURL(`${WEB_URL}/privacy`)} accessibilityRole="link"><Text style={styles.legalLink}>privacy policy</Text></Pressable>
          </View>
          {error ? <Text style={styles.error}>{error}</Text> : null}
          <Pressable testID="signup-submit" style={[styles.button, (pending || !accept) && { opacity: 0.5 }]} onPress={() => void create()} disabled={pending || !accept}>
            <Text style={styles.buttonText}>{pending ? "Creating your account…" : "Create account"}</Text>
          </Pressable>
        </View>
      ) : null}
    </KeyboardScrollView>
    </KeyboardAvoidingView>
  );
}

function SignupPassword({ value, onChangeText }: { value: string; onChangeText: (value: string) => void }) {
  const reveal = useRevealFocusedInput();
  return (
    <PasswordField
      testID="signup-password"
      value={value}
      onChangeText={onChangeText}
      onFocus={() => reveal(120)}
      textContentType="newPassword"
      autoComplete="password-new"
    />
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: colors.paper },
  loginScroll: { flexGrow: 1, backgroundColor: colors.paper },
  hero: { width: "100%", justifyContent: "flex-end", backgroundColor: colors.navy, overflow: "hidden" },
  heroInner: { alignItems: "center", paddingBottom: 34, paddingHorizontal: 16 },
  heroTitle: { fontSize: 46, lineHeight: 52, fontFamily: fonts.display, color: colors.white, textShadowColor: "rgba(0,0,0,0.45)", textShadowOffset: { width: 0, height: 2 }, textShadowRadius: 6 },
  heroSub: { marginTop: 2, fontSize: 14, letterSpacing: 3.5, fontFamily: fonts.semibold, color: colors.white, opacity: 0.92 },
  card: { marginTop: -18, backgroundColor: colors.paper, borderTopLeftRadius: 18, borderTopRightRadius: 18, paddingHorizontal: 24, paddingTop: 24, paddingBottom: 28, width: "100%", maxWidth: 520, alignSelf: "center", flexGrow: 1 },
  wrap: { flexGrow: 1, padding: 24, justifyContent: "center", width: "100%", maxWidth: 480, alignSelf: "center" },
  brand: { fontSize: 40, fontFamily: fonts.display, color: colors.ink },
  lead: { marginTop: 8, fontSize: 16, color: colors.muted, marginBottom: 24, fontFamily: fonts.body },
  label: { fontSize: 12, fontFamily: fonts.bold, color: colors.muted, marginBottom: 4, textTransform: "uppercase" },
  input: { borderWidth: 1, borderColor: colors.line, backgroundColor: colors.panel, borderRadius: 10, padding: 12, marginBottom: 12, fontSize: 16, fontFamily: fonts.body, color: colors.ink },
  button: { backgroundColor: colors.accent, borderRadius: 10, padding: 14, alignItems: "center", marginTop: 8 },
  buttonText: { color: colors.onAccent, fontFamily: fonts.bold, fontSize: 16 },
  paths: { marginTop: 24, gap: 10 },
  secondary: { borderWidth: 1, borderColor: colors.line, backgroundColor: colors.panel, borderRadius: 10, padding: 14, alignItems: "center" },
  secondaryText: { color: colors.ink, fontFamily: fonts.bold, fontSize: 16 },
  textButton: { marginTop: 18, alignItems: "center" },
  link: { color: colors.accentText, fontFamily: fonts.bold, fontSize: 15 },
  choice: { borderWidth: 1, borderColor: colors.line, backgroundColor: colors.panel, borderRadius: 10, padding: 14, marginBottom: 8 },
  choiceName: { color: colors.ink, fontFamily: fonts.bold, fontSize: 16 },
  legal: { flexDirection: "row", justifyContent: "center", marginTop: 20 },
  legalLink: { color: colors.accentText, fontFamily: fonts.bold, fontSize: 13 },
  acceptRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", marginVertical: 8 },
  acceptTap: { flexDirection: "row", alignItems: "center" },
  acceptText: { color: colors.ink, fontSize: 13, fontFamily: fonts.body },
  box: { width: 22, height: 22, borderRadius: 4, borderWidth: 2, borderColor: colors.muted, marginRight: 8, alignItems: "center", justifyContent: "center" },
  boxOn: { backgroundColor: colors.accent, borderColor: colors.accent },
  boxTick: { color: colors.onAccent, fontFamily: fonts.bold, fontSize: 14 },
  error: { color: colors.attention, marginBottom: 8, fontFamily: fonts.body },
  hint: { marginTop: 20, color: colors.muted, fontSize: 13, fontFamily: fonts.body },
  hintSmall: { color: colors.muted, fontSize: 12, fontFamily: fonts.body, marginTop: 2 },
});
