import { addSection, aluminiumAccount, cleanAluminiumName, DEFAULT_ALUMINIUM_FINISHES, FINISH_NAME_MAX, finishNameError, finishRateError, finishSetup, isAluminiumSection, newSectionError, SECTION_NAME_MAX, type AccountAmount, type AccountFinish, type AluminiumAccount, type AluminiumFinishRecord, type FinishDraft, type NewSection } from '@invento/shared';
import { randomUUID } from 'expo-crypto';
import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { DatePicker } from '@/components/date-picker';
import { FormError } from '@/components/form-error';
import { ActionButton, AppScreen } from '@/components/invento-ui';
import { PiecesField } from '@/components/pieces-field';
import { ChipRow, HeaderIconButton, ListHeader, StatStrip } from '@/components/screen-heading';
import { Ionicons } from '@/components/ui/icon';
import { activityRangeBounds, activityRangeLabel, activityRangeOptions, type ActivityRangeKind } from '@/services/activity-range';
import { appSession, createFinish, createProduct, fetchAluminiumAccount, fetchFinishes, fetchInventory, fetchProducts, recordOpeningStock, updateFinish, type InventoryRecord, type ProductRecord } from '@/services/api';
import { indiaDate } from '@/services/dashboard-summary';
import { formatMoney, formatQuantity, plural } from '@/services/format';
import { usePermissions } from '@/services/permissions';
import { HIDDEN_COST } from '@/services/cost-visibility-core';

const money = /^\d{0,10}(?:\.\d{0,2})?$/;
const kg = /^\d{0,9}(?:\.\d{0,3})?$/;
const amount = (value: AccountAmount) => formatQuantity(Number(value.kg), 'KG', value.pieces);
const messageOf = (error: unknown, fallback: string) => (error instanceof Error ? error.message : fallback);

type Data = { finishes: AluminiumFinishRecord[]; products: ProductRecord[]; inactive: ProductRecord[]; inventory: InventoryRecord[] };
type RangeKind = 'now' | Exclude<ActivityRangeKind, 'all'>;

export default function AluminiumScreen() {
  const router = useRouter();
  const { can } = usePermissions();
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState('');
  const [kind, setKind] = useState<RangeKind>('now');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [account, setAccount] = useState<{ key: string; value?: AluminiumAccount; error?: string } | null>(null);
  const [retry, setRetry] = useState(0);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [editing, setEditing] = useState<AluminiumFinishRecord | 'new' | null>(null);
  const [adding, setAdding] = useState(false);
  const request = useRef(0);

  const load = useCallback(async () => {
    const current = ++request.current;
    const session = appSession.current;
    if (!session) { setError('Sign in to view your aluminium sections.'); setLoading(false); return; }
    setLoading(true);
    setError('');
    try {
      const [finishes, products, inactive, inventory] = await Promise.all([fetchFinishes(session), fetchProducts(session, { status: 'ACTIVE' }), fetchProducts(session, { status: 'INACTIVE' }), fetchInventory(session)]);
      if (request.current !== current) return;
      setData({ finishes, products, inactive, inventory });
      // Stock may have moved, so a date range is worked out again too.
      setRetry((value) => value + 1);
    } catch (loadError) {
      if (request.current === current) setError(messageOf(loadError, 'Could not load aluminium sections.'));
    } finally {
      if (request.current === current) setLoading(false);
    }
  }, []);
  useFocusEffect(useCallback(() => { void load(); return () => { request.current += 1; }; }, [load]));

  const bounds = kind === 'now' ? null : activityRangeBounds({ kind, from, to });
  const rangeFrom = bounds?.from ?? '';
  const rangeTo = bounds?.to ?? '';
  const rangeKey = rangeFrom && rangeTo ? `${rangeFrom}|${rangeTo}|${retry}` : '';
  useEffect(() => {
    const session = appSession.current;
    if (!rangeKey || !session) return;
    let active = true;
    fetchAluminiumAccount(session, { from: rangeFrom, to: rangeTo })
      .then((value) => { if (active) setAccount({ key: rangeKey, value }); })
      .catch((loadError: unknown) => { if (active) setAccount({ key: rangeKey, error: messageOf(loadError, 'Could not load the kg account.') }); });
    return () => { active = false; };
  }, [rangeKey, rangeFrom, rangeTo]);

  const today = indiaDate(new Date());
  // Stock now comes from what the screen already holds, so it also works offline.
  const now = data ? aluminiumAccount({ from: today, to: today, finishes: data.finishes, products: [...data.products, ...data.inactive].filter(isAluminiumSection), stock: data.inventory, movements: [], access: { cost: can('pricing.view'), sales: false } }) : null;
  const ranged = rangeKey && account?.key === rangeKey ? account : null;
  const shown = kind === 'now' ? now : ranged?.value ?? null;
  const activeFinishes = data?.finishes.filter((finish) => finish.status === 'ACTIVE') ?? [];
  const inactiveFinishes = data?.finishes.filter((finish) => finish.status !== 'ACTIVE') ?? [];
  const mayRate = can('pricing.manage');
  const saved = (text: string) => { setNotice(text); void load(); };

  return (
    <AppScreen>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior="padding">
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <ListHeader title="Aluminium" back backFallback="/(tabs)/inventory" actions={activeFinishes.length ? <HeaderIconButton permission="products.create" variant="primary" icon="add" text="Section" label="Add section" onPress={() => { setNotice(''); setAdding(true); }} /> : undefined} />
        {notice ? <Text accessibilityRole="alert" style={styles.notice}>{notice}</Text> : null}
        {error ? <View style={styles.gap}><Text accessibilityRole="alert" style={styles.error}>{error}</Text><ActionButton title="Retry" variant="secondary" onPress={() => void load()} /></View> : null}
        {!data && loading ? <ActivityIndicator color="#176B50" style={styles.spinner} /> : null}

        {data && !data.finishes.length ? (mayRate ? <SetUp onDone={(count) => saved(`${plural(count, 'finish', 'finishes')} set up. Add your first section next.`)} /> : (
          <View style={styles.card}><Text style={styles.title}>Aluminium is not set up yet</Text><Text style={styles.help}>Ask the shop owner to add the finishes and their rates per kg.</Text></View>
        )) : null}

        {data?.finishes.length && now ? <>
          <StatStrip items={[
            { label: 'Kg in stock', value: formatQuantity(Number(now.total.stock.kg), 'KG') },
            { label: 'Pieces', value: String(now.total.stock.pieces) },
            { label: 'Value at cost', value: now.total.valueAtCost === null ? HIDDEN_COST : formatMoney(Number(now.total.valueAtCost)), tone: 'blue' as const },
            { label: 'At selling rate', value: formatMoney(Number(now.total.valueAtSelling)), tone: 'blue' as const },
          ]} note="All finishes, now. Values are before GST." />
          <ChipRow label="Period of the kg account" options={[{ kind: 'now' as const, label: 'Stock now' }, ...activityRangeOptions.filter((option) => option.kind !== 'all')].map((option) => ({ key: option.kind, label: option.label, selected: kind === option.kind, onPress: () => setKind(option.kind as RangeKind) }))} />
          {kind === 'custom' ? <View style={styles.pair}>
            <DatePicker value={from} onChange={setFrom} title="Select from date" placeholder="From" style={styles.flex} />
            <DatePicker value={to} onChange={setTo} title="Select to date" placeholder="To" style={styles.flex} />
          </View> : null}
          {kind !== 'now' ? (!rangeKey ? <Text style={styles.help}>Choose both dates to see the kg account.</Text>
            : ranged?.error ? <View style={styles.gap}><Text accessibilityRole="alert" style={styles.error}>{ranged.error}</Text><ActionButton title="Retry" variant="secondary" onPress={() => setRetry((value) => value + 1)} /></View>
              : !ranged ? <ActivityIndicator color="#176B50" style={styles.spinner} /> : <Text style={styles.period}>Kg account, {activityRangeLabel(bounds)}</Text>) : null}

          {shown?.finishes.map((finish) => <FinishCard key={finish.finishId} finish={finish} range={kind !== 'now'} open={!!open[finish.finishId]} onToggle={() => setOpen((current) => ({ ...current, [finish.finishId]: !current[finish.finishId] }))} onRate={mayRate ? () => { const record = data.finishes.find((entry) => entry.id === finish.finishId); setNotice(''); if (record) setEditing(record); } : undefined} onSection={(id) => router.push(`/product/${id}`)} />)}

          {mayRate ? <ActionButton title="Add finish" variant="secondary" onPress={() => { setNotice(''); setEditing('new'); }} /> : null}
          {mayRate && inactiveFinishes.length ? <View style={styles.card}>
            <Text style={styles.title}>Inactive finishes</Text>
            {inactiveFinishes.map((finish) => <Pressable key={finish.id} accessibilityRole="button" accessibilityLabel={`Change ${finish.name}`} onPress={() => setEditing(finish)} style={styles.row}><Text style={styles.flex}>{finish.name}</Text><Text style={styles.link}>Change ›</Text></Pressable>)}
          </View> : null}
        </> : null}
      </ScrollView>
      </KeyboardAvoidingView>
      {editing ? <FinishModal finish={editing === 'new' ? null : editing} sections={editing === 'new' ? [] : data?.products.filter((product) => product.finishId === editing.id) ?? []} onClose={() => setEditing(null)} onSaved={(text) => { setEditing(null); saved(text); }} /> : null}
      {adding && data ? <SectionModal finishes={activeFinishes} products={[...data.products, ...data.inactive]} onClose={() => setAdding(false)} onSaved={(text) => { setAdding(false); saved(text); }} onPartly={() => void load()} /> : null}
    </AppScreen>
  );
}

function FinishCard({ finish, range, open, onToggle, onRate, onSection }: { finish: AccountFinish; range: boolean; open: boolean; onToggle: () => void; onRate?: () => void; onSection: (productId: string) => void }) {
  const lines: [string, AccountAmount, string | null][] = [
    ['Opening', finish.opening, null],
    ['Bought', finish.bought, null],
    ['Sold', finish.sold, null],
    ['Returned by customers', finish.returnedIn, null],
    ['Returned to suppliers', finish.returnedOut, null],
    ['Stock added or corrected', finish.adjusted, null],
    ['Closing', finish.closing, null],
  ];
  const always = new Set(['Opening', 'Bought', 'Sold', 'Closing']);
  return (
    <View style={styles.card}>
      <View style={styles.cardHead}>
        <View style={styles.flex}>
          <Text accessibilityRole="header" style={styles.title}>{finish.name}{finish.status !== 'ACTIVE' ? ' (inactive)' : ''}</Text>
          <Text style={styles.help}>{formatMoney(Number(finish.sellingRate))} / kg</Text>
        </View>
        {onRate ? <Pressable accessibilityRole="button" accessibilityLabel={`Change the ${finish.name} rate`} onPress={onRate} style={styles.smallButton}><Text style={styles.link}>Change rate</Text></Pressable> : null}
      </View>
      {range ? <>
        {lines.filter(([label, value]) => always.has(label) || Number(value.kg) || value.pieces).map(([label, value]) => <Line key={label} label={label} value={amount(value)} strong={label === 'Closing'} />)}
        <Line label="Purchases, less returns" value={finish.purchaseAmount === null ? HIDDEN_COST : formatMoney(Number(finish.purchaseAmount))} />
        {finish.saleAmount !== null ? <Line label="Sales, less returns" value={formatMoney(Number(finish.saleAmount))} /> : null}
      </> : <>
        <Text style={styles.big}>{amount(finish.stock)}</Text>
        <Line label="Value at cost" value={finish.valueAtCost === null ? HIDDEN_COST : formatMoney(Number(finish.valueAtCost))} />
        <Line label="Value at selling rate" value={formatMoney(Number(finish.valueAtSelling))} />
      </>}
      {finish.sections.length ? <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} accessibilityLabel={`${open ? 'Hide' : 'Show'} ${finish.name} sections`} onPress={onToggle} style={styles.row}>
        <Text style={[styles.link, styles.flex]}>{plural(finish.sections.length, 'section')}</Text>
        <Ionicons name={open ? 'chevron-up' : 'chevron-down'} size={18} color="#176B50" />
      </Pressable> : <Text style={styles.help}>No sections in this finish yet.</Text>}
      {open ? finish.sections.map((section) => (
        <Pressable key={section.productId} accessibilityRole="button" accessibilityLabel={`Open ${section.name}`} onPress={() => onSection(section.productId)} style={styles.row}>
          <View style={styles.flex}>
            <Text style={styles.name}>{section.section}{section.status !== 'ACTIVE' ? ' (inactive)' : ''}</Text>
            <Text style={styles.help}>{range ? `Bought ${amount(section.bought)} · Sold ${amount(section.sold)}` : `${formatMoney(Number(section.sellingPrice))} / kg${section.usesFinishRate ? '' : ' · special rate'}`}</Text>
          </View>
          <Text style={styles.name}>{amount(range ? section.closing : section.stock)}</Text>
        </Pressable>
      )) : null}
    </View>
  );
}

const Line = ({ label, value, strong }: { label: string; value: string; strong?: boolean }) => <View style={styles.line}><Text style={[styles.lineLabel, strong && styles.name]}>{label}</Text><Text style={styles.name}>{value}</Text></View>;

function Field({ label, value, onChange, placeholder, decimal, maxLength, disabled }: { label: string; value: string; onChange: (value: string) => void; placeholder?: string; decimal?: RegExp; maxLength?: number; disabled?: boolean }) {
  return <View style={styles.flex}>
    <Text style={styles.label}>{label}</Text>
    <TextInput accessibilityLabel={label} editable={!disabled} value={value} onChangeText={(next) => { if (!decimal || decimal.test(next)) onChange(next); }} keyboardType={decimal ? 'decimal-pad' : 'default'} placeholder={placeholder} placeholderTextColor="#9CA3AF" maxLength={maxLength} style={styles.input} />
  </View>;
}

function SetUp({ onDone }: { onDone: (count: number) => void }) {
  // The ids stay the same on a retry, so a finish is never added twice.
  const [drafts, setDrafts] = useState<FinishDraft[]>(() => DEFAULT_ALUMINIUM_FINISHES.map((name) => ({ id: randomUUID(), name, rate: '' })));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const save = async () => {
    const session = appSession.current;
    if (!session || busy) return;
    const setup = finishSetup(drafts);
    if (setup.error) { setError(setup.error); return; }
    setBusy(true);
    setError('');
    try {
      for (const finish of setup.finishes) await createFinish(session, finish);
      onDone(setup.finishes.length);
    } catch (saveError) {
      setError(messageOf(saveError, 'Could not set up the finishes.'));
    } finally {
      setBusy(false);
    }
  };
  return <View style={styles.card}>
    <Text style={styles.title}>Set up aluminium</Text>
    <Text style={styles.help}>Enter the selling rate per kg of each finish, before GST. Leave one blank to add it later. Every section you add follows the rate of its finish, unless you give it a special rate.</Text>
    {drafts.map((draft) => <Field key={draft.id} label={`${draft.name} rate / kg`} value={draft.rate} disabled={busy} decimal={money} placeholder="e.g. 280" onChange={(rate) => { setDrafts((current) => current.map((entry) => (entry.id === draft.id ? { ...entry, rate } : entry))); setError(''); }} />)}
    <FormError message={error} style={styles.formError} />
    <ActionButton fullWidth title={busy ? 'Saving…' : 'Set up finishes'} disabled={busy} onPress={() => void save()} />
  </View>;
}

function Sheet({ title, busy, onClose, children }: { title: string; busy: boolean; onClose: () => void; children: ReactNode }) {
  const insets = useSafeAreaInsets();
  return <Modal visible transparent statusBarTranslucent animationType="slide" onRequestClose={() => { if (!busy) onClose(); }}>
    <KeyboardAvoidingView behavior="padding" style={[styles.backdrop, { paddingTop: insets.top + 12 }]}>
      <View accessibilityViewIsModal style={[styles.sheet, { paddingBottom: 16 + insets.bottom }]}>
        <View style={styles.cardHead}><Text accessibilityRole="header" style={[styles.title, styles.flex]}>{title}</Text><Pressable accessibilityRole="button" accessibilityLabel="Close" disabled={busy} onPress={onClose} style={styles.close}><Ionicons name="close" size={22} color="#24332A" /></Pressable></View>
        <ScrollView keyboardShouldPersistTaps="handled" style={styles.sheetScroll} contentContainerStyle={{ gap: 10 }}>{children}</ScrollView>
      </View>
    </KeyboardAvoidingView>
  </Modal>;
}

function FinishModal({ finish, sections, onClose, onSaved }: { finish: AluminiumFinishRecord | null; sections: ProductRecord[]; onClose: () => void; onSaved: (notice: string) => void }) {
  const [id] = useState(() => finish?.id ?? randomUUID());
  const [name, setName] = useState(finish?.name ?? '');
  const [rate, setRate] = useState(finish ? String(Number(finish.sellingRate)) : '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const following = sections.filter((section) => section.usesFinishRate).length;
  const run = async (work: (session: NonNullable<typeof appSession.current>) => Promise<string>) => {
    const session = appSession.current;
    if (!session || busy) return;
    setBusy(true);
    setError('');
    try { onSaved(await work(session)); } catch (saveError) { setError(messageOf(saveError, 'Could not save the finish.')); setBusy(false); }
  };
  const save = () => {
    const problem = finishNameError(name) || finishRateError(rate);
    if (problem) { setError(problem); return; }
    const label = cleanAluminiumName(name);
    void run(async (session) => {
      if (!finish) { await createFinish(session, { id, name: label, sellingRate: rate.trim() }); return `${label} added.`; }
      const { repriced } = await updateFinish(session, id, { ...(label === finish.name ? {} : { name: label }), ...(Number(rate) === Number(finish.sellingRate) ? {} : { sellingRate: rate.trim() }) });
      return `${label} saved.${repriced.length ? ` ${plural(repriced.length, 'section')} now ${repriced.length === 1 ? 'sells' : 'sell'} at ${formatMoney(Number(rate))} / kg.` : ''}`;
    });
  };
  const active = finish?.status === 'ACTIVE';
  return <Sheet title={finish ? `Change ${finish.name}` : 'Add finish'} busy={busy} onClose={onClose}>
    <Field label="Finish name" value={name} onChange={(value) => { setName(value); setError(''); }} placeholder="e.g. Brown" maxLength={FINISH_NAME_MAX} disabled={busy} />
    <Field label="Selling rate / kg, before GST" value={rate} onChange={(value) => { setRate(value); setError(''); }} decimal={money} placeholder="e.g. 280" disabled={busy} />
    {finish ? <Text style={styles.help}>{following ? `${plural(following, 'section')} will use the new rate. ` : ''}Sections with a special rate and saved bills do not change.</Text> : null}
    <FormError message={error} style={styles.formError} />
    <ActionButton fullWidth title={busy ? 'Saving…' : finish ? 'Save' : 'Add finish'} disabled={busy} onPress={save} />
    {finish && (!active || !sections.length) ? <ActionButton fullWidth variant="secondary" title={active ? 'Deactivate finish' : 'Reactivate finish'} disabled={busy} onPress={() => void run(async (session) => { await updateFinish(session, id, { status: active ? 'INACTIVE' : 'ACTIVE' }); return `${finish.name} is now ${active ? 'inactive' : 'active'}.`; })} /> : null}
  </Sheet>;
}

function SectionModal({ finishes, products, onClose, onSaved, onPartly }: { finishes: AluminiumFinishRecord[]; products: ProductRecord[]; onClose: () => void; onSaved: (notice: string) => void; onPartly: () => void }) {
  const { can } = usePermissions();
  const mayOpen = can('inventory.adjust');
  const [form, setForm] = useState<NewSection>({ section: '', finishes: {}, purchasePrice: '', gstRate: '18', hsnCode: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const change = (next: Partial<NewSection>) => { setForm((current) => ({ ...current, ...next })); setError(''); };
  const save = async () => {
    const session = appSession.current;
    if (!session || busy) return;
    const problem = newSectionError(form, finishes, products);
    if (problem) { setError(problem); return; }
    setBusy(true);
    setError('');
    const result = await addSection(form, finishes, products, { create: (product) => createProduct(session, product), open: mayOpen ? (id, quantity, pieces) => recordOpeningStock(session, id, quantity, pieces) : undefined });
    const added = result.added.map((product) => product.name).join(', ');
    // A finish that was not added stays ticked, so pressing Add again retries only that one.
    const left = Object.fromEntries(Object.entries(form.finishes).filter(([id]) => !result.addedFinishIds.includes(id)));
    if (!Object.keys(left).length) { onSaved([added && `Added ${added}.`, ...result.problems].filter(Boolean).join(' ')); return; }
    setForm((current) => ({ ...current, finishes: left }));
    setError([added && `Added ${added}.`, ...result.problems].filter(Boolean).join(' '));
    setBusy(false);
    if (added) onPartly();
  };
  return <Sheet title="Add section" busy={busy} onClose={onClose}>
    <Field label="Section name" value={form.section} onChange={(section) => change({ section })} placeholder="e.g. 3 Track Top" maxLength={SECTION_NAME_MAX} disabled={busy} />
    <Text style={styles.label}>Finishes you stock it in</Text>
    {finishes.map((finish) => {
      const opening = form.finishes[finish.id];
      const toggle = () => { const next = { ...form.finishes }; if (opening) delete next[finish.id]; else next[finish.id] = { kg: '', pieces: '' }; change({ finishes: next }); };
      return <View key={finish.id} style={[styles.choice, opening && styles.choiceOn]}>
        <Pressable accessibilityRole="checkbox" accessibilityLabel={finish.name} accessibilityState={{ checked: !!opening }} aria-checked={!!opening} disabled={busy} onPress={toggle} style={styles.check}>
          <Ionicons name={opening ? 'checkbox' : 'square-outline'} size={22} color="#176B50" />
          <Text style={[styles.name, styles.flex]}>{finish.name}</Text>
          <Text style={styles.help}>{formatMoney(Number(finish.sellingRate))} / kg</Text>
        </Pressable>
        {opening && mayOpen ? <View style={styles.pair}>
          <Field label="Opening kg" value={opening.kg} decimal={kg} placeholder="0" disabled={busy} onChange={(value) => change({ finishes: { ...form.finishes, [finish.id]: { ...opening, kg: value } } })} />
          <PiecesField label="Opening pieces" name={finish.name} value={opening.pieces} disabled={busy} showHelp={false} style={styles.openingPieces} onChange={(value) => change({ finishes: { ...form.finishes, [finish.id]: { ...opening, pieces: value } } })} />
        </View> : null}
      </View>;
    })}
    <Text style={styles.help}>Each finish gets its own stock and follows its finish rate. You can give a section a special rate on its product page.</Text>
    <Field label="Purchase price / kg, before GST" value={form.purchasePrice} decimal={money} placeholder="0.00" disabled={busy} onChange={(purchasePrice) => change({ purchasePrice })} />
    <View style={styles.pair}>
      <Field label="GST rate (%)" value={form.gstRate} decimal={/^\d{0,3}(?:\.\d{0,2})?$/} disabled={busy} onChange={(gstRate) => change({ gstRate })} />
      <Field label="HSN code (optional)" value={form.hsnCode} decimal={/^[\d ]{0,10}$/} placeholder="e.g. 7604" disabled={busy} onChange={(hsnCode) => change({ hsnCode })} />
    </View>
    <FormError message={error} style={styles.formError} />
    <ActionButton fullWidth title={busy ? 'Adding…' : 'Add section'} disabled={busy} onPress={() => void save()} />
  </Sheet>;
}

const styles = StyleSheet.create({
  content: { width: '100%', maxWidth: 680, alignSelf: 'center', padding: 16, paddingBottom: 40, gap: 12 },
  flex: { flex: 1, minWidth: 0 },
  gap: { gap: 10 },
  spinner: { paddingVertical: 24 },
  pair: { flexDirection: 'row', gap: 10, alignItems: 'flex-start' },
  notice: { backgroundColor: '#E9F9F1', color: '#0F766E', borderRadius: 10, padding: 12, fontSize: 13, lineHeight: 19 },
  error: { color: '#A74737', fontSize: 13, lineHeight: 19 },
  formError: { marginBottom: 0 },
  period: { color: '#43554B', fontSize: 13, fontWeight: '700' },
  card: { backgroundColor: '#FFFFFF', borderRadius: 16, borderWidth: 1, borderColor: '#E5E7EB', padding: 14, gap: 8 },
  cardHead: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  title: { color: '#24332A', fontSize: 17, fontWeight: '800' },
  big: { color: '#176B50', fontSize: 22, fontWeight: '800' },
  help: { color: '#737B77', fontSize: 12, lineHeight: 18 },
  link: { color: '#176B50', fontSize: 13, fontWeight: '700' },
  name: { color: '#24332A', fontSize: 14, fontWeight: '700' },
  smallButton: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 12, borderRadius: 10, borderWidth: 1, borderColor: '#DFE5E1' },
  line: { flexDirection: 'row', justifyContent: 'space-between', gap: 12 },
  lineLabel: { flex: 1, color: '#58665E', fontSize: 13 },
  row: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 8, borderTopWidth: 1, borderTopColor: '#F0F2F0' },
  label: { color: '#43554B', fontSize: 12, fontWeight: '700', marginBottom: 5 },
  input: { minHeight: 44, paddingHorizontal: 12, borderRadius: 10, borderWidth: 1, borderColor: '#DFE5E1', color: '#24332A', backgroundColor: '#FFFFFF', fontSize: 14 },
  openingPieces: { flex: 1, minWidth: 0, marginTop: 0 },
  choice: { borderWidth: 1, borderColor: '#DFE5E1', borderRadius: 12, padding: 10, gap: 8 },
  choiceOn: { borderColor: '#9ABCA8', backgroundColor: '#F6FAF7' },
  check: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 10 },
  backdrop: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(22, 34, 27, 0.45)' },
  sheet: { width: '100%', maxWidth: 680, alignSelf: 'center', maxHeight: '100%', flexShrink: 1, padding: 16, borderTopLeftRadius: 20, borderTopRightRadius: 20, backgroundColor: '#FFFFFF' },
  sheetScroll: { flexGrow: 0, flexShrink: 1, marginTop: 8 },
  close: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
});
