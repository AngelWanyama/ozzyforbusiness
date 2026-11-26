import { useState, useEffect } from 'react';
import api from '../api/client';

function Icon({ name, className = '' }: { name: string; className?: string }) {
  return <span className={`material-symbols-outlined ${className}`}>{name}</span>;
}

interface Txn {
  id?: string | number;
  type?: string;
  intent?: string;
  description?: string;
  item?: string;
  category?: string;
  amount?: number | string;
  quantity?: number;
  transaction_date?: string;
  created_at?: string;
  date?: string;
}

type DateRange = 'all' | 'today' | 'week' | 'month';

interface EditForm {
  description: string;
  amount: string;
  quantity: string;
  category: string;
  date: string;
}

export default function Transactions() {
  const [txns, setTxns] = useState<Txn[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [cur, setCur] = useState('UGX');
  const [range, setRange] = useState<DateRange>('all');
  const [filterOpen, setFilterOpen] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [role, setRole] = useState('owner');
  // Correcting an entry: an edit form open on one row, and the plain yes/no on a delete.
  const [editing, setEditing] = useState<string | null>(null);
  const [form, setForm] = useState<EditForm | null>(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState('');
  const [actionError, setActionError] = useState('');

  // Everything on screen is read back from the server. After an edit or a delete the list (and
  // the totals the rest of the app shows) are re-fetched, never patched by hand, so a correction
  // that moved stock or profit is visible as the server actually recorded it.
  const loadActivity = async () => {
    setError('');
    try {
      const res: any = await api.getTransactions();
      const items = res?.items || res || [];
      setTxns(Array.isArray(items) ? items : []);
      const summary: any = await api.getReportSummary().catch(() => null);
      if (summary?.currency) setCur(summary.currency);
    } catch {
      setError("Couldn't load your activity. Please try again.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    api.getMe().then((u: any) => setRole(u?.role || 'owner')).catch(() => {});
    api.getReportSummary().then((s: any) => { if (s?.currency) setCur(s.currency); }).catch(() => {});
    loadActivity();
  }, []);

  const isInflow = (t: Txn) => (t.type || t.intent) === 'sale';
  const titleOf = (t: Txn) => t.description || t.item || 'Transaction';
  const catOf = (t: Txn) => t.category || '';
  // The backend sends naive UTC timestamps with no "Z"/offset (e.g. "2026-08-02T17:13:31"), which
  // JavaScript's Date parser otherwise treats as *local* time rather than UTC — silently skewing
  // every timestamp by the browser's UTC offset. Appending "Z" when it's missing fixes that.
  const dateOf = (t: Txn) => {
    const raw = t.transaction_date || t.created_at || t.date;
    if (!raw) return new Date();
    const hasTz = /Z$|[+-]\d{2}:?\d{2}$/.test(raw);
    return new Date(hasTz ? raw : `${raw}Z`);
  };
  const amountOf = (t: Txn) => Number(t.amount || 0);
  const qtyOf = (t: Txn) => Number(t.quantity || 0);
  const money = (n: number) => `${cur} ${Number(n || 0).toLocaleString()}`;
  const idOf = (t: Txn) => (t.id == null ? '' : String(t.id));

  // Warm, plain-language explanation using only real data
  const explain = (t: Txn) => {
    const name = titleOf(t);
    const total = amountOf(t);
    const qty = qtyOf(t);
    if (isInflow(t)) {
      if (qty > 1) {
        const each = Math.round(total / qty);
        return `You sold ${qty} ${name}, each at ${money(each)}. That brought in ${money(total)}.`;
      }
      return `You sold ${name}. That brought in ${money(total)}.`;
    } else {
      if (qty > 1) {
        const each = Math.round(total / qty);
        return `You bought ${qty} ${name}, each at ${money(each)}. Money went out: ${money(total)}.`;
      }
      return `You bought ${name}. Money went out: ${money(total)}.`;
    }
  };

  // ─── Correcting an entry (owner only; a Worker never gets these buttons) ──────────────────
  const canCorrect = role === 'owner';

  const openEdit = (t: Txn) => {
    setActionError('');
    setNotice('');
    setEditing(idOf(t));
    setForm({
      description: titleOf(t),
      amount: String(amountOf(t)),
      quantity: String(qtyOf(t) || 1),
      category: catOf(t),
      date: dateOf(t).toISOString().slice(0, 10),
    });
  };

  const closeEdit = () => { setEditing(null); setForm(null); setActionError(''); };

  const saveEdit = async (t: Txn) => {
    const id = idOf(t);
    if (!form || !id) return;
    setSaving(true);
    setActionError('');
    try {
      // Only what actually changed is sent, so the server never re-snapshots a figure the owner
      // didn't touch.
      const payload: any = {};
      const description = form.description.trim();
      if (description && description !== (t.description || '')) payload.description = description;

      const amount = Number(form.amount);
      if (!Number.isFinite(amount) || amount < 0) throw new Error('Enter the amount as a number.');
      if (amount !== amountOf(t)) payload.amount = amount;

      if (isInflow(t) && form.quantity.trim() !== '') {
        const qty = Number(form.quantity);
        if (!Number.isFinite(qty) || qty <= 0) throw new Error('Enter a quantity of 1 or more.');
        if (qty !== qtyOf(t)) payload.quantity = qty;
      }

      const category = form.category.trim();
      if (category !== catOf(t)) payload.category = category;

      const originalDate = dateOf(t).toISOString().slice(0, 10);
      if (form.date && form.date !== originalDate) {
        // Keep the entry's original time of day, only the day itself is being corrected.
        const raw = t.transaction_date || t.created_at || t.date || '';
        const timePart = raw.includes('T') ? raw.split('T')[1].slice(0, 8) : '00:00:00';
        payload.transaction_date = `${form.date}T${timePart}`;
      }

      if (Object.keys(payload).length === 0) { closeEdit(); return; }

      await api.updateTransaction(id, payload);
      closeEdit();
      setNotice('Corrected. Your stock and figures are updated.');
      await loadActivity();
    } catch (e: any) {
      setActionError(e?.message || "Couldn't save that change. Please try again.");
    } finally {
      setSaving(false);
    }
  };

  const removeEntry = async (t: Txn) => {
    const id = idOf(t);
    if (!id) return;
    // Asked once, plainly. No second dialog, no Ozzy confirmation — it is her own record.
    if (!window.confirm("Delete this entry? This can't be undone.")) return;
    setActionError('');
    setNotice('');
    try {
      const res: any = await api.deleteTransaction(id);
      setExpanded(null);
      setNotice(res?.message || 'Deleted. Your stock and figures are updated.');
      await loadActivity();
    } catch (e: any) {
      setActionError(e?.message || "Couldn't delete that entry. Please try again.");
    }
  };

  const matchesSearch = (t: Txn) => {
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    const dateStr = dateOf(t).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' }).toLowerCase();
    const haystack = [titleOf(t).toLowerCase(), catOf(t).toLowerCase(), String(amountOf(t)), amountOf(t).toLocaleString(), dateStr].join(' ');
    return haystack.includes(q);
  };

  // Day boundaries computed in UTC, not the browser's local timezone — this matches how
  // app/api/api_v1/endpoints/reports.py computes "today"/"this week"/"this month" server-side
  // (datetime.utcnow()), so Activities and Reports agree on what counts as "today" instead of
  // each using a different clock.
  const now = new Date();
  const startOfToday = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const startOfYesterday = startOfToday - 86400000;
  const startOfWeek = startOfToday - 6 * 86400000;
  const startOfMonth = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1);

  const matchesRange = (t: Txn) => {
    const d = dateOf(t).getTime();
    if (range === 'today') return d >= startOfToday;
    if (range === 'week') return d >= startOfWeek;
    if (range === 'month') return d >= startOfMonth;
    return true;
  };

  const filtered = txns.filter(t => matchesSearch(t) && matchesRange(t));

  const today: Txn[] = [];
  const yesterday: Txn[] = [];
  const earlier: Txn[] = [];
  [...filtered]
    .sort((a, b) => dateOf(b).getTime() - dateOf(a).getTime())
    .forEach(t => {
      const d = dateOf(t).getTime();
      if (d >= startOfToday) today.push(t);
      else if (d >= startOfYesterday) yesterday.push(t);
      else earlier.push(t);
    });

  const timeLabel = (t: Txn) => dateOf(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const rowKey = (t: Txn, i: number) => String(t.id ?? `${titleOf(t)}-${i}`);

  const inputClass = 'w-full h-[44px] px-3 bg-surface-container-lowest rounded-lg border border-outline-variant focus:ring-2 focus:ring-primary-container transition-all font-body-md outline-none';

  const EditFormFields = ({ t }: { t: Txn }) => {
    if (!form) return null;
    return (
      <div className="mt-md space-y-2">
        <label className="block">
          <span className="font-label-md text-label-md text-outline">What was it</span>
          <input
            className={inputClass}
            value={form.description}
            onChange={e => setForm({ ...form, description: e.target.value })}
            placeholder="e.g. Dress"
          />
        </label>
        <div className="flex gap-2">
          <label className="block flex-1">
            <span className="font-label-md text-label-md text-outline">Amount ({cur})</span>
            <input
              className={inputClass}
              inputMode="decimal"
              value={form.amount}
              onChange={e => setForm({ ...form, amount: e.target.value })}
            />
          </label>
          {isInflow(t) && (
            <label className="block w-[110px]">
              <span className="font-label-md text-label-md text-outline">Quantity</span>
              <input
                className={inputClass}
                inputMode="decimal"
                value={form.quantity}
                onChange={e => setForm({ ...form, quantity: e.target.value })}
              />
            </label>
          )}
        </div>
        <div className="flex gap-2">
          <label className="block flex-1">
            <span className="font-label-md text-label-md text-outline">Category</span>
            <input
              className={inputClass}
              value={form.category}
              onChange={e => setForm({ ...form, category: e.target.value })}
              placeholder="e.g. Transport"
            />
          </label>
          <label className="block w-[150px]">
            <span className="font-label-md text-label-md text-outline">Date</span>
            <input
              className={inputClass}
              type="date"
              value={form.date}
              onChange={e => setForm({ ...form, date: e.target.value })}
            />
          </label>
        </div>
        {isInflow(t) && (
          <p className="font-body-md text-body-md text-outline">
            Changing the quantity or product moves your stock to match.
          </p>
        )}
        <div className="flex items-center gap-2 pt-1">
          <button
            onClick={() => saveEdit(t)}
            disabled={saving}
            className="px-md py-2 rounded-lg bg-primary text-white font-label-md text-label-md active:scale-95 transition-transform disabled:opacity-60"
          >
            {saving ? 'Saving...' : 'Save change'}
          </button>
          <button
            onClick={closeEdit}
            disabled={saving}
            className="px-md py-2 rounded-lg bg-surface-container-lowest border border-outline-variant font-label-md text-label-md text-on-surface-variant active:scale-95 transition-transform"
          >
            Cancel
          </button>
        </div>
      </div>
    );
  };

  const Row = ({ t, k }: { t: Txn; k: string }) => {
    const inflow = isInflow(t);
    const open = expanded === k;
    return (
      <div className="bg-surface-container-lowest rounded-xl border border-outline-variant hover:bg-surface-container-low transition-colors overflow-hidden">
        <button
          onClick={() => setExpanded(open ? null : k)}
          className="w-full flex items-center p-md text-left active:scale-[0.99] duration-200 ease-out-expo"
        >
          <div className={`w-12 h-12 rounded-full flex items-center justify-center mr-md ${inflow ? 'bg-green-100' : 'bg-red-100'}`}>
            <Icon name={inflow ? 'arrow_upward' : 'arrow_downward'} className={inflow ? 'text-green-600' : 'text-red-600'} />
          </div>
          <div className="flex-1 min-w-0">
            <p className="font-semibold text-on-surface truncate">{titleOf(t)}</p>
            <p className="text-sm text-on-surface-variant truncate">{timeLabel(t)}</p>
          </div>
          <div className="text-right ml-sm flex items-center gap-1">
            <p className={`font-bold ${inflow ? 'text-green-600' : 'text-red-600'}`}>
              {inflow ? '+' : '-'}{money(amountOf(t))}
            </p>
            <Icon name={open ? 'expand_less' : 'expand_more'} className="text-outline" />
          </div>
        </button>
        {open && (
          <div className="px-md pb-md pt-0">
            <div className="bg-surface-container-low rounded-lg p-md">
              <p className="font-body-md text-body-md text-on-surface">{explain(t)}</p>
              {catOf(t) && (
                <p className="mt-2 font-label-md text-label-md text-outline">Category: {catOf(t)}</p>
              )}
              {canCorrect && idOf(t) && editing !== k && (
                <div className="mt-md flex items-center gap-2">
                  <button
                    onClick={() => openEdit(t)}
                    className="flex items-center gap-1 px-md py-2 rounded-lg bg-surface-container-lowest border border-outline-variant font-label-md text-label-md text-on-surface active:scale-95 transition-transform"
                  >
                    <Icon name="edit" className="text-[18px]" /> Edit
                  </button>
                  <button
                    onClick={() => removeEntry(t)}
                    className="flex items-center gap-1 px-md py-2 rounded-lg bg-surface-container-lowest border border-outline-variant font-label-md text-label-md text-red-600 active:scale-95 transition-transform"
                  >
                    <Icon name="delete" className="text-[18px]" /> Delete
                  </button>
                </div>
              )}
              {canCorrect && editing === k && <EditFormFields t={t} />}
            </div>
          </div>
        )}
      </div>
    );
  };

  const Group = ({ title, list }: { title: string; list: Txn[] }) => (
    <div>
      <h3 className="font-label-md text-label-md text-outline uppercase tracking-wider mb-sm">{title}</h3>
      <div className="space-y-xs">
        {list.map((t, i) => { const k = rowKey(t, i); return <Row key={k} t={t} k={k} />; })}
      </div>
    </div>
  );

  const rangeLabels: Record<DateRange, string> = { all: 'All time', today: 'Today', week: 'This week', month: 'This month' };
  // Workers only ever get the last 7 days back from the server, so "This Month" / "All Time"
  // would just silently return the same week of data with no explanation. Don't offer them.
  const availableRanges: DateRange[] = role === 'worker' ? ['today', 'week'] : ['today', 'week', 'month', 'all'];

  return (
    <div className="min-h-screen p-md md:p-xl lg:p-xxl">
      <div className="max-w-[900px] mx-auto">
        <h2 className="font-headline-lg text-headline-lg text-primary mb-md">Activities</h2>

        {(notice || actionError) && (
          <div className={`mb-lg flex items-start gap-2 p-md rounded-lg ${actionError ? 'bg-red-50' : 'bg-surface-container-low'}`}>
            <Icon name={actionError ? 'error' : 'check_circle'} className={actionError ? 'text-red-600 mt-0.5' : 'text-green-600 mt-0.5'} />
            <p className={`font-body-md text-body-md ${actionError ? 'text-red-700' : 'text-on-surface'}`}>
              {actionError || notice}
            </p>
          </div>
        )}

        <div className="flex items-center gap-sm mb-lg">
          <div className="relative flex-1">
            <Icon name="search" className="absolute left-4 top-1/2 -translate-y-1/2 text-outline" />
            <input
              value={search}
              onChange={e => setSearch(e.target.value)}
              className="w-full h-[52px] pl-12 pr-4 bg-surface-container-low rounded-lg border-none focus:ring-2 focus:ring-primary-container transition-all font-body-md outline-none"
              placeholder="Search by item, amount, date, or category..."
              type="text"
            />
          </div>
          <div className="relative">
            <button
              onClick={() => setFilterOpen(o => !o)}
              className={`h-[52px] w-[52px] flex items-center justify-center rounded-lg active:scale-95 duration-200 ease-out-expo transition-colors ${range !== 'all' ? 'bg-primary text-white' : 'bg-surface-container-low text-on-surface-variant'}`}
            >
              <Icon name="tune" />
            </button>
            {filterOpen && (
              <div className="absolute right-0 mt-2 w-48 bg-surface-container-lowest border border-outline-variant rounded-xl shadow-lg z-40 overflow-hidden">
                <p className="px-lg pt-md pb-xs font-label-md text-label-md text-outline uppercase tracking-wider">Date range</p>
                {availableRanges.map(r => (
                  <button
                    key={r}
                    onClick={() => { setRange(r); setFilterOpen(false); }}
                    className={`w-full text-left px-lg py-3 font-body-md hover:bg-surface-container-low transition-colors ${range === r ? 'text-primary font-bold' : 'text-on-surface'}`}
                  >
                    {rangeLabels[r]}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        {role === 'worker' && (
          <div className="mb-lg flex items-start gap-2 p-md bg-surface-container-low rounded-lg">
            <Icon name="info" className="text-outline mt-0.5" />
            <p className="font-body-md text-body-md text-on-surface-variant">
              As a worker, you can see activity from the last 7 days only.
            </p>
          </div>
        )}

        {range !== 'all' && (
          <div className="mb-lg flex items-center gap-2">
            <span className="inline-flex items-center gap-1 px-md py-1 bg-primary-container text-primary rounded-full font-label-md text-label-md">
              {rangeLabels[range]}
              <button onClick={() => setRange('all')} className="ml-1"><Icon name="close" className="text-[16px]" /></button>
            </span>
          </div>
        )}

        {loading ? (
          <p className="text-center text-on-surface-variant py-xxl">Loading your activity...</p>
        ) : error ? (
          <p className="text-center text-red-600 py-xxl">{error}</p>
        ) : filtered.length === 0 ? (
          <div className="text-center py-xxl">
            <Icon name="receipt_long" className="text-outline text-[48px]" />
            <p className="font-body-md text-on-surface-variant mt-md">
              {search || range !== 'all' ? 'No transactions match your search or filter.' : 'No activity yet. Record your first sale or expense in Chat.'}
            </p>
          </div>
        ) : (
          <div className="space-y-xl">
            {today.length > 0 && <Group title="Today" list={today} />}
            {yesterday.length > 0 && <Group title="Yesterday" list={yesterday} />}
            {earlier.length > 0 && <Group title="Earlier" list={earlier} />}
          </div>
        )}
      </div>
    </div>
  );
}
