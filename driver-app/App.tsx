import { useEffect, useState, useRef } from 'react';
import {
  AppState,
  Alert,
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
      {ready && <Trips token={token} online={state === 'online'} />}
      {profile && <DriverAccount token={token}/>}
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

function Trips({ token, online }: { token: string; online: boolean }) {
  const [data, setData] = useState<api.Work>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(Date.now);
  const [code, setCode] = useState('');
  const [revision, reload] = useState(0);
  const trip = data?.active;
  useEffect(() => {
    let live = true,
      loading = false;
    async function update() {
      if (loading || AppState.currentState !== 'active') return;
      loading = true;
      try {
        const next = await api.work(token);
        if (live) setData(next);
      } catch (e) {
        if (live) {
          setError(explain(e));
          setData(undefined);
        }
      } finally {
        loading = false;
      }
    }
    void update();
    const poll = setInterval(() => {
      if (online || trip || !data) void update();
    }, 4000);
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      live = false;
      clearInterval(tick);
      clearInterval(poll);
    };
  }, [token, online, revision, trip?.id, !!data]);
  async function run(action: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await action();
      setCode('');
    } catch (e) {
      setError(explain(e));
    } finally {
      setBusy(false);
      reload((x) => x + 1);
    }
  }
  const money = (p: string) => '₹' + (Number(p) / 100).toFixed(2);
  return (
    <View style={s.card}>
      <Text style={s.heading}>{trip ? 'Current trip' : 'Delivery offers'}</Text>
      {!!error && <Text style={s.error}>{error}</Text>}
      {data && <Text style={s.note}>Delivery earnings · {money(data.earnedPaise)}</Text>}
      {trip ? (
        <>
          <Text style={s.label}>Estimated pay · {money(trip.payPaise)}</Text>
 {trip.status==='assigned'&&trip.respondBy&&<><Text style={s.note}>Check in by {new Date(trip.respondBy).toLocaleTimeString()} or refresh location to keep this trip.</Text>
 <Button title="I’m still on this trip" disabled={busy} onPress={()=>void run(()=>api.tripAction(token,trip.id,'check-in'))}/></>}
 {trip.stops.some(stop=>stop.kind==='dropoff'&&stop.ready)&&(trip.reported?<Text style={s.note}>Customer unavailable report sent for review.</Text>:trip.arrivedAt?<><Text style={s.note}>Arrived at {new Date(trip.arrivedAt).toLocaleTimeString()}. Wait 10 minutes before reporting.</Text>
 <Button quiet title="Report unavailable customer" disabled={busy} onPress={()=>void run(()=>api.tripAction(token,trip.id,'unavailable'))}/></>:<Button quiet title="Mark arrival at customer pin" disabled={busy} onPress={()=>void run(()=>api.tripAction(token,trip.id,'arrive'))}/>)}
          {trip.stops.map((stop) => (
            <View key={stop.id} style={{ gap: 8 }}>
              <Text style={s.kicker}>{stop.kind.toUpperCase()}</Text>
              <Text style={s.label}>{stop.label}</Text>
              <Text style={s.note}>
                {stop.lat}, {stop.lng}
              </Text>
              {stop.kind === 'pickup' ? (
                <Button
                  title={stop.ready ? 'Confirm pickup' : 'Waiting for shop'}
                  disabled={!stop.ready || busy}
                  onPress={() =>
                    Alert.alert('Have you collected the items?', stop.label, [
                      { text: 'Back' },
                      {
                        text: 'Collected',
                        onPress: () => void run(() => api.pickup(token, stop.id)),
                      },
                    ])
                  }
                />
              ) : stop.ready ? (
                <>
                  <Text style={s.note}>Enter the customer’s six digits at handover.</Text>
                  <TextInput
                    style={s.input}
                    accessibilityLabel="Delivery code"
                    keyboardType="number-pad"
                    value={code}
                    maxLength={6}
                    onChangeText={(v) => setCode(v.replace(/\D/g, '').slice(0, 6))}
                  />
                  <Button
                    title="Confirm delivery"
                    disabled={busy || code.length !== 6}
                    onPress={() => void run(() => api.deliver(token, trip.id, code))}
                  />
                </>
              ) : (
                <Text style={s.note}>Collect all pickups first.</Text>
              )}
            </View>
          ))}
          {trip.status === 'assigned' && (
            <Button
              quiet
              title="Release trip"
              disabled={busy}
              onPress={() =>
                Alert.alert('Release this trip?', 'It will be offered to another driver.', [
                  { text: 'Keep' },
                  { text: 'Release', onPress: () => void run(() => api.release(token, trip.id)) },
                ])
              }
            />
          )}
        </>
      ) : online ? (
        <>
          {data?.offers.length === 0 && <Text style={s.note}>Waiting for nearby orders…</Text>}
          {data?.offers.map((f) => {
            const secs = Math.ceil((Date.parse(f.expiresAt) - now) / 1000);
            return (
              <View key={f.id} style={{ gap: 8 }}>
                <Text style={s.label}>
                  {money(f.payPaise)} · {f.kind.replace('_', ' ')}
                </Text>
                <Text style={s.note}>
                  {f.bags} bag units · {(f.distanceM / 1000).toFixed(1)} km order distance
                </Text>
                <Button
                  disabled={busy || secs <= 0}
                  title={secs > 0 ? 'Accept · ' + secs + 's' : 'Expired'}
                  onPress={() => void run(() => api.offer(token, f.id, 'accept'))}
                />
                <Button
                  quiet
                  disabled={busy || secs <= 0}
                  title="Decline"
                  onPress={() => void run(() => api.offer(token, f.id, 'reject'))}
                />
              </View>
            );
          })}
        </>
      ) : (
        <Text style={s.note}>Go online to receive offers.</Text>
      )}
    </View>
  );
}

function DriverAccount({token}:{token:string}){
 const [tab,select]=useState('Summary'),[revision,refresh]=useState(0),[offset,move]=useState(0);
 const [data,set]=useState<Awaited<ReturnType<typeof api.dashboard>>>();
 const [review,showReview]=useState<Awaited<ReturnType<typeof api.verification>>>();
 const [history,trips]=useState<Awaited<ReturnType<typeof api.history>>>([]);
 const [tickets,help]=useState<Awaited<ReturnType<typeof api.tickets>>>([]);
 const [message,write]=useState(''),[error,fail]=useState(''),[busy,lock]=useState(false);
 const [penalty,choose]=useState('');
 useEffect(()=>{
 let live=true;fail('');
 async function load(){
 const result=await api.dashboard(token);
 if(live)set(result);
 if(__DEV__&&(tab==='Profile'||tab==='Summary')){const v=await api.verification(token);if(live)showReview(v)}
 if(tab==='History'){const h=await api.history(token,offset);if(live)trips(h)}
 if(tab==='Help'){const t=await api.tickets(token);if(live)help(t)}
 }
 void load().catch(e=>{if(live)fail(explain(e))});
 return ()=>{live=false}
 },[tab,offset,revision,token]);
 const money=(value:string)=>'₹'+(Number(value)/100).toFixed(2);
 const p=data?.profile;
 async function submit(){
 lock(true);
 try{if(penalty)await api.explainPenalty(token,penalty,message.trim());else await api.support(token,message.trim());
 choose('');write('');refresh(x=>x+1)}catch(e){fail(explain(e))}finally{lock(false)}
 }
 return <View style={s.card}>
 <Text style={s.heading}>My account</Text>
 <View style={{flexDirection:'row',flexWrap:'wrap',gap:8}}>
 {['Summary','History','Earnings','Profile','Help'].map(t=><Pressable key={t} accessibilityRole="button" accessibilityState={{selected:t===tab}} disabled={busy} onPress={()=>{select(t);choose('');write('')}} style={{backgroundColor:t===tab?'#174939':'#EDF2EC',borderRadius:18,padding:10}}><Text style={{color:t===tab?'white':'#174939'}}>{t}</Text></Pressable>)}
 </View>
 {!!error&&<Text style={s.error}>{error}</Text>}
 {review?.profile.documents.filter(d=>d.alert).map(d=><Text key={d.id} style={s.error}>{d.type.replace(/_/g,' ')} · {d.alert} · {d.expiry}</Text>)}
 {tab==='Profile'&&review&&<>
 <Text style={s.label}>Review · {review.profile.state}</Text>
 {!!review.profile.note&&<Text style={s.note}>{review.profile.note}</Text>}
 <Text style={s.note}>Demo payout check · {review.payout?.verifiedAt?'Verified':review.payout?.failed?'Failed':review.payout?'Pending':'Not set'}</Text>
 <Text style={s.note}>Use the local Driver desk to submit fictional documents or change your test destination.</Text>
 </>}
 {tab==='Summary'&&p&&data&&<>
 <Text style={s.heading}>{money(data.totals.today)} today · IST</Text>
 <Text style={s.label}>{money(data.totals.week)} in 7 days</Text>
 <Text style={s.note}>{p.completed} delivered · {p.rating?p.rating+' ★ ('+p.ratings+')':'No ratings yet'}</Text>
 <Text style={s.note}>{p.cancellations} late cancellations in 7 days</Text>
 {!!p.lowerPriorityUntil&&Date.parse(p.lowerPriorityUntil)>Date.now()&&<Text style={s.error}>Reduced priority until {new Date(p.lowerPriorityUntil).toLocaleString()}</Text>}</>}
 {tab==='Profile'&&p&&data&&<>
 <Text style={s.label}>{p.name||'Driver'} · {p.status}</Text><Text style={s.note}>{p.phone} · {p.email} {p.emailVerified?'(verified)':''}</Text>
 <Text style={s.label}>{p.vehicle} · {p.registration||'No registration recorded'} · {p.capacity} bag units</Text>
 <Text style={s.kicker}>DOCUMENTS</Text>
 {data.documents.length===0&&<Text style={s.note}>No documents on file.</Text>}
 {data.documents.map((d,i)=><Text key={i} style={s.note}>{d.type} · {d.verifiedAt?'Verified':'Pending'}</Text>)}</>}
 {tab==='History'&&<>
 {history.length===0&&<Text style={s.note}>No more trips.</Text>}
 {history.map(h=><View key={h.id}><Text style={s.label}>{h.kind.replace('_',' ')} · {h.status} · {money(h.earned)}</Text><Text style={s.note}>{h.assignedAt&&new Date(h.assignedAt).toLocaleDateString()} · {h.reason||h.id}</Text></View>)}
 {offset>0&&<Button quiet title="Previous" onPress={()=>move(offset-10)}/>}
 {history.length===10&&<Button quiet title="Next" onPress={()=>move(offset+10)}/>}</>}
 {tab==='Earnings'&&data&&<>
 <Text style={s.heading}>{money(data.totals.lifetime)} net entries</Text>
 <Text style={s.note}>{money(data.totals.unbatched)} awaiting a payout batch</Text>
 {data.ledger.map(e=><Text style={s.label} key={e.id}>{new Date(e.createdAt).toLocaleDateString()} · {e.kind} · {money(e.amount)}</Text>)}
 <Text style={s.kicker}>PAYOUTS</Text>
 {!data.payouts.length&&<Text style={s.note}>No payouts yet.</Text>}
 {data.payouts.map(e=><View key={e.id}>
 <Text style={s.label}>{e.simulated?'Simulation · ':''}{new Date(e.cutoff).toLocaleDateString()} · {e.status} · {money(e.net)}</Text>
 <Text style={s.note}>Gross {money(e.gross)} · Deductions {money(e.deductions)}</Text>
 {e.due&&<Text style={s.note}>Target · {new Date(e.due).toLocaleString()}</Text>}
 {e.lines.map(l=><Text style={s.note} key={l.id}>{l.kind} {l.trip?.slice(0,8)} · {money(l.amount)}</Text>)}
 {e.reference&&<Text style={s.note}>{e.reference}</Text>}
 </View>)}
 <Text style={s.kicker}>PENALTIES</Text>
 {!data.penalties.length&&<Text style={s.note}>No penalties.</Text>}
 {data.penalties.map(e=><View key={e.id}><Text style={s.note}>{money(e.amount)} · {e.status} {e.explanation}</Text>
 {e.status==='proposed'&&<Button quiet title="Explain this penalty" onPress={()=>{choose(e.id);write('')}}/>}</View>)}</>}
 {(tab==='Help'||!!penalty)&&<>
 <Text style={s.note}>{penalty?'Explanation for '+penalty:'Contact operations'} · 5–{penalty?500:1000} characters. Keep codes and bank details private.</Text>
 <TextInput style={s.input} multiline accessibilityLabel="Message" value={message} maxLength={penalty?500:1000} onChangeText={write}/>
 <Button title={penalty?'Submit explanation':'Send help request'} disabled={busy||message.trim().length<5} onPress={()=>void submit()}/></>}
 {tab==='Help'&&tickets.map(t=><View key={t.id}><Text style={s.label}>{t.message}</Text><Text style={s.note}>{t.response||'Awaiting reply'}</Text></View>)}
 <Button quiet title="Refresh account" onPress={()=>refresh(x=>x+1)}/>
 </View>
}
