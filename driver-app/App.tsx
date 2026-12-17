import { useEffect, useState, useRef } from 'react';
import {
  AppState,
  Pressable,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  StatusBar,
} from 'react-native';
import * as Location from 'expo-location';
import * as api from './api';

function Button({
  title,
  onPress,
  disabled,
  quiet = false,
}: {
  title: string;
  onPress: () => void;
  disabled?: boolean;
  quiet?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [s.btn, quiet && s.quiet, (pressed || disabled) && { opacity: 0.5 }]}
    >
      <Text style={[s.btnText, quiet && { color: '#174939' }]}>{title}</Text>
    </Pressable>
  );
}
const explain = (e: unknown) =>
  e instanceof Error ? e.message : 'Check the connection to NijoMart.';

export default function App() {
  const [session, setSession] = useState<api.Session>();
  const [phone, setPhone] = useState(''),
    [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const valid = /^[6-9]\d{9}$/.test(phone) && password.length >= 8;
  async function signIn() {
    if (!valid || busy) return;
    setBusy(true);
    setError('');
    try {
      setSession(await api.login(phone, password));
      setPassword('');
    } catch (e) {
      setError(explain(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <SafeAreaView style={s.screen}>
      <StatusBar barStyle="dark-content" backgroundColor="#F8F6EF" />
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={s.content}>
        <View style={s.row}>
          <Text style={s.brand}>NijoMart</Text>
          <Text style={s.tag}>DRIVER</Text>
        </View>
        {session ? (
          <Desk session={session} exit={() => setSession(undefined)} />
        ) : (
          <>
            <Text style={s.kicker}>GOGAMUKH / ASSAM</Text>
            <Text style={s.title}>Ready for your shift?</Text>
            <View style={s.card}>
              <Text style={s.heading}>Driver sign in</Text>
              <Text style={s.label}>Mobile number · +91</Text>
              <TextInput
                accessibilityLabel="Mobile number"
                value={phone}
                keyboardType="number-pad"
                placeholder="9876543210"
                style={s.input}
                onChangeText={(v) => {
                  const digits = v.replace(/\D/g, '').replace(/^91(?=\d{10}$)/, '');
                  if (digits.length <= 10) setPhone(digits);
                  setError(digits.length > 10 ? 'Use 10 digits without a country code.' : '');
                }}
              />
              <Text style={s.note}>10 digits starting with 6, 7, 8 or 9.</Text>
              <Text style={s.label}>Driver password</Text>
              <TextInput
                accessibilityLabel="Driver password"
                value={password}
                maxLength={128}
                secureTextEntry
                autoCapitalize="none"
                autoCorrect={false}
                onChangeText={setPassword}
                style={s.input}
              />
              <Text style={s.note}>Use your registered password (8–128 characters).</Text>
              {!!error && (
                <Text accessibilityRole="alert" style={s.error}>
                  {error}
                </Text>
              )}
              <Button
                title={busy ? 'Signing in…' : 'Sign in'}
                onPress={signIn}
                disabled={busy || !valid}
              />
            </View>
            <Text style={s.note}>Location stays off until you choose to go online.</Text>
          </>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

function Desk({ session, exit }: { session: api.Session; exit: () => void }) {
  const { token } = session;
  const [profile, setProfile] = useState<api.Availability>();
  const [state, setState] = useState<'offline' | 'locating' | 'online'>('offline');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [last, setLast] = useState('');
  const generation = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const expiry = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  // Serialize writes so an in-flight update cannot overtake a request to stop.
  function enqueue<T>(job: () => Promise<T>) {
    const result = queue.current.then(job, job);
    queue.current = result.catch(() => undefined);
    return result;
  }
  function stop() {
    generation.current++;
    clearTimeout(timer.current);
    clearTimeout(expiry.current);
    setState('offline');
    setLast('');
    return enqueue(() => api.offline(token)).catch(() =>
      setError('Sharing stopped locally. Your last GPS fix will expire on the server.'),
    );
  }
  async function refresh() {
    setError('');
    setBusy(true);
    try {
      setProfile(await api.status(token));
    } catch (e) {
      setProfile(undefined);
      setError(explain(e));
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    void refresh();
    const sub = AppState.addEventListener('change', (next) => {
      if (next !== 'active') void stop();
    });
    return () => {
      sub.remove();
      generation.current++;
      clearTimeout(timer.current);
      clearTimeout(expiry.current);
    };
  }, []);
  async function start() {
    if (!profile || state !== 'offline') return;
    setError('');
    setState('locating');
    const id = ++generation.current;
    const active = () => id === generation.current && AppState.currentState === 'active';
    function fail(err: unknown) {
      if (id !== generation.current) return;
      setError(explain(err));
      void stop();
    }
    async function send() {
      try {
        const pos = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High });
        if (!active()) return;
        if (pos.mocked || pos.coords.accuracy == null)
          throw Error('A real GPS reading with accuracy is required.');
        const update = await enqueue(async () =>
          active()
            ? api.publish(token, {
                lat: pos.coords.latitude,
                lng: pos.coords.longitude,
                accuracyM: pos.coords.accuracy!,
                mocked: false,
                capturedAt: new Date(pos.timestamp).toISOString(),
              })
            : null,
        );
        if (!active() || !update) return;
        const remaining = Date.parse(update.expiresAt) - Date.now();
        if (remaining < 1000) throw Error('Location expired. Check GPS and retry.');
        setState('online');
        setLast(new Date(pos.timestamp).toLocaleTimeString());
        clearTimeout(expiry.current);
        expiry.current = setTimeout(
          () => fail(Error('Location expired. Go online to refresh.')),
          remaining,
        );
        timer.current = setTimeout(send, Math.min(20000, remaining / 2));
      } catch (e) {
        fail(e);
      }
    }
    try {
      const permission = await Location.requestForegroundPermissionsAsync();
      if (!permission.granted) throw Error('Allow location while using the app to go online.');
      if (active()) await send();
    } catch (e) {
      fail(e);
    }
  }
  async function signOut() {
    setBusy(true);
    await stop();
    try {
      await api.logout(token);
      exit();
    } catch (e) {
      if (e instanceof api.ExpiredSession) exit();
      else {
        setError(explain(e));
        setBusy(false);
      }
    }
  }
  const ready = profile?.status === 'approved' && profile.emailVerified;
  return (
    <>
      <Text style={s.kicker}>DRIVER DESK</Text>
      <Text style={s.title}>{session.user.fullName || 'Your shift'}</Text>
      <View style={s.card}>
        <Text accessibilityLiveRegion="polite" style={s.heading}>
          {state === 'online'
            ? '● Online'
            : state === 'locating'
              ? 'Finding your location…'
              : 'Offline'}
        </Text>
        {profile && (
          <>
            <View style={s.row}>
              <Text style={s.note}>Driver review</Text>
              <Text style={s.label}>{profile.status}</Text>
            </View>
            <View style={s.row}>
              <Text style={s.note}>Email</Text>
              <Text style={s.label}>{profile.emailVerified ? 'Verified' : 'Unverified'}</Text>
            </View>
            <View style={s.row}>
              <Text style={s.note}>Vehicle</Text>
              <Text style={s.label}>
                {profile.vehicleType.replace('_', ' ')} · {profile.bagCapacity} bag units
              </Text>
            </View>
            {!ready && (
              <Text style={s.note}>
                Verify your email and wait for admin approval before going online.
              </Text>
            )}
          </>
        )}
        {!!last && <Text style={s.note}>Location updated at {last}</Text>}
        {!!error && (
          <Text accessibilityRole="alert" style={s.error}>
            {error}
          </Text>
        )}
        {state === 'offline' ? (
          <>
            <Button disabled={!ready || busy} title="Go online" onPress={start} />
            <Button quiet disabled={busy} title="Refresh status" onPress={refresh} />
          </>
        ) : (
          <Button title="Go offline" onPress={() => void stop()} disabled={busy} />
        )}
      </View>
      <Text style={s.note}>
        While online, NijoMart updates your location for dispatch. Leaving this app stops sharing.
        If the network drops, your last update expires after {profile?.maxAgeSeconds ?? 60} seconds.
      </Text>
      <Button quiet title="Sign out" onPress={signOut} disabled={busy} />
    </>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#F8F6EF', paddingTop: StatusBar.currentHeight },
  content: { padding: 24, gap: 18, maxWidth: 560, width: '100%', alignSelf: 'center' },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    flexWrap: 'wrap',
  },
  brand: { fontSize: 29, fontFamily: 'serif', fontWeight: 'bold', color: '#9B2732' },
  tag: {
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 2,
    color: '#164735',
    backgroundColor: '#DFEBE0',
    padding: 10,
    borderRadius: 10,
  },
  kicker: { marginTop: 22, fontWeight: '700', fontSize: 12, letterSpacing: 2, color: '#9B2732' },
  title: {
    fontSize: 36,
    lineHeight: 42,
    fontFamily: 'serif',
    fontWeight: 'bold',
    color: '#123E30',
  },
  card: {
    backgroundColor: 'white',
    borderWidth: 1,
    borderColor: '#DCE3D8',
    borderRadius: 24,
    padding: 20,
    gap: 13,
  },
  heading: { fontSize: 23, color: '#153E30', fontWeight: 'bold', marginBottom: 6 },
  label: { fontSize: 15, fontWeight: '600', color: '#193C30' },
  input: {
    borderColor: '#BBCBBF',
    borderWidth: 1,
    borderRadius: 12,
    padding: 14,
    fontSize: 17,
    color: '#173D32',
  },
  note: { color: '#53675C', fontSize: 14, lineHeight: 21 },
  error: { color: '#9B2732', lineHeight: 20 },
  btn: { borderRadius: 14, padding: 16, backgroundColor: '#154936', alignItems: 'center' },
  quiet: { backgroundColor: '#EEF3EC' },
  btnText: { color: 'white', fontWeight: '700', fontSize: 16 },
});
